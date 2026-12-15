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
- No AGENTS §7 invariant is touched (no wire, persistence, pod or terminal path).

### Design

Extend `LINUX_BROWSERS` (`browser-install.ts:129`) to, in this order (existing
first, so output order for today's users is unchanged):
Google Chrome, Chromium, Google Chrome Beta, Google Chrome Dev, Brave,
Microsoft Edge, Microsoft Edge Beta, Microsoft Edge Dev. Names are the user-facing
labels used in output.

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
- **`CHROME_CONFIG_HOME`/`XDG_CONFIG_HOME`**: honoured for every row
  (`linuxConfigHome`, `:150-156`) — Brave/Edge use the same config home on Linux;
  confirm in the cited sources. If a source says otherwise for one browser, drop
  that row (see Preconditions).
- **Wrong directory name** (the real risk): a browser we cannot detect is simply
  not served, same as today — no regression, but no false claim either, hence
  the verify-or-drop rule.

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

No journey test: single-client CLI, no cross-principal path.

## Execution

*— (empty until executed)*

Live use: **a real Linux run is not reachable by the agent** — the change is
unverified on a real Linux desktop (fake-home tests only). Verify by running
`tentacle browser setup` on a Linux machine with Brave (or Edge / Chrome Beta)
started once, then loading the extension and checking the popup links. The task
stays in `execution` until the owner (or a Linux machine) does this.

## Review

*— (empty until reviewed)*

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
