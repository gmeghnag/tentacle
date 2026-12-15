# fix/browser-install-linux — `tentacle browser install` on Linux

> **Status:** implementation (APPROVED, with one merge precondition: the Chrome path check, V1)
> **Type:** fix · **Branch:** `fix/browser-install-linux`
> **Size:** S · **Blast:** contained (cli browser install) · **Suited:** any model + standard Review
> **Changelog:** `changelog.d/browser-install-linux.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-11-29*

TODO item **fix/browser-install-linux** (owner 2026-11-29, before the launch).
Linux binaries ship (`.github/workflows/build.yml:40-41`), but
`tentacle browser install` knows only macOS:

- `manifestPath` is always `<home>/Library/Application Support/Google/Chrome/NativeMessagingHosts/…`,
  with no platform check (`packages/cli/src/browser-install.ts:34-44`), and
  install writes there (`:88-90`).
- `install` always exits 0 (`:195-197`).
- `nativeHostInstalled` reads the same path (`:140-162`), so `status` on Linux
  says «installed» although no browser reads that file.
- The managed-policy check is a macOS path, on every platform (`:32`, `:165-167`).

**Repro** (2026-11-29, run on macOS with `process.platform` faked to `linux`;
`bun .tentacle/tmp/browser-install-linux/repro.ts`):

```ts
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { installBrowser } from "<worktree>/packages/cli/src/browser-install.ts";

Object.defineProperty(process, "platform", { value: "linux" });
const root = mkdtempSync(join(import.meta.dir, "run-"));
const home = join(root, "home");
for (const b of ["google-chrome", "chromium"]) {
  mkdirSync(join(home, ".config", b), { recursive: true });
}
const lines = installBrowser({ configDir: join(root, "cfg"), home, self: ["/usr/bin/tentacle"] });
console.log(`platform: ${process.platform}`);
console.log(lines.join("\n").replaceAll(root, "<tmp>"));
for (const p of [
  ".config/google-chrome/NativeMessagingHosts/so.tentacle.browser.json",
  ".config/chromium/NativeMessagingHosts/so.tentacle.browser.json",
]) {
  console.log(`${p}: ${existsSync(join(home, p)) ? "present" : "MISSING"}`);
}
rmSync(root, { recursive: true, force: true });
```

```
platform: linux
host wrapper: <tmp>/cfg/browser/host
host manifest: <tmp>/home/Library/Application Support/Google/Chrome/NativeMessagingHosts/so.tentacle.browser.json
extension: <tmp>/cfg/browser/extension
next: chrome://extensions → Developer mode → Load unpacked → choose that folder
(already loaded from another folder? it keeps working: same key, same id)
or install it from the Chrome Web Store: https://chromewebstore.google.com/detail/aebggkkfniebcmpflpbfhbognboocjji
(keep only one of the two copies enabled)
.config/google-chrome/NativeMessagingHosts/so.tentacle.browser.json: MISSING
.config/chromium/NativeMessagingHosts/so.tentacle.browser.json: MISSING
```

## Implementation

*— claude-sonnet-5-5, 2026-11-29* · **APPROVED** (details delegated by the owner;
no choice below weakens an AGENTS §7 trust rule: the manifest content and its
`allowed_origins` are unchanged, `browser-install.ts:66-80`)

### Load-bearing assumption

Per-user native-messaging manifests on Linux are read from
`<config home>/google-chrome/NativeMessagingHosts/<name>.json` (Chrome) and
`<config home>/chromium/NativeMessagingHosts/<name>.json` (Chromium), where the
config home defaults to `~/.config`.

| Fact | Documented at | Evidence held here |
|---|---|---|
| L1 Chrome: `~/.config/google-chrome/NativeMessagingHosts/` | <https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging> («Native messaging host location») | TODO item; planner's recall |
| L2 Chromium: `~/.config/chromium/NativeMessagingHosts/` | same page | TODO item; planner's recall |
| L3 `$CHROME_CONFIG_HOME`, else `$XDG_CONFIG_HOME`, replaces `~/.config`; the per-user host folder sits in the browser's user data directory | <https://chromium.googlesource.com/chromium/src/+/main/docs/user_data_dir.md> | planner's recall only |

**V1 — NOT verified.** Neither page was read: WebFetch and WebSearch were both
refused in the planning session. The only fetched fact in the repo is the macOS
path (`docs/feat/browser-inspect.md:107`). **Before merge**, the Reviewer (or
owner) opens both pages, records the date and the quoted lines here, and fixes
the design if they differ (L3 wrong or unconfirmed → drop that variable). The
tests below prove the code writes these paths, not that Chrome reads them; that
needs a real Linux browser (install, load the extension,
`tentacle browser status` → `connected`).

### Preconditions

- All four consumers of the path are in one module: install (`browser-install.ts:88`),
  uninstall (`:121-125`), `nativeHostInstalled` (`:145`); `status` and the
  daemon's probe go through the last (`:171-175`, `browser-status.ts:38-47`).
- Production callers pass no platform: `main.ts:1081-1087`, `serve.ts:636`,
  `worker.ts:353`. Optional seams that default to the process values leave all
  three unchanged (same pattern: `voice-cmd.ts:85`).
- `home` is already injected and the tests use a real fs under a temp root
  (`browser-install.test.ts:33-40`): that is the fs seam; no fs fake is added.
- Background launch is macOS-only (`browser-link.ts:29-33`) and so is the
  running-Chrome probe (`browser-status.ts:27-35`). With it unknown, an unlinked
  but installed host reads `not_running` (`packages/browser/src/link-state.ts:23-28`).
  Both stay.

### Design

**Seams.** `BrowserInstallEnv` gains `platform?: NodeJS.Platform` (default
`process.platform`) and `env?: Readonly<Record<string, string | undefined>>`
(default `process.env`). `chromeManaged` and `defaultBrowserLinkProbes` add both
to their `Pick<…>`.

**One source of truth** in `browser-install.ts`: `browserTargets(env)` returns
`{ name, dir, manifest }` candidates.

| platform | candidates | «present» |
|---|---|---|
| `darwin` | Google Chrome, today's `manifestPath(home)` | always (behaviour unchanged) |
| `linux` | Google Chrome `<cfg>/google-chrome`, Chromium `<cfg>/chromium` | `dir` exists |
| other | none | — |

`<cfg>` = the first of `env.CHROME_CONFIG_HOME`, `env.XDG_CONFIG_HOME` that is a
non-empty absolute path, else `<home>/.config`.

- **install:** resolve the present targets BEFORE any write. None → throw a
  `BrowserInstallError`; `browserCommand` catches only that class, prints it to
  `err`, returns 1. Nothing is written (no wrapper, extension or manifest).
  - Linux message: `no Google Chrome or Chromium found (looked for <dir>, <dir>) — start the browser once, then run \`tentacle browser install\` again (Snap and Flatpak browsers are not supported)`.
  - Other platform: `tentacle browser install supports macOS and Linux only`.
  - Otherwise write the manifest for EVERY present target. Linux output: one
    `host manifest (<name>): <path>` per written one, one
    `<name>: not found (no <dir>) — skipped` per absent one, and
    `on Linux tentacle does not start the browser: start Chrome or Chromium by hand`.
    macOS output is byte-identical to today's.
- **nativeHostInstalled:** true only if at least one target is present, the
  wrapper exists, and EVERY present target's manifest is current (today's check).
- **uninstall:** removes the manifest of every candidate (present or not), the
  wrapper and the extension.
- **status (Linux):** the «chrome link: not running» line ends with
  `— start Chrome or Chromium by hand`. With no browser present, the first line
  is `native host: not installed — no Google Chrome or Chromium found (looked for …)`,
  without advising an install that would fail.
- **chromeManaged:** `false` unless the platform is `darwin`, whatever
  `managedPolicyPath` says.

#### Orchestrator decisions

*— claude-sonnet-5-5, 2026-11-29; each is the recommended option*

1. **Browsers: Google Chrome (stable) and Chromium.** No Beta/Dev/Brave/Edge,
   Snap or Flatpak; the failure message names the last two. **Widened** by
   `fix/browser-setup-linux-browsers` to the Chromium-family browsers with that
   layout (Chrome Beta/Dev, Brave, Edge stable/beta/dev).
2. **«Present» = the browser's config directory exists**, not a PATH lookup: it
   is where the manifest goes, and we never create a browser's profile root. A
   browser installed but never started is told to start once.
3. **None found → exit 1, nothing written**, rather than a partial install.
4. **Honour `CHROME_CONFIG_HOME` / `XDG_CONFIG_HOME`** (subject to V1):
   ignoring them would recreate the false success for users who set them.
5. **«Installed» needs every present browser**, so a browser added later shows
   stale instead of a false «installed».
6. **«Start it by hand» is in the CLI only** (install and status). The agent
   tool's error and `packages/tools` are untouched (Blast stays contained).
7. **macOS unchanged**, including writing without a presence check.

### Files

1. `packages/cli/src/browser-install.ts` — seams, `browserTargets`, the error
   class, install / uninstall / `nativeHostInstalled` / `chromeManaged` /
   status / command; header comment (`:1-8`) names both platforms.
2. `packages/cli/src/browser-status.ts` — widen the `Pick<…>` at `:39` (types only).
3. `packages/cli/test/browser-install.test.ts` — pin `platform: "darwin"` and
   `env: {}` in the shared env (`:35-40`), or the existing tests would follow the
   host's platform; add the Linux tests.
4. `changelog.d/browser-install-linux.fixed.md` — one bullet:
   `- **\`tentacle browser install\` works on Linux.** It registers the host for Google Chrome and Chromium (whichever is present) instead of writing a macOS path, and fails with a clear message when neither is found. On Linux, start the browser by hand.`

No protocol, daemon, client or TUI change.

### Failure modes

| Case | How it converges |
|---|---|
| No browser config dir | exit 1, directories named, nothing written |
| Only one browser | it is written; the other is reported as skipped; no dir created for it |
| Browser added after install | `status` says stale → reinstall writes both |
| Leftover config dir of a removed browser | gets a harmless manifest |
| Second write fails (permissions) | the error propagates (non-zero); re-running install is idempotent |
| None found on a re-install | exit 1; earlier files stay; `status` reports not installed |
| Config-home variables differ between install and `serve`/`status`/uninstall | that process reports not installed (a live link still reads `connected`, `link-state.ts:24`); uninstall misses the manifest — accepted |
| Relative or empty config-home variable | ignored → `~/.config` |
| Snap / Flatpak / `--user-data-dir` | not covered; alone they give «none found», next to a supported browser they are silently not registered — accepted |
| Old buggy Linux install | stray file under `~/Library/…` is ignored and left on disk |

### Tests

`packages/cli/test/browser-install.test.ts`. Linux cases inject
`platform: "linux"`, `env: {}`, a temp `home`, and assert **literal paths**
without importing new symbols, so on today's code they fail on assertions (the
extra fields are ignored at runtime), on macOS and Linux alike.

1. Both dirs → both manifests, identical expected JSON; nothing under `Library`.
2. Chromium only (and Chrome only) → one manifest; the other dir is not
   created; output names the skipped one.
3. Neither → `browserCommand` returns 1, `err` names both dirs and Snap/Flatpak;
   no wrapper, extension, `.config` or `Library`.
4. Config home: XDG honoured; `CHROME_CONFIG_HOME` wins; relative/empty ignored.
5. `status`: installed with both; stale after deleting either manifest; stale
   when the second browser appears later; not installed with no browser, even
   with a valid manifest under `Library`.
6. Uninstall: both browsers → 4 paths, then `[]`; a manifest whose browser dir
   holds nothing else is removed too, the browser dir stays.
7. Policy file present: no «managed» note on `linux`; note on `darwin`.
8. «by hand» appears in Linux install and not-running status, never on `darwin`.
9. `darwin` with an empty home still installs (guards decision 7; green before
   and after). `win32` → exit 1, nothing written (red before).

Mutation check: make «installed» use *any* present target → test 5 fails.

### Validation

`bun test packages/cli/test/browser-install.test.ts packages/cli/test/browser-status.test.ts`,
then `bun run check` against the clean lint baseline. Then V1.

## Execution

*— claude-code agent (harness `AI_AGENT=claude-code_2-1-332_agent`; this agent is
not given its own model id, so none is invented here), 2026-11-29*

### Load-bearing check: V1 now VERIFIED (both pages read 2026-11-29)

`curl` (not the planning session's refused WebFetch) fetched both pages; quoted:

- `developer.chrome.com/docs/extensions/develop/concepts/native-messaging`,
  «Native messaging host location» → «the user-level native messaging hosts are
  looked up in the `NativeMessagingHosts/` subdirectory of the user profile
  directory», and «Linux (user-specific, default path)»: Google Chrome
  `~/.config/google-chrome/NativeMessagingHosts/<name>.json`, Chromium
  `~/.config/chromium/NativeMessagingHosts/<name>.json`. **L1, L2 confirmed.**
- `chromium.googlesource.com/chromium/src/+/main/docs/user_data_dir.md` «Linux»:
  the default is `~/.config/google-chrome` (Chrome stable) / `~/.config/chromium`,
  and «The `~/.config` portion of the default location can be overridden by
  `$CHROME_CONFIG_HOME` (since M61) or by `$XDG_CONFIG_HOME`». **L3 confirmed**,
  including the order the design assumed (`CHROME_CONFIG_HOME` listed first,
  i.e. it wins — Chromium's `GetDefaultUserDataDirectory` checks it first).
  No design change needed.

The same page also names `~/.config/google-chrome-for-testing` and Chrome
Beta/Dev/Canary (`-beta`, `-unstable`, `-canary`): deliberately NOT covered
(decision 1), unchanged.

### As built, in order

1. **Repro on the pre-change code** (`bun .tentacle/tmp/browser-install-linux/repro.ts`,
   `process.platform` faked to `linux`, both `~/.config` browser dirs created):
   `host manifest: …/home/Library/Application Support/Google/Chrome/NativeMessagingHosts/…`,
   both Linux paths `MISSING`, exit 0 — the bug reproduced.
2. **Tests first, `packages/cli/test/browser-install.test.ts`**: the shared `env`
   pinned to `platform: "darwin"`, `env: {}`; a new `describe` block with 10
   Linux/unsupported-platform cases (literal paths only, no new imports) + the
   `darwin` empty-home guard. **RED on the unchanged code: 13 pass, 10 fail** —
   every failure on an assertion (path written, exit code, «by hand», managed
   note), never on a compile/import error.
3. `packages/cli/src/browser-install.ts`: `BrowserInstallEnv` `platform` + `env`
   seams; `BrowserInstallError`; `BrowserTarget` + `browserTargets()` as the ONE
   source of truth (darwin: one always-present target, `manifestPath` unchanged;
   linux: `<config home>/google-chrome`, `<config home>/chromium`, present ⇔ the
   dir exists; other platforms: none); `linuxConfigHome()` (`CHROME_CONFIG_HOME`,
   else `XDG_CONFIG_HOME`, both absolute and non-empty, else `~/.config`);
   `installBrowser` resolves the targets before any write and throws with none;
   `uninstallBrowser` removes every candidate's manifest; `nativeHostInstalled`
   needs the wrapper plus EVERY present target current; `chromeManaged` is
   `darwin`-only; `statusBrowser` reports «no … found» instead of advising an
   install that would fail, and appends «start Chrome or Chromium by hand» to
   the Linux not-running line; `browserCommand` catches only
   `BrowserInstallError` → `err`, exit 1. Header comment names both platforms.
4. `packages/cli/src/browser-status.ts`: `defaultBrowserLinkProbes`' `Pick<…>`
   widened with `platform` + `env` (types only).
5. **GREEN**: `bun test packages/cli/test/browser-install.test.ts
   packages/cli/test/browser-status.test.ts` → 31 pass, 0 fail.
6. Repro re-run: both manifests `present` under `~/.config/…`, the macOS path
   gone, plus the «start Chrome or Chromium by hand» line.
7. `changelog.d/browser-install-linux.fixed.md` (one bullet).

No drift from the Implementation, except one detail it left open: the
`host manifest (<name>): <path>` form is Linux-only, the macOS line stays
`host manifest: <path>` (the Design requires «byte-identical» macOS output).
The «start by hand» install line sits after the manifest lines, before
`extension:`.

### Mutation checks (§9 non-vacuity — each applied, run, reverted)

| Mutation | Result |
|---|---|
| `present.every` → `present.some` in `nativeHostInstalled` (the plan's own check) | `1 fail` — «status: installed with both; stale when one is lost; …» |
| `linuxConfigHome`: `XDG_CONFIG_HOME` before `CHROME_CONFIG_HOME` | `1 fail` — «config home: XDG honoured, CHROME_CONFIG_HOME wins, …» |
| `chromeManaged`: drop the `darwin` gate | `1 fail` — «a managed-Chrome policy is a macOS note only …» |
| `uninstallBrowser`: only the first candidate's manifest | `1 fail` — «uninstall removes every browser's manifest, the wrapper and the extension …» |

Restored → 23 pass, 0 fail. Also verified after the revert that no stray edit
survived (one explanatory comment line eaten by a `perl -pi` revert was put
back).

### Gate

- `bunx biome check` on the three changed files: clean.
- `bunx tsc -p packages/cli/tsconfig.json --noEmit`, filtered to
  `packages/cli/**/browser-*`: no errors (the package config reports
  pre-existing noise: `@tentacle/protocol`/`@tentacle/browser` paths missing
  from it, and `packages/tui` `--jsx` — untouched by this task).
  One real error found and fixed: an untyped `?? ""` index in my own test.
- Full `bun run check`: run by the orchestrator's script after this branch (not
  run here, per the owner's token budget).
- No protocol change → no `protocol.d/` note, `protocol.json` untouched.

### Unverified

- That Chrome/Chromium on a real Linux box load the host from these paths
  (tests prove we WRITE them; the docs pages above prove the browser reads
  them). Needs a real Linux browser: install → load the extension →
  `tentacle browser status` → `connected`.

### Fix round 1

*— claude-code executor agent (claude-code 2.1.332, no model id exposed by the
CLI, so this records the executor that actually ran), 2026-11-29*

Finding 1 (HIGH) only; no MEDIUM was raised.

**Fixed** — `packages/cli/src/browser-install.ts:83-85`: `linuxConfigHome` now
reads `const vars = env.env ?? process.env;`. The Design's «Seams» bullet and
Preconditions (`:38`) always said the `env` seam defaults to `process.env`;
as built it read `env.env?.…` only, so the three production call sites
(`main.ts:1082-1085`, `serve.ts:636`, `worker.ts:353`), which pass no `env`,
ignored `CHROME_CONFIG_HOME`/`XDG_CONFIG_HOME` — decision 4 and the changelog
bullet were false. An injected `{}` still means «no variables», so every
existing test is unaffected. Comment on the function records the default.

**Red before green** — `packages/cli/test/browser-install.test.ts:355-405`, two
tests in the production shape (no `env` field; `process.env` set/restored in a
`finally`, the computed-`delete` pattern of `:230`):

```
$ bun test packages/cli/test/browser-install.test.ts -t 'no injected env'
BrowserInstallError: no Google Chrome or Chromium found (looked for <tmp>/home/.config/google-chrome, …)
(fail) … no injected env → the CONFIG HOME comes from process.env, install and status agree
Expected: true   Received: false     (the XDG manifest; the leftover ~/.config one was written instead)
(fail) … no injected env: a leftover ~/.config/google-chrome never beats $XDG_CONFIG_HOME
 2 fail
```

The first fails on the install throw, the second on the assertion of the exact
property (the false success: manifest written to the legacy dir, XDG untouched).
After the fix: 25 pass / 0 fail; with `browser-status.test.ts`, 33 pass / 0 fail.

**Mutations (§9)** — file restored, `shasum` identical:
`env.env ?? process.env` → `env.env ?? {}` ⇒ the 2 new tests fail; precedence
swapped (`XDG_CONFIG_HOME` before `CHROME_CONFIG_HOME`) ⇒ the existing
«CHROME_CONFIG_HOME wins» test fails.

**Gate:** `bunx biome check` on the two changed files clean; the two test files
33 pass. Full `bun run check` is run by the orchestrator's script after this
branch (not run here, per the owner's token budget).

**Drift:** none — the fix is the Design as approved, not a new decision.

## Review

*— claude-sonnet-5-5, 2026-11-29* (fresh context; same model as the planner, so
blind spots may be shared. The spawn brief asked for an Opus signature; this
records the model that actually ran.)

**Verdict: REQUEST-CHANGES**

1. **HIGH** — `packages/cli/src/browser-install.ts:80-81`: `linuxConfigHome`
   reads `env.env?.…` with no `process.env` fallback, though `:38`, Design
   «Seams» and Preconditions require that default. Production passes no `env`
   (`main.ts:1082-1085`, `serve.ts:636`, `worker.ts:353`), so
   `CHROME_CONFIG_HOME` / `XDG_CONFIG_HOME` are ignored. With XDG set and Chrome
   there: install exits 1 «none found»; with a leftover `~/.config/google-chrome`
   it writes there and reports success, while the XDG dir gets no manifest (the
   original false success). Decision 4 and the changelog claim are false. Tests
   always inject `env`. Needed: `env.env ?? process.env`, plus a test that omits
   `env` and sets `process.env` (red first).

Script `.tentacle/tmp/browser-install-linux/review-env.ts`
(`process.env.XDG_CONFIG_HOME=<tmp>/xdg`, `xdg/google-chrome` exists, no `env`):

```
target <tmp>/home/.config/google-chrome present=false
ERR: no Google Chrome or Chromium found (looked for <tmp>/home/.config/…)
--- with a leftover ~/.config/google-chrome:
host manifest (Google Chrome): <tmp>/home/.config/google-chrome/NativeMessagingHosts/…
XDG manifest exists: false
```

**Gate:** the two touched test files 31 pass / 0 fail; lint clean; typecheck
clean. Full `bun run check` not run (not requested). Repro on `main` not re-run;
the removed lines show the unconditional macOS write.

**Premises:** TRUE: `build.yml` Linux targets, the three production call sites,
darwin-only launch and `pgrep`, `linkState` with unknown Chrome. FALSE as built:
«seams default to the process values» for `env`. V1: the saved `ud.html` names
both variables; `nm.html` has the Chromium path.

**Mutations** (file restored, hash identical): killed — `every`→`some`, no darwin
gate, no early throw, no `isAbsolute`, always present, variables ignored.
Survived — removing the non-`BrowserInstallError` rethrow (unpinned, low);
uninstall over present targets only (equivalent).

**Attacks:** production-shaped env (finding 1); partial write failure (non-zero,
nothing swallowed); stale macOS manifest on Linux (not installed); macOS output
and presence behaviour (unchanged); §7 (manifest content and `allowed_origins`
unchanged, no pod path). No end-to-end run on real Linux.

**Executor:** tidy, small scope, but missed a stated default and reported no drift.

### Round 2

*— claude-sonnet-5-5, 2026-11-29* (same reviewer session as round 1; diff
`HEAD~1`, commit 4b4b7946)

**Verdict: PASS**

- Finding 1 **fixed**: `packages/cli/src/browser-install.ts:84`
  `env.env ?? process.env`. The round 1 script now writes the XDG manifest, also
  with a leftover `~/.config/google-chrome`.
- Mutations (file restored, hash identical), all killed: no fallback (the 2 new
  tests fail), injected env ignored (8 fail), XDG before CHROME (1), no
  `isAbsolute` (1).
- Regressions: none found in the diff. The new tests restore both variables in a
  `finally`; the async `statusBrowser` case reads them before its first `await`,
  so the early restore does not affect its first line.
- Gate: touched test files 33 pass / 0 fail; lint and typecheck clean. Full
  `bun run check` and a real Linux browser: not run.
- Still open, low: the non-`BrowserInstallError` rethrow is unpinned.
