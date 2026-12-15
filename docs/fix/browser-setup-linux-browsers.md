# fix/browser-setup-linux-browsers — `browser setup` on Linux: the Chromium-family browsers

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-15)
> **Branch:** `fix/browser-setup-linux-browsers`
> **Size:** S · **Blast:** contained · **Suited:** DeepSeek executes, Sonnet standard in-context Review (contained, S; no §7 invariant touched)
> **Changelog:** `changelog.d/browser-setup-linux-browsers.fixed.md`

Type: fix · Size: S · Blast: contained · Suited: DeepSeek + Sonnet review

## Context

*— claude-sonnet-5-5, 2026-12-15*

On Linux `tentacle browser setup` knows two browsers, Google Chrome stable and
Chromium (`packages/cli/src/browser-install.ts:129` `LINUX_BROWSERS`). A user
with only Brave, Edge or Chrome Beta/Dev gets «no Google Chrome or Chromium
found» and exit 1 (`browser-install.ts:204-216`, thrown at `:265`), though those
browsers read the same native-messaging layout. The two-browser list was an
orchestrator choice nobody asked the owner (`docs/fix/browser-install-linux.md:150`,
decision 1). **Owner decision 2026-12-15** («ok grazie», unowned-decisions
audit #6): widen it now to the Chromium-family browsers with that layout.

**Out of scope (owner):** Snap and Flatpak Chromium (see Notes/debt).

**Other platforms (reported, not changed — a change is a new owner question):**
- macOS: ONE browser, Google Chrome only, written unconditionally
  (`browser-install.ts:183-188`, `macChromeDir` `:134`). Brave/Edge/Chromium on
  macOS are not served.
- Windows: Google Chrome and Chromium only (`browser-install-win.ts:12-15`);
  its own comment says «Edge is not supported anywhere else» (`:11`). Brave and
  Edge on Windows are not served.

So the restriction «only Chrome (+Chromium)» exists on both; Linux is the only
platform this task widens.

**Repro** (executor re-runs before any edit): a fake home whose `.config` holds
only `BraveSoftware/Brave-Browser`, `installBrowser({platform:"linux", ...})` →
throws `no Google Chrome or Chromium found (looked for …/google-chrome,
…/chromium)`; no manifest is written.

## Implementation

*— claude-sonnet-5-5, 2026-12-15*

### Load-bearing assumption

The Linux browsers are data: `browserTargets` maps `LINUX_BROWSERS` to targets
(`browser-install.ts:190-201`, `dir` joined under `linuxConfigHome`) and every
consumer goes through it («ONE source of truth», `:158-163`: install, uninstall,
`nativeHostInstalled`, `status`). Adding rows to the array is therefore enough;
no consumer needs a new code path. The row's `dir` may hold a subpath
(`BraveSoftware/Brave-Browser`): `join(configHome, b.dir)` (`:192`) handles it,
and `existsSync(dir)` (`:199`) is the presence rule unchanged.

### Preconditions

- Install writes the manifest into EVERY present target, names each one
  (`host manifest (<name>): <path>`, `:293-295`) and reports the absent ones as
  `<name>: not found (no <dir>) — skipped` (`:285-287`). Unchanged; with more
  rows the «skipped» list grows to 8 lines on a machine with one browser — see
  Design for the decision.
- `allowed_origins` comes from `manifestJson` (`:244-256`) / `browserExtensionIds`,
  independent of the browser — unchanged.
- All these browsers are Chromium forks that read
  `<user data dir>/NativeMessagingHosts/<host>.json` (the layout the existing
  code uses for Chrome and Chromium). Directory names, to be re-verified by the
  executor against the cited vendor/source pages BEFORE editing (this plan was
  written without network access to them; they are recorded from the vendors'
  documented defaults and must be confirmed, not assumed):

  | Browser | Dir under the config home | Source to cite |
  |---|---|---|
  | Google Chrome Beta | `google-chrome-beta` | Chromium `docs/user_data_dir.md`, «Linux» table |
  | Google Chrome Dev | `google-chrome-unstable` | same table (the Dev channel's package/dir is `unstable`) |
  | Brave | `BraveSoftware/Brave-Browser` | Brave support «Where is my profile» / brave-core `chrome_paths` |
  | Microsoft Edge | `microsoft-edge` | Microsoft Edge docs (user data directory, Linux) |
  | Microsoft Edge Beta | `microsoft-edge-beta` | same |
  | Microsoft Edge Dev | `microsoft-edge-dev` | same |

  If a name cannot be confirmed from a source, DROP that row and say so in
  Execution; never ship a guessed path (it would only be a skipped line, but it
  would claim support).

  **Verified by the executor (2026-12-15, fetched):** Chromium's
  `docs/user_data_dir.md` «Linux» lists `google-chrome`, `google-chrome-beta`,
  `google-chrome-unstable`, `chromium`, and that `$CHROME_CONFIG_HOME` then
  `$XDG_CONFIG_HOME` replace `~/.config`. brave-core
  `chromium_src/chrome/common/chrome_paths_linux.cc` builds
  `<XDG_CONFIG_HOME>/BraveSoftware/Brave-Browser` and says in so many words that
  Brave does NOT use `$CHROME_CONFIG_HOME`. Microsoft's «Native messaging» doc
  (microsoft-edge/extensions/developer-guide) names
  `~/.config/microsoft-edge/NativeMessagingHosts` on Linux and points at the
  Chromium channel pattern for Beta/Dev — Edge's own Linux channel package
  names are `microsoft-edge-beta` / `microsoft-edge-dev`.
- No AGENTS §7 invariant is touched (no wire, persistence, pod or terminal path).

### Design

Extend `LINUX_BROWSERS` (`browser-install.ts:129`) to, in this order (existing
first, so output order for today's users is unchanged):
Google Chrome, Chromium, Google Chrome Beta, Google Chrome Dev, Brave,
Microsoft Edge, Microsoft Edge Beta, Microsoft Edge Dev. Names are the user-facing
labels used in output.

**Config home is per browser** (amended during execution, from the verified
sources above): the Chrome family and Edge read Chromium's shared path logic and
so honour `$CHROME_CONFIG_HOME` first, but Brave reads `$XDG_CONFIG_HOME` only.
With one shared home, a Brave-only machine plus `$CHROME_CONFIG_HOME` would look
for Brave where Brave never goes — a silent skip. So Brave's row is `xdgOnly`
and `browserTargets` picks the XDG home for it.

Orchestrator decisions (each is the recommended option; none weakens a §7 trust
rule — the manifest still names only our extension origins and is written only
under a directory the browser itself created):

1. **Presence = the browser's directory exists**, as today
   (`docs/fix/browser-install-linux.md:152`). We never create a browser's
   profile root.
2. **Absent browsers stay one `skipped` line each**, as today (`:285-287`). Eight
   lines on a one-browser machine is noisy but honest and needs no new output
   format; collapsing them is a separate polish.
3. **The «none found» message is generalised on Linux only**: the head becomes
   `no supported browser found (looked for <dir>, …)` instead of
   `no Google Chrome or Chromium found (…)` (`:204-208`), because the old head
   would now be false. macOS and Windows keep the old wording (their lists did not
   change). The tail stays: `— start the browser once, then run \`tentacle browser setup\`
   again (Snap and Flatpak browsers are not supported)` (`:210-216`), the exit
   code (1) and «nothing written» are unchanged. `noBrowserFound` therefore needs
   the platform (or the target list) to pick the head — the smallest form: use
   the generic head whenever no target has a `registryKey` and the platform is not
   darwin; macOS never reaches it (its single target is always present).
4. **Hints that name «Chrome or Chromium»** — `browser-install.ts:311`
   («start Chrome or Chromium by hand») and `:493` (status link line) — become
   «start your browser by hand» on Linux. Windows' hint (`:309`) is untouched.
5. **Header comment** (`:10-13`) and `BrowserTarget` docs updated to say «the
   Chromium-family browsers listed in `LINUX_BROWSERS`».
6. Docs: `docs/fix/browser-install-linux.md` decision 1 gets a one-line pointer
   to this task («widened by fix/browser-setup-linux-browsers»); no rewrite.

### Files

1. `packages/cli/src/browser-install.ts` — `LINUX_BROWSERS` (`:129`),
   `noBrowserFound`/`noBrowserMessage` (`:204-216`), hints (`:311`, `:493`),
   header comment.
2. `packages/cli/test/browser-install.test.ts` — Linux block (`:239-350` and the
   status/uninstall tests at `:402-464`).
3. `docs/fix/browser-install-linux.md` — the one-line pointer (decision 1).
4. `changelog.d/browser-setup-linux-browsers.fixed.md` — one bullet:
   `- **\`tentacle browser setup\` on Linux now finds Brave, Microsoft Edge (stable, beta, dev) and Google Chrome Beta/Dev**, not only Google Chrome and Chromium; Snap and Flatpak browsers are still not supported.`

### Failure modes

- **Two browsers' dirs exist** (e.g. Chrome + Brave): both get a manifest, both
  named; `written` dedupes by manifest path (`:282-289`), and the new paths are
  distinct, so no collision.
- **`nativeHostInstalled`/status** require EVERY present target current
  (`browser-install-linux.md:158`): a later-installed Brave shows «stale» until
  `setup` is re-run — converges as before.
- **uninstall** removes the manifest of every candidate, present or not
  (`browser-install-linux.md:137`): the new rows are removed too, with no
  separate code.
- **None present**: exit 1, nothing written, message from decision 3.
- **`CHROME_CONFIG_HOME`/`XDG_CONFIG_HOME`**: the XDG home is honoured for every
  row (`xdgConfigHome`); `$CHROME_CONFIG_HOME` moves the Chrome family and Edge
  only, Brave is `xdgOnly` (execution amendment — see Design). Verified in the
  cited sources; a browser found under the wrong home is a silent skip, hence
  the per-row flag. Wrong directory name (the real risk): a browser we cannot
  detect is simply not served, same as today — no regression, but no false claim
  either, hence the verify-or-drop rule.

### Tests

Extend `packages/cli/test/browser-install.test.ts` (fake home, `linux()` env
seam, `makeBrowserDirs` — which already accepts a path with a subdir via
`mkdirSync recursive`). Paths are spelled out literally (the file pins the
contract, `:239-242`):

1. **Each new browser, alone**: for each of the six new `(label, dir)` pairs,
   a home holding only that dir → its manifest exists with `manifestBody()`,
   output contains `host manifest (<label>): <path>`, the other seven are
   `skipped` and their dirs are NOT created. RED before: no such row ⇒ throws
   `BrowserInstallError`.
2. **All eight present** → eight manifests, eight named lines, no `skipped`.
3. **None present** → exit 1, every one of the eight dirs named in stderr,
   «Snap and Flatpak», «start the browser once», nothing written (extends the
   existing test at `:305-322`; updates its `no Google Chrome or Chromium found`
   assertion at `:430` to the Linux wording of decision 3).
4. **Status/uninstall with Brave only**: setup → «installed»; uninstall removes
   the Brave manifest (extends `:402-452`).
5. macOS and Windows tests unchanged and green (their wording and lists did not
   change).
6. Non-vacuity by mutation (§9): drop one row from `LINUX_BROWSERS` → its test
   fails; revert.
7. **Config home split** (execution amendment): `$CHROME_CONFIG_HOME` set, only
   `BraveSoftware/Brave-Browser` under the XDG home → Brave's manifest lands
   there and Chrome is looked for under `$CHROME_CONFIG_HOME`.

No journey test: single-client CLI, no cross-principal path.

## Execution

*— claude-code-2.1.332, 2026-12-15*

**Repro, re-run first (load-bearing).** `.tentacle/tmp/browser-setup-linux-browsers/repro.ts`
— a fake home whose `.config` holds only `BraveSoftware/Brave-Browser`, then
`installBrowser({ platform: "linux", … })`:

```ts
mkdirSync(join(home, ".config", "BraveSoftware", "Brave-Browser"), { recursive: true });
try { console.log("OK:", installBrowser({ configDir, home, self: ["/bin/tentacle"], platform: "linux", env: {} }).join("\n")); }
catch (e) { console.log(`THROWS: ${(e as Error).message}`); }
```

Before: `THROWS: no Google Chrome or Chromium found (looked for …/.config/google-chrome,
…/.config/chromium) — start the browser once, …`, `manifest: false wrapper: false`.
After: `host manifest (Brave): …/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/so.tentacle.browser.json`
(plus seven `skipped` lines), `manifest: true wrapper: true`. So the capability
was actually missing and is now there.

**Directory names verified against fetched sources, before editing** (not assumed):

- Chromium `docs/user_data_dir.md` «Linux»: `google-chrome`,
  `google-chrome-beta`, `google-chrome-unstable`, `chromium`; `$CHROME_CONFIG_HOME`
  then `$XDG_CONFIG_HOME` replace `~/.config`, and `$CHROME_CONFIG_HOME` is
  «specific to Chrome and Chromium».
- brave-core `chromium_src/chrome/common/chrome_paths_linux.cc` (and its
  `patches/chrome-common-chrome_paths_linux.cc.patch`):
  `<XDG_CONFIG_HOME>/BraveSoftware/Brave-Browser`, and the comment «Brave doesn't
  use CHROME_CONFIG_HOME».
- Microsoft «Native messaging» (microsoft-edge/extensions/developer-guide):
  Linux host manifests live in `~/.config/microsoft-edge/NativeMessagingHosts`;
  Beta/Dev follow the Chromium channel pattern → Edge's own Linux channel names
  `microsoft-edge-beta` / `microsoft-edge-dev`.

**As built, in order.**

1. Tests first (`packages/cli/test/browser-install.test.ts`): the Linux constants
   became eight `(dir, label)` pairs and a subpath (`BraveSoftware/Brave-Browser`);
   «each browser alone» loops all eight (its manifest, exactly one `host manifest`
   line, the other seven skipped and their dirs not created); «every browser
   present» expects eight named lines and no `skipped`; «no browser at all» names
   all eight dirs and the Linux head; status/uninstall/uninstall-count updated;
   two new tests (Brave-only setup→installed→uninstall; the `$CHROME_CONFIG_HOME`
   split). **RED on the pre-fix code: 9 fail / 18 pass**, on the property
   (`BrowserInstallError` for a Brave-only home, the old wordings).
2. `packages/cli/src/browser-install.ts`: `LINUX_BROWSERS` widened to the eight
   rows (existing two first), Brave `xdgOnly`; `xdgConfigHome` split out of
   `linuxConfigHome`; `noBrowserFound` picks the head off the target list (Windows
   keeps «no Google Chrome or Chromium found»); install hint and status link say
   «start your browser by hand» on Linux; header comment.
3. Green: 27/27. Adjacent files green: `browser-install-windows`,
   `browser-tools-need-extension`, `setup-status-view` — 31/31.
4. Mutation (§9): dropping the Brave row → 7 fails (every-browser-present,
   each-alone, none-at-all, status-installed, uninstall, Brave-alone,
   config-home); restored → 27/27. Making `browserTargets` ignore `xdgOnly`
   (one shared home) → exactly «CHROME_CONFIG_HOME moves the Chrome family's
   home, never Brave's» fails; restored → 27/27.
5. `docs/fix/browser-install-linux.md` decision 1 gets its pointer;
   `changelog.d/browser-setup-linux-browsers.fixed.md` written.

**Drift from the Implementation.**

- **Config home is per browser** (Design, Preconditions, failure mode, test 7
  amended in place). The plan shared one home for every row and said «drop the
  row» if a source disagrees. Brave's source disagrees, and dropping Brave is not
  the owner's decision — so `xdgOnly` sends Brave to the XDG home while the
  Chrome family and Edge honour `$CHROME_CONFIG_HOME` first. Without it, a
  Brave-only machine with `$CHROME_CONFIG_HOME` set would skip Brave silently.
- **Edge's unit is the target list, not `platform`,** in `noBrowserFound`: the
  Windows list has a `registryKey` and Linux/macOS do not, and macOS' single
  target is always present (unreachable), so no signature change was needed.
- **Edge Beta/Dev dirs are inferred** from the documented channel pattern and
  Edge's Linux channel package names, not a per-channel line in the docs. If one
  is wrong the row is only ever `skipped` (no false «installed») — worth a real
  Linux check with Edge Beta/Dev.
- **Left alone (not in Files):** `browser-status.ts:37`
  (`no_browser: "Chrome not found on this computer"`) and
  `setup-status-view.ts:206` still say «Chrome»; they are terse row labels, not
  the setup message the owner asked about. Follow-up if wanted.

**Verification.** `biome check` clean on the two changed files. `tsc -p
packages/cli` reports **no** error in a changed file (it does report 189 in
untouched files — a standalone-package-project artifact; the gate runs the root
`tsc --noEmit`). The full gate was not run here by instruction; the orchestrator
runs it after this.

Live use: **a real Linux run is not reachable by the agent** — the change is
unverified on a real Linux desktop (fake-home tests only). Verify by running
`tentacle browser setup` on a Linux machine with Brave (or Edge / Chrome Beta)
started once, then loading the extension and checking the popup links. The task
stays in `execution` until the owner (or a Linux machine) does this.

## Review

**Verdict: APPROVE** (no HIGH/MEDIUM findings).

- Gate (touched scope): `bun test packages/cli/test/browser-install.test.ts` 27 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full suite not re-run (diff is one CLI module + its test).
- Mutations (reverted, tree clean afterwards): dropping `xdgOnly` handling → 1 fail (CHROME_CONFIG_HOME/Brave test); dropping the Edge Dev row → 5 fails. Both non-vacuous.
- Premises: `browserTargets` is the single source for install/uninstall/status, so rows are enough — TRUE (diff consumers unchanged). No §7 invariant touched. Diff has no owner IP/user/host/key-path.
- Attacks tried: Brave under `CHROME_CONFIG_HOME` (covered, found nothing); relative/empty XDG falls back to `~/.config` (shared helper, unchanged logic); generic «none found» head on macOS/Windows (gated on `registryKey`, Windows keeps old wording); Windows status hint «start Chrome by hand» preserved.
- Not verified: live use on a real Linux machine (task correctly stays in `execution`); the browser directory names were taken from the doc's cited sources, not re-fetched.
- Same model family as the planner (shared blind spots possible); executor (deepseek) stayed in scope.

*— claude-opus-5-5, 2026-12-15*

## Notes/debt

*— claude-sonnet-5-5, 2026-12-15*

- **Snap and Flatpak Chromium — next step, NOT added, NOT claimed to work.**
  Their sandbox may stop the browser from launching our native host (the host
  wrapper lives under the tentacle config dir, outside the sandbox; Snap's
  confinement and Flatpak's portal can block both reading the manifest from the
  sandboxed config path and exec'ing a host binary). Add them only after a real
  test on a Linux machine that shows, for each of Snap Chromium and Flatpak
  Chromium: (1) where the browser reads the manifest from (the path inside
  `~/snap/…` / `~/.var/app/…`); (2) that a manifest written there is picked up;
  (3) that the browser actually launches the host wrapper and the extension
  reaches the hub (popup «linked») — or exactly which permission/override
  (e.g. a Flatpak `--filesystem`/`--talk-name`, a Snap interface) is needed and
  whether setup may apply it. Until then the «Snap and Flatpak browsers are not
  supported» tail stays.
- **macOS and Windows** serve only Google Chrome (and, on Windows, Chromium):
  Brave/Edge/Chrome Beta are unserved there (see Context). Widening them is a
  separate owner question.
- Eight `skipped` lines on a one-browser machine (Design 2) — collapse into one
  line if it proves noisy.
- Brave Beta/Nightly, Vivaldi, Opera, Chromium forks with other dir names: not
  in the owner's list; not added.
