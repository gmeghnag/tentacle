# feat/tentacle-doctor — one CLI shape for native integrations + `tentacle status`

> **Status:** implementation (APPROVED)
> **Branch:** `feat/tentacle-doctor`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes, standard Review (no §7 invariant touched; see Preconditions)
> **Changelog:** `changelog.d/tentacle-doctor.changed.md` (one bullet: `browser install/uninstall` → `setup/remove`, the shared `setup|status|remove` shape, new `tentacle status`)

## Context

*— claude-opus-5-5, 2026-12-01*

The native integrations — helpers shipped with tentacle that need OS or browser
permissions — each grew their own CLI words. `flags.ts:1036-1038` today:

```
voice:   "tentacle voice setup [--yes] | status"
desktop: "tentacle desktop setup | status"
browser: "tentacle browser install | status | uninstall"
```

No integration has a uniform `remove`; `browser` uses different verbs; the
person has no single place to see whether tentacle is SET UP right; and the
three `status` commands disagree on exit codes (desktop 1 when unusable,
`desktop-cmd.ts:280`; browser always 0, `browser-install.ts:343-346`; voice is
the helper's own code, `voice-cmd.ts:129`). `browser` is not in `--help` at all
(`main.ts:413-423` lists only voice and desktop).

Owner decisions (2026-12-01, «sì lancialo»):
- Same three verbs everywhere: `tentacle desktop|voice|browser setup | status | remove`, `--yes` on all.
  `setup` idempotent (already OK → says so, exit 0); `status` ends with the next command when something is
  missing; `remove` takes away what tentacle installed/registered and names the OS permissions to revoke by hand.
- `browser install/uninstall` → `setup/remove`: clean break, no alias (pre-public).
- New top-level `tentacle status` (name decided — NOT `doctor`, too close to Claude Code's): one table
  NAME · STATE · NEXT. Exit 0 when everything SET UP is healthy (not-installed is no failure), non-zero when
  something set up is broken. Built to grow (model, config, this folder's daemon) — only integrations now.
- Help/docs distinction: `tentacle ps` = what is RUNNING; `tentacle status` = is tentacle SET UP right;
  `tentacle <integration> status` = the same check for one row.
- `tentacle package …` (third-party bundles) is a different thing and stays as is.

**Repro** (2026-12-01, `.tentacle/tmp/tentacle-doctor/repro.ts`, on this branch = `main` @ 8cfdb708):

```ts
import { browserCommand } from "../../worktrees/tentacle-doctor/packages/cli/src/browser-install.ts";
import { cliMode, USAGE } from "../../worktrees/tentacle-doctor/packages/cli/src/flags.ts";

console.log("cliMode(status) =", cliMode(["status"]));
console.log("USAGE.browser =", USAGE.browser);
const err: string[] = [];
const code = await browserCommand(
  ["setup"],
  { configDir: "/nonexistent", home: "/nonexistent", self: ["x"] },
  { out: () => {}, err: (t) => err.push(t) },
);
console.log("browser setup → exit", code, JSON.stringify(err.join("")));
```

```
cliMode(status) = prompt
USAGE.browser = tentacle browser install | status | uninstall
browser setup → exit 1 "usage: tentacle browser install | status | uninstall\n"
```

`tentacle status` is today a one-shot PROMPT to the model; `browser setup` does not exist.

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**Each integration's existing status code can be split into "gather facts" (IO) and "decide" (pure) without a
second copy of the check**, so `tentacle status` and `tentacle <x> status` read the SAME facts:

- desktop: the facts are one `ProbeReport` (`desktop-cmd.ts:32-35`) from `probeWithHelper` (`desktop-cmd.ts:286`);
  the deciding is already pure — `statusReport` (`desktop-cmd.ts:95-175`) over `offerVerdict`
  (`desktop-cmd.ts:143`). Helper lookup: `desktopHelperCandidates` (`desktop-link.ts:136-147`).
- browser: `nativeHostInstalled` (`browser-install.ts:247-260`) + `manifestCurrent` (`:263-279`) are pure over files,
  `browserTargets` (`:97-121`) is the ONE place paths are decided, `probeHub` (`browser-host.ts:177-181`) is the
  link fact, `chromeManaged` (`:281-287`) the note.
- voice: the ONLY non-trivial case. The check lives in the Swift helper (`TentacleVoice.swift:386-409`) and
  `voice status` just runs it with inherited stdio (`voice-cmd.ts:117-129`, `runHelperInherited` `:130-137`).
  The helper's output is line-stable and already the contract the user reads: `speech recogniser: NOT available
  on this Mac` (`:389`) and `microphone: granted|DENIED (…)|restricted|not asked yet (…)|unknown` (`:397-406`).
  So the facts come from running the SAME helper `status` with stdout captured and parsing those two lines — the
  check is not re-implemented in TS. (Rejected: a `status --json` in Swift — a native rebuild for a fact two lines
  already carry; see Orchestrator decisions D3.)

Proved by reading: every one of the above returns plain data; none writes to the terminal except the command
wrappers (`desktopCommand` `:218-282`, `browserCommand` `:316-349`, `voiceCommand` `:58-129`).

### Preconditions

- **Dispatch is first-word.** `cliMode` returns a mode only for the listed words (`flags.ts:986-1004`); any other
  bare word is a one-shot prompt (`:1011`). `SUBCOMMANDS` (`flags.ts:776-794`) must also gain `status`, or
  `extractSessionFlags` treats it as a prompt word. `USES_MODEL` is a total `Record<CliMode,…>` (`flags.ts:924-965`):
  a new mode does not compile until classified → `status: false`.
- **Per-mode arg spec** in `ARGS` (`flags.ts:305-314`): `voice` has `--yes` bool + max 2 positionals; `desktop` and
  `browser` take one positional and no flags. All three become `{ bools: { yes: { short: "y" } }, positional: { min: 1, max: 1 } }`;
  `status` gets `{ positional: { min: 0, max: 0 } }`.
- **Usage strings** are one map, `USAGE` (`flags.ts:1015-1041`); `DESKTOP_USAGE` (`desktop-cmd.ts:29`) and
  `VOICE_USAGE` (`voice-cmd.ts:41`) duplicate theirs and must change in step.
- **Confirmation seam already exists:** `devices reset` — `yes` → act; no `ask` (no terminal) → refuse with
  "needs a terminal to confirm it (or --yes)"; else `ask(...)` + `isYes` (`devices-cmd.ts:523-539`). `remove`
  reuses that shape (same `ask`/`isYes` wiring as `main` gives `devices`).
- **Pure-view pattern:** `ps-view.ts:1-12` (facts in, rows/strings out) + `padColumns` (`kept.ts:400`) for the table.
- **No §7 invariant is touched.** All three commands run laptop-local before any daemon/model (`USES_MODEL` false:
  `flags.ts:946-951`), outside Ink (`voice-cmd.ts:4-6`, `main.ts:1225-1227`), with no pod path: no RPC, protocol,
  persistence, broker or pod-trust change. Printing raw to stdout is allowed here (no TUI mounted).
- **Platforms:** voice is darwin-only (`voice-cmd.ts:82-86`); desktop darwin+win32 (`desktop-cmd.ts:245-252`);
  browser darwin+linux — `browserTargets` returns `[]` elsewhere (`browser-install.ts:113`) and install refuses
  (`:129`), so win32 browser = "not supported on this OS".

### Design

**1. One row model, pure — `packages/cli/src/setup-status-view.ts` (new, React-free, no IO).**

```ts
type Health = "ready" | "missing" | "absent" | "unsupported" | "broken";
interface StatusRow { name: string; health: Health; state: string; next?: string }
```

- STATE strings: `ready` · `ready (<note>)` · `missing: <grant>[, <grant>]` · `not installed` · `off` ·
  `not supported on this OS` · `broken: <reason>`.
- One pure function per integration, facts → row: `desktopRow(facts)`, `voiceRow(facts)`, `browserRow(facts)`.
- `statusTable(rows) → string[]` (header `NAME STATE NEXT`, `padColumns`), `statusExit(rows) → 0 | 1`:
  **1 iff any row is `broken`** (missing/absent/unsupported/off are not failures).
- `rowExit(row) → 0 | 1`: 0 iff `health === "ready"` — the `<x> status` exit code (one rule for all three).
- `nextLine(row) → string | undefined`: `next: <cmd>` — every `<x> status` ends with it when the row is not ready.
- Growth: `tentacle status` takes a list of `Check = () => Promise<StatusRow>`; a future model/config/daemon check
  is one more entry + one more pure row function. No other shape change.

Row decisions (facts → health/state/next):

| integration | fact | health | STATE | NEXT |
|---|---|---|---|---|
| any | platform unsupported | unsupported | not supported on this OS | — |
| desktop | no helper in candidates | absent | not installed | the platform's installer line (`desktop-cmd.ts:63-65`) |
| desktop | probe timeout / error / protocol ≠ | broken | broken: helper did not answer / helper error / version mismatch | reinstall line (`REINSTALL_HINT`; win32 installer on win32) |
| desktop | `no_permission` (mac) | missing | missing: Screen Recording, Accessibility (only the ungranted ones) | `tentacle desktop setup` |
| desktop | `locked` / `no_desktop` | missing | missing: unlocked screen / desktop session | the existing per-reason line (`desktop-cmd.ts:166-173`) |
| desktop | offered | ready | ready, or `ready (actions off: <reason>)` | — |
| voice | no helper | absent | not installed | voice installer line (`voice-cmd.ts:48`) |
| voice | `voice.enabled` false | absent | off | `tentacle config set voice.enabled true` |
| voice | recogniser not available | broken | broken: no speech recogniser on this Mac | — (none possible; state says why) |
| voice | helper output unparseable / non-zero / timeout | broken | broken: voice helper status unreadable | voice installer line |
| voice | microphone denied/restricted | missing | missing: Microphone | `System Settings › Privacy & Security › Microphone → allow your terminal app` |
| voice | microphone not asked | ready | ready (microphone asked on first Ctrl+R) | — |
| voice | granted | ready | ready | — |
| browser | no Chrome/Chromium dir (linux) | absent | not installed (no Chrome found) | `start Chrome once, then tentacle browser setup` |
| browser | no wrapper, no manifest | absent | not installed | `tentacle browser setup` |
| browser | wrapper or a manifest exists but not current | broken | broken: stale host manifest | `tentacle browser setup` |
| browser | installed, hub not linked | ready | ready (extension not connected — open Chrome) | — |
| browser | installed, linked | ready | ready | — |

(`managed Chrome` stays a detail line of `browser status`, not a row state.)

**2. Facts gatherers (IO), next to the existing code — no second copy.**

- desktop (`desktop-cmd.ts`): `desktopFacts(deps)` = platform check + `desktopHelperCandidates` + `probe` →
  `{ kind: "unsupported" } | { kind: "absent"; searched } | { kind: "probed"; helper; report; platform }`.
  `desktopCommand` uses it; `statusReport` stays the detail printer (unchanged lines), then `nextLine(desktopRow(f))`.
- browser (`browser-install.ts`): `browserHostState(env) → "unsupported" | "no_browser" | "absent" | "stale" | "installed"`,
  built from `browserTargets` + `manifestCurrent` + wrapper existence. `nativeHostInstalled` becomes
  `browserHostState(env) === "installed"` (the daemon's `browser/status` keeps calling it unchanged).
  `browserFacts(env) = { host: browserHostState(env), linked: await probeHub(...) }` (probeHub only when installed).
- voice (`voice-cmd.ts`): `voiceFacts(deps)` = platform + candidates + `config.enabled` + (helper present) one
  `runHelperCaptured(helper, ["status", …same args as today…], 5000)` → `{ code, stdout }`; the pure
  `parseVoiceStatus(stdout) → { recogniser: boolean; mic: "granted"|"denied"|"restricted"|"not_asked"|"unknown" } | null`
  matches the helper's line prefixes (`TentacleVoice.swift:389,397-406`). `voice status` now runs CAPTURED, re-prints
  the helper's stdout verbatim (same lines the user saw) and appends `nextLine`. Read-only, so capturing changes
  nothing about TCC attribution (the prompting path, `setup`, keeps inherited stdio).

**3. Verbs.**

- `setup` (all accept `--yes`):
  - desktop: gather facts; **already ready → `desktop: already set up` + the report, exit 0, no helper `--setup`**;
    else today's path (mac `--setup` + `PICKER_PROMPT_NOTE`; win32 logon guide, `desktop-cmd.ts:258-277`), then report.
    `--yes` accepted (tentacle asks nothing of its own; macOS's prompts are the OS's).
  - voice: today's path (helper `setup` is already idempotent: "nothing to install … ok", `TentacleVoice.swift:420-423`),
    `--yes` forwarded as today; then one captured status → its row; prints the microphone line (not-asked → asked on
    first Ctrl+R; denied → the System Settings step).
  - browser: `browserHostState === "installed"` **and** `extensionCurrent(env)` (every `EXTENSION_ASSETS` file
    byte-equal under `extensionDir`) → `browser: already set up` + status, exit 0; else `installBrowser` (unchanged)
    — after an upgrade the extension differs, so setup refreshes it.
- `status`: detail lines as today + `next: …` when not ready; exit `rowExit`.
- `remove` (new on desktop/voice; = today's `uninstall` on browser). A pure `removePlan(...)`: `{ paths: string[];
  byHand: string[] }`. Paths empty → print `nothing tentacle installed to remove` + `byHand`, exit 0, **no prompt**.
  Paths non-empty → list them; `--yes` → delete; no terminal → refuse (`devices-cmd.ts:526-531` shape), exit 1;
  else `[y/N]`. After deleting, print `byHand`.
  - browser: paths = today's `uninstallBrowser` set (every target manifest, wrapper, extension dir —
    `browser-install.ts:225-245`, only those that exist). byHand: remove the tentacle extension in
    `chrome://extensions` (and a Web Store copy).
  - desktop: paths = none (the helper ships with tentacle via the installer; `setup` registers nothing on disk;
    win32 tentacle never creates the logon task, `desktop-cmd.ts:178-183`). byHand: mac — System Settings › Privacy &
    Security › Screen Recording and › Accessibility → remove `tentacle-desktop`; win32 — if you created it,
    `Unregister-ScheduledTask -TaskName 'tentacle-daemon'` and the Startup-folder shortcut.
  - voice: paths = `modelsDirFor(configDir, config)` (`voice-cmd.ts:140-142`) if it exists. byHand: Microphone entry
    of your terminal app; Apple's speech assets are system-managed (not removed by tentacle);
    to turn voice off: `tentacle config unset voice.enabled`. `remove` does NOT edit the config.
- `browser install`/`uninstall` → `unknown argument` + new usage (no alias).

**4. `tentacle status` (new mode, `packages/cli/src/status-cmd.ts`).** Runs the three checks in PARALLEL, each
bounded (`Promise.race` with 6 s → `broken: check timed out`), prints `statusTable`, then one line
`run \`tentacle <name> status\` for details` when any row is not ready, exits `statusExit`. Laptop-local: no config
key command (`USES_MODEL.status = false`), no daemon, no model. `tentacle -- status` still sends "status" as a prompt.

**5. Help/docs.** `HELP` (`main.ts:380-423`): add `tentacle status` next to `tentacle ps` with the one-line
distinction (RUNNING vs SET UP), and rewrite the integrations block as `tentacle desktop|voice|browser setup [--yes] |
status | remove [--yes]`, adding browser (missing today).

#### Orchestrator decisions

(Owner delegated details; recommended option taken.)

- **D1 — exit rule.** `tentacle status` exits 1 only on `broken` (installed but cannot work: helper silent/erroring/
  version-skewed, stale manifest, no recogniser, unreadable helper output). A missing grant is `missing` → exit 0:
  a helper that ships with tentacle but was never `setup` is "not set up", not "broken" (owner: not-installed is no
  failure). `<x> status` exits 0 only when ready — it answers "is THIS usable" (desktop's current rule, extended).
  Browser `status` thereby changes from always-0 to 1-when-not-ready (in the changelog bullet).
- **D2 — `remove` confirms only when it deletes something**, `devices reset` style (`--yes`, or a terminal `[y/N]`,
  else refuse). Nothing to delete → no prompt.
- **D3 — voice facts by parsing the helper's existing `status` lines**, no Swift change, no `--json`. A helper/CLI
  skew that changes those lines shows as `broken: … unreadable` (loud, never a wrong "ready").
- **D4 — voice `setup` does not request the microphone itself.** macOS attributes it to the terminal app, and today
  the first Ctrl+R asks (`TentacleVoice.swift:403`); a Swift `requestAccess` in setup is a native change → follow-up.
  setup prints the mic state and how it is asked.
- **D5 — `remove` never deletes the shipped helper binaries nor edits config**; it removes only files tentacle's
  own `setup` wrote, and lists what the person revokes by hand.
- **D6 — `voice.enabled` false → STATE `off`, health absent** (not a failure; NEXT the `config set` command).
- **D7 — no `--json` on `tentacle status` now** (growth item, with model/config/daemon rows).
- **D8 — the `status` word becomes a subcommand**: `tentacle status` stops being a one-shot prompt (pre-public;
  `tentacle -- status` keeps the prompt; changelog bullet says so).

### Files

1. `packages/cli/src/setup-status-view.ts` (new) — rows, table, exit rules, `nextLine`, `removePlan` helpers, `parseVoiceStatus`.
2. `packages/cli/src/browser-install.ts` — `browserHostState`, `extensionCurrent`, `browserFacts`; `nativeHostInstalled`
   over `browserHostState`; `browserCommand` verbs `setup|status|remove` (+ `yes`/`ask` deps); messages `:129-130,300,347`.
3. `packages/cli/src/desktop-cmd.ts` — `desktopFacts`, idempotent setup, `remove`, `DESKTOP_USAGE`, `next:` line.
4. `packages/cli/src/voice-cmd.ts` — `voiceFacts`, `runHelperCaptured`, captured `status`, `remove`, `VOICE_USAGE`.
5. `packages/cli/src/status-cmd.ts` (new) — the parallel bounded gatherer + print.
6. `packages/cli/src/flags.ts` — `SUBCOMMANDS`, `CliMode`, `USES_MODEL`, `cliMode`, `ARGS` (voice/desktop/browser/status), `USAGE`.
7. `packages/cli/src/main.ts` — dispatch `status`; pass `yes`/`ask` to the three; `HELP`; comments `:1214,1219,1238`.
8. Old-verb strings: `packages/cli/src/browser-host.ts:52` (`VERSION_MESSAGE`), `packages/client/src/browser-status-view.ts:32`,
   `apps/browser-extension/src/popup.html:100`; comments `packages/browser/src/link-state.ts:19`,
   `packages/browser/src/link-schema.ts:17`, `packages/cli/src/browser-extension-assets.ts:4`, `scripts/browser-extension-pack.ts:7`.
   (Check `apps/mobile` for its own copy of the not-installed string — `apps/mobile/test/browser-view.test.ts` names it.)
9. Docs: `packages/config/builtin-skills/tentacle/SKILL.md:39-41` (+ a `tentacle status` line near `ps`, `:29`);
   `docs/guide/features.md:24-35`; `docs/guide/configuration.md:161-170`; `docs/guide/running.md:188` (one sentence:
   `ps` = running, `status` = set up). `explain` key-docs mention only `voice setup` (`key-docs.ts:1427`), which keeps
   its name → no edit. README/INSTALL: no mention (grep) → no edit.
10. `changelog.d/tentacle-doctor.changed.md`.
11. Tests (below), incl. updating the old-verb assertions in `packages/cli/test/browser-install.test.ts`,
    `packages/client/test/browser-status-view.test.ts`, `packages/tui/test/browser-view.test.ts`,
    `apps/mobile/test/browser-view.test.ts`, `scripts/test/browser-extension-pack.test.ts` (only where they pin the string).

### Failure modes

- **A check hangs** (helper wedged, socket accept stall): each check bounded in `status-cmd.ts` (6 s) → row
  `broken: check timed out`; desktop probe already 2 s (`desktop-cmd.ts:286`), voice captured 5 s. Never a hung `status`.
- **A check throws** (EACCES reading a manifest, spawn failure): caught per check → that row `broken: <message>`;
  the other rows still print. No silent drop.
- **Helper/CLI version skew**: desktop → protocol-mismatch row (existing); voice → unparseable → `broken`, NEXT reinstall.
- **Partial browser install** (wrapper without manifest, manifest from an older build, a browser added later):
  `stale` → broken → `setup` rewrites (`installBrowser` is total); `remove` deletes every candidate that exists.
- **`remove` without a terminal and without `--yes`**: refused, exit 1, nothing deleted; nothing-to-delete path never asks.
- **`remove` races a running daemon using the browser host**: deleting the manifest/wrapper is what today's
  `uninstall` already does; the hub dies with Chrome's next reconnect — unchanged behaviour, stated in byHand.
- **Unsupported OS**: rows say so, exit 0; `<x> setup|status|remove` keep today's platform refusal (exit 1).
- **Old verbs typed** (`browser install`): `unknown argument` + usage naming `setup`, exit 1 — never a silent no-op.
- **`tentacle status` typed by someone who meant a prompt**: gets the table (D8); `tentacle -- status` documented in HELP's existing `--` line.

### Tests

All red first on current code (§9), then green; iterate per file.

- `packages/cli/test/setup-status-view.test.ts` (new, table-driven, pure): every row of the Design table → exact
  `health/state/next`; `statusExit` = 1 iff a `broken` row (mixed table with absent+missing+unsupported → 0; one
  broken → 1); `rowExit`; `statusTable` column alignment; `parseVoiceStatus` on the helper's literal lines
  (granted / DENIED (…) / restricted / not asked yet / recogniser NOT available / garbage → null).
  Mutation check: make `statusExit` count `missing` → the mixed-table test fails.
- `packages/cli/test/desktop-cmd.test.ts`: setup with an offered probe does NOT call `runHelper` and prints
  "already set up" (spy); `status` on `no_permission` ends with `next: tentacle desktop setup`; `remove` deletes nothing,
  asks nothing, prints the two panes (mac) / `Unregister-ScheduledTask` (win32).
- `packages/cli/test/voice-cmd.test.ts`: captured status re-prints the helper stdout + `next:` for denied mic;
  timeout/garbage → broken; `remove` with a models dir: `--yes` deletes, no `ask` and no `--yes` refuses (dir kept),
  `ask` "n" keeps; no models dir → no prompt.
- `packages/cli/test/browser-install.test.ts`: `setup` = install; second `setup` → "already set up" and files'
  mtimes unchanged; changed asset → refreshed; `browserHostState` absent/stale/installed/no_browser/unsupported;
  `remove` = old uninstall set + confirmation rules; `install`/`uninstall` → exit 1 with the new usage.
- `packages/cli/test/status-cmd.test.ts` (new): fake checks — one hangs → `broken: check timed out` within the bound
  (fake short bound, no fixed sleep); one throws → its row broken, others printed; all ready → exit 0.
- `packages/cli/test/args.test.ts` (or the existing `cliMode`/`USAGE` test file): `cliMode(["status"]) === "status"`,
  `modeUsesModel("status") === false`, `--yes` accepted by all three, `status extra` refused, `USAGE.browser` new shape.

Validation before done: `bun run check` (typecheck → lint → full parallel test), baseline = five opt-in skips;
on the Mac, one manual run of `tentacle status`, `tentacle desktop setup` twice, `tentacle browser setup` twice,
pasted into Execution.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Repro (before):** `bun .tentacle/tmp/tentacle-doctor/repro.ts` on the branch base reproduced the Context output verbatim (`cliMode(status) = prompt`, `USAGE.browser = … install | status | uninstall`, `browser setup → exit 1 usage…`).

**Load-bearing check:** held — `statusReport`/`offerVerdict`, `browserTargets`/`manifestCurrent`, and the voice helper's two stable lines are all plain data; each integration got ONE gatherer (`desktopFacts`, `browserFacts`, `voiceFacts`) read by both `<x> status` and `tentacle status`.

**As built (in order):**
1. `setup-status-view.ts` (new, pure): rows (`desktopRow/voiceRow/browserRow`), `statusTable/statusExit/rowExit/nextLine`, `parseVoiceStatus`, by-hand constants, `runRemove` (effects injected: `remove`, `ask`, `yes`).
2. `flags.ts`: `status` in `SUBCOMMANDS`/`CliMode`/`USES_MODEL`/`cliMode`/`ARGS`/`USAGE`; `--yes` on desktop/browser; voice positional max 2→1; new usage strings.
3. `desktop-cmd.ts`: `desktopFacts`, `remove` (no paths, by-hand only), idempotent `setup` (probe first; ready → `desktop: already set up`, helper not run), `next:` line, `status` exit = `rowExit`.
4. `voice-cmd.ts`: `capture` dep + `runHelperCaptured` (5 s), `voiceFacts`, captured `status` (helper stdout re-printed verbatim + `next:`), `setup` prints one captured row after the helper, `remove` (models dir).
5. `browser-install.ts`: `browserHostState`, `extensionCurrent`, `browserFacts`, `browserRemovePaths`; verbs `setup|status|remove`; `nativeHostInstalled` = `browserHostState === "installed"`.
6. `status-cmd.ts` (new): parallel, 6 s-bounded checks; timeout/throw → that row `broken`; `main.ts` dispatch + `askRemove` wiring + HELP.
7. Old-verb strings, SKILL.md, guides, changelog fragment `changelog.d/tentacle-doctor.changed.md`.

**Drift from the plan:** (a) `runRemove` lives in `setup-status-view.ts` (shared by the three) instead of per-command `removePlan`; (b) `apps/mobile` has no own copy of the string (only its test, updated; that test cannot run in this worktree: `@tentacle/core` unresolved for `apps/mobile`, pre-existing); (c) also fixed `packages/tools/src/browser.ts:716` (old verb in a model-facing message); (d) voice `status` with `voice.enabled` false exits 1 (row `off`, not ready) — `<x> status` exits 0 only when ready (D1); (e) `desktop setup` on win32 with a ready probe now says `already set up` instead of re-printing the logon guide.

**Tests (red→green):** new `setup-status-view`, `status-cmd`, `status-args`, `browser-setup`, `voice-remove` files + updated `desktop-cmd`/`voice-cmd`/`browser-install` (setup tests that expect the helper to run now start from a no-grant probe). The new files test new modules, so their red was import/missing-verb; non-vacuity by mutation instead:
- `statusExit` also counting `missing` → `setup-status-view > statusExit is 1 iff a broken row` FAILS (reverted).
- desktop `setup` without the already-ready short-circuit → `already ready: says so, does NOT run the helper` FAILS (reverted).
- browser `setup` without `extensionCurrent` → `a changed extension asset (an upgrade) is refreshed` FAILS (reverted).

**Narrow runs:** the nine touched/new cli test files + client/tui browser-view + extension-pack + `packages/tools/test` all pass (115 + 922, 0 fail); biome clean on the touched trees; `tsc` shows no new errors in cli/client/tui/tools/browser (pre-existing `RequestInfo`/`URL` errors only).

**Manual (isolated HOME + config dir under `.tentacle/tmp/tentacle-doctor/home`, so no real Chrome/TCC touched):** `tentacle status` → table, exit 0; `browser setup` twice → second `browser: already set up`; `browser remove` without a terminal → refused exit 1; `--yes` → deleted + by-hand lines; `browser install` → usage, exit 1; `desktop remove` → by-hand panes. **Unverified:** `desktop setup`/`voice setup|status` against the real helpers (needs the helper binaries + TCC on this Mac) — run `tentacle status` and `tentacle desktop setup` twice on the Mac with the installed helpers. Full gate (`bun run check`) not run here (owner script runs it).

## Review

*— claude-opus-5-5, 2026-12-01*

**Verdict: REQUEST-CHANGES** (one HIGH, gate red).

- **HIGH — `packages/config/builtin-skills/tentacle/SKILL.md:31-42`: the generated `cli-commands` block was hand-edited and is stale.** `bun test packages/cli/test/builtin-skills.test.ts` → `(fail) T8 … tentacle/SKILL.md is stale — run \`bun run skills:gen\``, so `bun run check` is red. The hand-added `tentacle status (…)` line doesn't match `USAGE.status` ("tentacle status"), and it sits after `rm`, but in `USAGE` it comes after `browser`. Fix: run `bun run skills:gen`. If the prose matters, put it outside the `<!-- generated -->` markers.
- Gate: touched files 167/167 pass; lint clean; typecheck clean. Full `bun run test`: 15 fail. Besides T8 above, the rest are real-worker / real-sh timeouts. `startWorkerRuntime` and `e2e-remote` pass when run alone. `worker-exit-net.test.ts` fails even alone (the child exits 1 with empty stdout). The worker's import graph contains no changed module (grep), so this looks environmental, but it is **unverified on main**: rerun it on main to confirm.
- Mutation (all caught, then reverted, tree clean): `statusExit` counting non-ready rows → 2 fails; desktop setup idempotency guard disabled → fail; browser setup without `extensionCurrent` → fail; `runCheck` without the timeout race → fails at 5 s.
- §7: none touched (laptop-local, `USES_MODEL.status=false`, no RPC, persistence or Ink). Confirmed.
- Low (not blocking): `voice remove` deletes `modelsDirFor(...)` recursively, and that includes a user-set `voice.modelsDir`. If that points at a shared folder, `--yes` wipes it. This matches the plan, the helper writes there directly, and the path is listed first, but it is broader than D5's "only what setup wrote".
- Mobile e2e: not run. The diff changes only one string in a unit test under `apps/mobile`, no app code.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01*

- HIGH (stale generated `cli-commands` block in `tentacle/SKILL.md`): ran `bun run skills:gen`; the hand-edited `tentacle status` line was replaced by the generated `- \`tentacle status\`` (after `browser`, as in `USAGE`). Red: `bun test packages/cli/test/builtin-skills.test.ts` → T8 fail (stale); green after regen: 10/10. Mutation: the test itself is the mutation check (hand-edit = the red run above).
- Low (`voice remove` wipes a user-set `voice.modelsDir`): not changed, matches the plan (D5); left to the owner.
- `worker-exit-net.test.ts` env failure: not touched, unverified on main.

### Fix round 2 (orchestrator gate)

*— claude-sonnet-5-5, 2026-12-01*

- Real-worker tests failed: the worker never answered. Chain: `worker.ts` → `browser-status.ts` → `browser-install.ts` → (new here) `setup-status-view.ts` → `kept.ts` / `workspace-mount.ts`. This also covers the `worker-exit-net` failure that round 1 left as "env".
- Evidence: `worker-version-marker.test.ts` hung for 60 s; with the `browser-install` import stubbed, 2/2 pass in 142 ms; with only `workspace-mount.ts` still imported, it hangs again. Why Bun hangs on that module in a worker is **not** established.
- Fix (drift from Files): new leaf `cli/src/cli-text.ts` holds `isYes` + `padColumns`; `setup-status-view.ts` imports only it; `kept.ts` / `workspace-mount.ts` re-export. The existing real-worker tests are the regression test (red → green).
- `ssh-dialer.test.ts`: 24/24 alone before the fix; the branch does not touch docker (likely load from the hung workers, unproven).
- Tests: 5 failing files + 3 doctor files 71/71; kept/ps/workspace/browser/desktop/voice 422/422; biome clean on changed files.

### Round 2

*— claude-opus-5-5, 2026-12-01*

**Verdict: PASS.**

- HIGH (SKILL.md stale) fixed: the generated block now matches `USAGE` (the `tentacle status` line comes after `browser`); `builtin-skills.test.ts` passes.
- My round-1 "environmental" call on `worker-exit-net` was wrong: the branch caused it. `setup-status-view.ts` imported `kept.ts` and `workspace-mount.ts`, which made the worker hang. Fix: the new leaf module `cli-text.ts`. Breaking it on purpose (imports pointed back at `kept.ts`/`workspace-mount.ts`) → `worker-exit-net.test.ts` 0/3; reverted → 3/3. Tree clean.
- Gate: full `bun run test` 23627 pass / 0 fail / 16 skip; lint clean; typecheck clean.
- Low `voice remove` (deletes a user-set `voice.modelsDir` recursively) left as is: not blocking.
