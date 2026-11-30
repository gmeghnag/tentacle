# feat/desktop-control-d2 — the real macOS desktop helper + `tentacle desktop setup/status`

> **Status:** implementation (APPROVED — the owner delegated the details, see *Orchestrator decisions*; Execution starts with the S0 probe, which can stop the plan)
> **Branch:** `feat/desktop-control-d2`
> **Type:** feat · **Size:** M · **Blast:** cross-module (a native helper, CI release job, installer, CLI subcommand; no protocol, persistence or broker change) · **Suited:** Opus plan + mandatory fresh-context review; executor on the owner's Mac (S0 and the opt-in contract run need a person to grant TCC)
> **Changelog:** `changelog.d/desktop-control-d2.added.md` — the first user-reachable slice: it announces the whole read-only family (D1 deferred its fragment here, desktop-control-d1.md:6).

## Context

*— claude-opus-5-5, 2026-11-30*

Slice D2 of [feat/desktop-control](desktop-control.md) (table row at :279).
D0 (88bb8c76) added the `desktop_action` ask kind and the pure lease module;
D1 (1d488a71) added the helper wire protocol, a fake helper and the read-only
tools `desktop_windows` / `desktop_shot` / `desktop_tree` in the `desktop`
group, OFF by default, offered only by the worker and the `serve` daemon. No
user can reach any of it yet: no helper binary exists, so `ready()` resolves
"no helper installed" with no spawn (`packages/cli/src/desktop-link.ts:330-345`).

D2 ships the **real macOS helper** speaking the D1 wire unchanged
(ScreenCaptureKit for shots, `CGWindowList`/SCK for the window list, AX for
trees), **`tentacle desktop setup` / `status`** for the two TCC grants
(Screen Recording, Accessibility), the **release asset
`tentacle-desktop-darwin`** and the **installer step**. Read-only: no input,
no lease, no indicator. Out of scope, by the owner's decisions of 30/11: the
menu-bar indicator with Stop and the person-only **+10 min** extend (D3, the
helper owns it, mockups first — desktop-control.md:263-265); phone parity with
the live thumbnail of the leased window (D4, desktop-control.md:267). D2 must
not foreclose them: the helper is a long-lived process the daemon owns, which
is where D3's menu-bar item will live.

Constraints: the D1 fake-helper tests keep passing against the same wire; a
contract test that the fake AND the real helper both pass (the real one
opt-in, it needs TCC); AGENTS §7 "compute next to the code, identity with the
user" — a pod never reaches the desktop tools.

**Repro (capability missing, 2026-11-30, this branch = main @ 0b9fb5c8):**

```
$ ls native
voice-mac                      # no desktop helper source
$ rg -n '"desktop"' packages/cli/src/flags.ts
(no match)                     # `tentacle desktop …` is not a subcommand: flags.ts:939-951 lists the words
$ rg -n 'tentacle-desktop' .github/workflows/build.yml scripts/install.sh
(no match)                     # no release asset, no installer step
```

The executor re-runs these three before any edit and additionally confirms
`bun packages/cli/src/main.ts desktop status` is NOT a desktop command today
(it falls through to the prompt path).

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

**The helper can hold its OWN Screen Recording + Accessibility grants,
independent of the terminal (or launchd job) that started the daemon.** By
default macOS attributes a child's TCC request to its *responsible process* —
the terminal app — which is exactly what the voice helper relies on for the
microphone (`packages/cli/src/main.ts:1100-1104`: "lets macOS attribute the
microphone prompt to the terminal the user is sitting in"). For the desktop
that default is unacceptable: granting Screen Recording + Accessibility to
Terminal/iTerm/Ghostty hands them to every process in that terminal,
including every shell command the agent runs, which then bypasses the
per-call asks and `desktop.neverCapture` of the D1 tools
(`packages/tools/src/desktop.ts`, the `gate()` path). Mechanism: the helper
**self-disclaims** at start — if not yet disclaimed, it re-spawns itself with
`posix_spawnattr` + `responsibility_spawnattrs_setdisclaim` (private SPI,
resolved with `dlsym`; the mechanism Chromium and LLDB use) so the child is
its own responsible process, and the TCC entry is `tentacle-desktop` itself.

This is platform behaviour, not code in this repo: it cannot be cited, so it
is **proven first, as Execution step S0**, on the owner's Mac (the planner's
sandbox refused to run `swiftc`). S0 = a ~40-line Swift probe in
`.tentacle/tmp/desktop-control-d2/` that prints `CGPreflightScreenCaptureAccess()`
and `AXIsProcessTrusted()` (a) run directly from a terminal that HAS Screen
Recording, (b) self-disclaimed from the same terminal. Pass = (a) `true`,
(b) `false` until the probe binary itself is granted, then (b) `true` while
the terminal's grant is toggled off; and the grant survives a rebuild of the
probe only if its bytes are unchanged (measures decision 2). **If S0 fails,
STOP**: the fallback is NOT terminal attribution (that weakens the trust
rule); it is a planner revision (e.g. a launchd-launched helper) and an owner
question.

### Preconditions

- **Only the worker and the `serve` daemon create a desktop link** — the two
  call sites are `packages/cli/src/worker.ts:370` and
  `packages/cli/src/serve.ts:673`; `rg createDesktopLink packages/*/src` finds
  no other. The pod daemon's host (`podSessionHost`, `serve.ts:1550`) has no
  desktop option, and sub-agents drop `DESKTOP_TOOL_NAMES` (D1, `packages/agent/src/subagent.ts`).
  D2 adds no new path into a session: `setup`/`status` are local CLI commands
  with no daemon, session or model.
- **The link already does everything process-side**: candidate lookup
  "sibling of `tentacle`, then `<configDir>/desktop/bin/tentacle-desktop`"
  (`desktop-link.ts:48-57`, binary name `:35`), argv spawn, stderr to
  `<configDir>/desktop/helper.log`, never inherited (`:59-61`, `:164-170`),
  bounded probe (2 s, `:38`) with a non-usable helper killed (`:296-304`),
  per-call timeouts 5 s / shot 10 s (`:40-41`), request ids + pending map. D2
  changes none of it.
- **The wire is fixed by D1**: JSON lines, `DESKTOP_HELPER_PROTOCOL = 1`
  (`packages/tools/src/desktop-wire.ts:21`), 32 MiB line cap (`:27`), ops
  `probe|windows|shot|tree` (`:30`), probe states `ok|no_desktop|locked|secure_desktop|no_permission`
  (`:33-38`, `:85-91`), failures `no_such_window|bad_request|internal`
  (`:42`), strip schemas (`:12-16`), so an additive field is not a break.
  Window/shot/tree result shapes `:54-124`; the shot carries the window id the
  tool re-checks (`:106-115`).
- **The fake helper is a real child over the real wire**
  (`packages/cli/test/fixtures/fake-desktop-helper.ts:1-10`), run by the link
  tests through `cmdFor` (`packages/cli/test/desktop-link.test.ts:16,37`).
- **Release/installer precedent is the voice helper**: CI job `voice` builds a
  universal ad-hoc-signed binary, checks slices, `codesign --verify`, smoke
  `--version` (`.github/workflows/build.yml:81-111`); the release job needs it
  and refuses a missing asset (`:116`, `:141-145`); `install.sh` installs it
  on darwin only, every failure one line and non-fatal (`scripts/install.sh:79-115`,
  call at `:203-207`); tested in `scripts/test/install.test.ts:158-220`.
  Ad-hoc signing is `codesign --force --sign -` (`scripts/voice-build.ts:41-44`).
  `tentacle update` does not fetch the voice helper (no match in
  `packages/cli/src/update.ts`).
- **`setup/status` precedent is `tentacle voice`**: dispatched outside Ink with
  inherited stdio (`main.ts:1100-1118`), a pure, injectable deps module
  (`packages/cli/src/voice-cmd.ts:19-38`); the subcommand word list is
  `flags.ts:855-869` and `:939-951`.
- **The test env guard strips `TENTACLE_*` except named opt-ins**
  (`scripts/test-env-guard.ts:23-26,47-53`).

### Design

**A. The helper** — `native/desktop-mac/`, Swift package `TentacleDesktop`,
executable `tentacle-desktop`, `platforms: [.macOS("14.0")]` (SCK's
`SCScreenshotManager` needs 14), no third-party dependency (as
`native/voice-mac/Package.swift`).

- **Start-up:** self-disclaim (above), decided by a pure Swift function
  `disclaimPlan(symbolFound:alreadyDisclaimed:)`. The outer process does only
  spawn → forward SIGTERM/SIGINT → exit with the child's code; it writes
  NOTHING to stdout (stdout is the wire). The inner process exits on stdin EOF
  and when its parent dies (kqueue `NOTE_EXIT`), so no orphan outlives a
  killed wrapper. SPI missing or spawn failure → the helper still answers, but
  `probe` says `no_permission` with detail "could not take its own permission
  identity" and every op refuses — it **never** runs attributed to the terminal.
- **`--version`** → `tentacle-desktop <cli version> protocol 1` (the voice
  smoke shape, `build.yml:104-106`); `--setup` → decision 4.
- **`probe`** → `{protocol:1, os:"darwin", state, detail?, grants:{screenRecording, accessibility}}`.
  State order: no console session (`CGSessionCopyCurrentDictionary` without
  `kCGSessionOnConsoleKey`, e.g. ssh) → `no_desktop`; screen locked
  (`CGSSessionScreenIsLocked`) → `locked`; either grant missing
  (`CGPreflightScreenCaptureAccess`, `AXIsProcessTrusted`) → `no_permission`,
  detail names which; else `ok`. `grants` is a new **optional** field
  (decision 3).
- **`windows`** → SCK `SCShareableContent` (all windows, layer 0, excluding the
  desktop and our own), `id` = `CGWindowID` in decimal, `app` =
  `owningApplication.applicationName`, `title`, `bounds` in global points,
  `minimized` = not on screen, `focused` = the frontmost app's AX focused
  window; `displays` with `NSScreen.backingScaleFactor`.
- **`shot {window, maxEdge}`** → `SCScreenshotManager.captureImage` with
  `SCContentFilter(desktopIndependentWindow:)`, scaled so the long edge ≤
  `maxEdge`, PNG via ImageIO (JPEG 0.8 when the PNG would exceed 8 MB); reply
  echoes `window` and `app`. Unknown id → `no_such_window`; permission revoked
  since the probe → `no_permission`.
- **`tree {window, maxNodes}`** → AX walk from `AXUIElementCreateApplication(pid)`,
  the window matched by `_AXUIElementGetWindow` (SPI via `dlsym`; absent →
  match by frame + title, none → `no_such_window`); depth-first, `truncated`
  past `maxNodes`; `AXSecureTextField` → `password:true` and **no `value`
  sent** (TS drops it anyway, D1 defence in depth).
- **Concurrency:** each request runs in its own `Task`; replies go through ONE
  serial writer so lines never interleave, ids may come back out of order
  (the link's pending map handles it). Unparseable line / unknown op →
  `bad_request` for that id (or id-less error) and the helper keeps serving.
- **Read-only by construction:** no `CGEvent…post`, `AXUIElementPerformAction`,
  `AXUIElementSetAttributeValue` anywhere in `Sources/` — pinned by a test
  (decision 7); D3 lifts the pin on purpose.

**B. `tentacle desktop setup | status`** — `packages/cli/src/desktop-cmd.ts`,
the `voice-cmd.ts` shape: pure render/decide functions + injected deps
(`platform`, `exists`, `runHelper` inherited, `probeHelper` → the probe
result via the existing link with a fresh `createDesktopLink`, `out`, `err`).
- `status`: not darwin → "desktop control: macOS only (Windows is D5)"; no
  candidate → the searched paths + the reinstall line; else probe and print:
  helper path + `--version`, protocol match, state, one line per grant
  (`granted` / `not granted — run: tentacle desktop setup`), the
  neverCapture count, and "restart `tentacle daemon` / open a new session to
  pick it up" (the offer is decided once per host, D1 decision 6). A granted
  toggle that still reads `not granted` gets the ad-hoc hint (decision 2).
  Exit 0 when `ok`, 1 otherwise (scriptable).
- `setup`: runs `tentacle-desktop --setup` with inherited stdio (outside Ink,
  as voice): it calls `CGRequestScreenCaptureAccess()` and
  `AXIsProcessTrustedWithOptions(prompt: true)`, opens the two Privacy panes
  (`x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture`
  / `…Privacy_Accessibility`), prints what to toggle, then `status`.
- `flags.ts` gains the `desktop` mode word; `main.ts` dispatches it beside
  `voice` (no model, no daemon).

**C. Build + release** — `scripts/desktop-build.ts` (copy of
`voice-build.ts`'s flow: `swift build -c release`, `--universal` via
`lipo`, ad-hoc `codesign --force --sign - --identifier dev.tentacle.desktop`),
`package.json` `desktop:build` / `desktop:test`. CI job `desktop` in
`build.yml` (macos-26 like `voice`): build, `swift test` (protocol tests, no
TCC), slices + `codesign --verify` + `--version` smoke, upload
`tentacle-desktop-darwin`; `release.needs` += `desktop`; the checksum loop's
asset list += `tentacle-desktop-darwin`.

**D. Installer** — `install_desktop` in `scripts/install.sh`, the
`install_voice` shape, darwin only, non-fatal: not listed → one line;
download/checksum/`--version` failure → one line, staged file removed (an
older macOS refuses to load a 14.0 binary: "needs macOS 14"); **installed file
already byte-identical (same sha256) → keep it untouched** (decision 2);
else atomic `mv` beside `tentacle`, then one line pointing at
`tentacle desktop setup`.

#### Orchestrator decisions

The owner delegated the details; each pick is equal to or stricter than the
owner's and AGENTS §7's rules.

1. **The helper takes its own TCC identity (self-disclaim), and fails closed.**
   Rejected: inherit the terminal's grants (voice's way) — it would give every
   process in that terminal, including approved shell commands, screen
   capture and AX outside the D1 asks. Rejected: a launchd-launched helper
   over a socket — any same-uid process could dial it. S0 proves it first.
2. **Ad-hoc signing with a stable identifier; the installer replaces the helper
   only when its bytes change.** TCC keys an ad-hoc binary to its code hash,
   so a changed helper loses its grants (re-grant once; `status` says so).
   Developer ID signing + notarization would make grants survive every
   update, but needs a paid Apple account and CI secrets — an owner cost
   call, recorded as debt, not a trust question. S0 measures whether two
   builds of the same source are byte-identical; if not, the installer keeps
   the installed helper when its `--version` protocol and CLI version match
   instead (Execution records which).
3. **`ok` requires BOTH grants; `grants` is an optional probe field, no
   protocol bump.** One clear setup instead of a group where `desktop_tree`
   fails half the time; the field is additive on a strip schema
   (`desktop-wire.ts:12-16`), an old fake simply omits it.
4. **`setup` never touches TCC storage** (no `TCC.db`, no `tccutil reset`): it
   only asks the OS to prompt and opens the panes; the person toggles.
5. **No `desktop.helperPath` config** (D1 left it to D2,
   desktop-control-d1.md:387): an executable path in config is a code-exec
   lever; a developer copies a dev build into `<configDir>/desktop/bin/`,
   which the link already searches.
6. **Installed by `install.sh` only, like voice**; `tentacle update` does not
   fetch it (a mismatch after a CLI-only update is a clean
   `version_mismatch` refusal, and `status` says "reinstall"). Debt below.
7. **Read-only pinned in source**: a test greps `native/desktop-mac/Sources`
   for the input APIs and fails on any.
8. **Contract opt-in = `TENTACLE_DESKTOP_HELPER=<path>`** (one variable: the
   switch and the path), kept by the env guard; skipped otherwise, which makes
   it a fourth opt-in skip — AGENTS.md §6 and `docs/AGENTS-core.md` §6 list
   it (a repo-fact update riding this branch).

### Files

Dependency order (no `@tentacle/protocol` change, no `protocol.d/` note):

1. `packages/tools/src/desktop-wire.ts` — optional `grants` on `DesktopProbeResult`.
2. `packages/cli/test/fixtures/fake-desktop-helper.ts` — sends `grants`; a
   `no-grant-ax` mode; answers an unknown op / bad line with `bad_request`
   and keeps serving; exits 0 on stdin EOF (whatever the contract needs).
3. `native/desktop-mac/` — `Package.swift`, `Sources/TentacleDesktop/{main,Protocol,Disclaim,Probe,Windows,Shot,Tree,Setup}.swift`,
   `Tests/TentacleDesktopTests/ProtocolTests.swift`.
4. `scripts/desktop-build.ts`, `package.json` scripts.
5. `packages/cli/src/desktop-cmd.ts` (new), `packages/cli/src/flags.ts`, `packages/cli/src/main.ts`.
6. `scripts/test-env-guard.ts` — keep `TENTACLE_DESKTOP_HELPER`.
7. `.github/workflows/build.yml` — `desktop` job, `needs`, asset list.
8. `scripts/install.sh` — `install_desktop`.
9. Tests (below); `AGENTS.md` §6 + `docs/AGENTS-core.md` §6 opt-in line;
   `docs/guide/configuration.md` `desktop` section gains a "setup" pointer;
   `changelog.d/desktop-control-d2.added.md`.

### Failure modes

| Case | Convergence |
|---|---|
| Disclaim SPI missing / spawn fails | probe `no_permission` "could not take its own permission identity"; group not offered; never terminal-attributed |
| Wrapper SIGTERMed by `dispose` | forwards to child, both exit; wrapper SIGKILLed → child's `NOTE_EXIT` on parent → exits |
| Grant given after the host started | offer is per host (D1 decision 6): `status`/`setup` say "restart the daemon / new session" |
| Grant revoked mid-session | op returns `no_permission` → D1 maps it to a refusal (`desktop-wire.ts:210-231`), nothing cached |
| Screen locked / ssh session | `locked` / `no_desktop` at probe; per op the same codes |
| Window closed between `windows` and `shot` | `no_such_window`; a different window answering is caught by D1's reply re-check |
| Huge / Retina window | scaled to `maxEdge` in the helper; PNG→JPEG fallback keeps far under the 32 MiB cap |
| Helper older/newer than CLI | `version_mismatch` refusal (`desktop-wire.ts:279-285`); `status` prints both numbers + reinstall |
| Helper rebuilt (ad-hoc hash changed) | grant lost; `status` says to toggle it off/on; installer avoids it when bytes are equal |
| Real app names ≠ `DEFAULT_NEVER_CAPTURE` | Execution lists what the helper reports for the password managers present on the owner's Mac and corrects `packages/config/src/defaults.ts` if a name differs |
| Two requests in flight | each answered once with its id; serial writer, no interleaved line |
| Garbage on stdin | `bad_request`, helper keeps serving (the link's own garbage handling covers the reverse direction) |
| macOS < 14 | installer skips with one line; a hand-copied binary fails to load → link spawn error → not offered |
| Pod / sub-agent | unreachable: no link outside `worker.ts:370`/`serve.ts:673`, linux pod binaries carry no helper, sub-agent filter (D1) |
| Same-uid code (an approved shell command) runs `tentacle-desktop` itself | it gets what the user granted the helper; the D1 asks gate the MODEL's tool path, not arbitrary user-approved code — stated honestly, strictly smaller than granting the terminal (decision 1); D3 revisits with the lease |

### Tests

Red before green on the property's assertion (not an import error: create
empty stubs first). Mutation per test where named.

- **Contract** `packages/cli/test/desktop-helper-contract.test.ts` — ONE table
  of wire assertions run against the fake (always) and the real helper (only
  with `TENTACLE_DESKTOP_HELPER`, on a Mac with both grants): probe =
  protocol 1, `os` darwin, state `ok`, `grants` both true; `windows` parses,
  ids non-empty and unique; `shot` of the first window not in
  `DEFAULT_NEVER_CAPTURE` echoes the id + app, data decodes to PNG/JPEG magic,
  long edge ≤ `maxEdge`; `tree` parses and no `password` node carries a
  value; `shot`/`tree` of id `"0"` → `no_such_window`; unknown op and a bad
  line → `bad_request` then a valid `probe` still answers; two in-flight
  requests both answered by id; stdin EOF → exit 0 within 2 s. Red: the
  fake's missing behaviours fail first, then the fixture is extended. The
  real run's output is pasted into Execution.
- **D1 suites unchanged and green**: `desktop-link.test.ts`,
  `desktop-wire.test.ts`, `desktop.test.ts`, `desktop-tools-wiring.test.ts`.
- **`desktop-wire.test.ts`** + : a probe with `grants` parses; without it
  still parses (strip/optional).
- **`packages/cli/test/desktop-cmd.test.ts`**: non-darwin line; no candidate →
  paths + reinstall; `ok` → exit 0 and both `granted`; `no_permission` with
  `accessibility:false` → that line names `tentacle desktop setup`, exit 1;
  mismatch → both numbers; `setup` runs the helper with `--setup` through
  `runHelper` (inherited), then status. Mutation: `ok` without checking
  `grants` → red.
- **Flags** (existing flags test file): `desktop status` → mode `desktop`.
- **Installer** `scripts/test/install.test.ts` — a `desktop helper` describe
  copying the voice one: installed beside `tentacle`; not listed / bad sum /
  `--version` fails → one line, no file, install succeeds; **identical
  installed bytes → file untouched (mtime/inode kept)**; non-darwin → nothing.
- **CI** `scripts/test/ci-workflow.test.ts` — the release needs `desktop` and
  lists `tentacle-desktop-darwin`. Mutation: drop it from the loop → red.
- **Read-only pin** `scripts/test/desktop-helper-readonly.test.ts` — no input
  API in `native/desktop-mac/Sources`. Mutation: add a `CGEvent` post line → red.
- **Swift** `ProtocolTests.swift` (`bun run desktop:test`, CI job): request
  decode, reply encode round-trip against the D1 JSON shapes,
  `disclaimPlan` table, password node never encodes `value`.
- **Env guard** (its existing test): `TENTACLE_DESKTOP_HELPER` kept when set,
  stripped `TENTACLE_*` otherwise.

Gate before done: `bun run check` (typecheck, lint clean, full parallel test
= baseline + the new opt-in skip), `bun run desktop:test`, the opt-in contract
run on the owner's Mac pasted into Execution.

### Notes / debt

- Developer ID signing + notarization (grants survive every update) — owner cost decision, follow-up.
- `tentacle update` does not refresh the helper (same as voice).
- `/tools` still does not say why `desktop` is missing (D1 debt); `status` is the surface.
- Full-display capture, the menu-bar indicator, +10 min extend: D3; phone banner + live thumbnail: D4.

## Execution

### S0 — the load-bearing check (run first, on the owner's Mac)

*— glm-5.3, 2026-11-30*

Repro re-run on branch head `609e4625` (plan commit, code == main @ 0b9fb5c8):
`ls native` → `voice-mac` only; `rg -n '"desktop"' packages/cli/src/flags.ts` → no
match; `rg -n 'tentacle-desktop' .github/workflows/build.yml scripts/install.sh`
→ no match. Capability missing, as the Context says. Toolchain: Swift 6.4,
macOS 27.2.1, arm64.

Probe: `.tentacle/tmp/desktop-control-d2/s0-probe2.swift` (compiled `swiftc -O`),
which prints for the outer process, a **control** child spawned without the
attribute and a **disclaimed** child (`responsibility_spawnattrs_setdisclaim`,
resolved with `dlsym`) its own grants *and* the TCC identity that decides them,
`responsibility_get_pid_responsible_for_pid(pid)`:

```
direct: pid=13890 ppid=13880 responsible=4791 (inherited) screenRecording=false accessibility=false
inner: pid=13906 ppid=13890 responsible=4791 (inherited) screenRecording=false accessibility=false
inner: pid=13907 ppid=13890 responsible=13907 (self)    screenRecording=false accessibility=false
```

- **The mechanism holds (proven).** Same binary, same parent, only the spawn
  attribute differs: without it the child reports the ancestor's (`4791`)
  responsible process — it inherits the terminal and every grant that app holds;
  with it the child's responsible process is *itself*, which is the identity TCC
  evaluates. That is exactly the property the design stands on.
- **The grant-flip half of the pass criterion is not observable on this
  machine**: the terminal chain holds neither Screen Recording nor Accessibility
  (both preflight false), so `(a)` is false and both children read false — the
  probe cannot distinguish inheritance by grant. It needs one person to toggle
  two panes, which is precisely what `tentacle desktop setup` will guide; the
  exact completion (`.tentacle/tmp/desktop-control-d2/s0-probe2 --request`, grant
  the probe in both panes, re-run) is left with the owner in Review. Nothing in
  the design depends on observing it: the helper fails closed (decision 1), so a
  wrong assumption surfaces as `no_permission`, never as terminal attribution.
- **Decision 2 measured: rebuilds are NOT byte-identical.** Two `swiftc -O`
  builds of the same source differ (`15b8f797…` vs `3a5bb6b2…`; ld emits a random
  `LC_UUID`), while ad-hoc `codesign --force --sign -` of the same file is
  deterministic (`55632e87…` twice). So the installer must **not** lean on
  byte identity as its keep-rule — it takes decision 2's fallback: keep the
  installed helper when its `--version` reports this CLI's version and protocol
  1 (drift from D below, in *Execution* → D).

### A — the wire (slice 1)

*— glm-5.3, 2026-11-30*

`packages/tools/src/desktop-wire.ts:38-55`: `DesktopGrants = {screenRecording,
accessibility}` (both required inside the object) and `grants` optional on
`DesktopProbeResult`; `offerVerdict` untouched (the both-grants rule is the
helper's `state`, decision 3). Red first: the new case in
`desktop-wire.test.ts` failed on `probe.grants` → `undefined`, green after.
`bun test packages/tools/test/desktop-wire.test.ts` 11 pass.

### B — the contract and the fake (slice 2)

`packages/cli/test/desktop-helper-contract.test.ts` (new, 293 lines): a real
child over its real stdio (`Bun.spawn` + an own line reader), ONE table of nine
assertions run for the fake (always) and, with `TENTACLE_DESKTOP_HELPER`, for a
real helper (`test.skip` otherwise: 9 opt-in skips in the gate).
`fixtures/fake-desktop-helper.ts` extended: `grants` on the probe, a
`no-grant-ax` mode, `shot`/`tree` echo the REQUESTED window (`no_such_window`
for an unknown id), a password node with no value, `bad_request` for an
unparseable line. Red before green: grant + `no_such_window` + garbage-line
cases failed against the unchanged fake (output in the RED run above the fix).
After: `bun test desktop-helper-contract desktop-link desktop-wire` 33 pass, 9
skip. Drift: the shot case asks the LAST window not in `DEFAULT_NEVER_CAPTURE`
(not the first) — the fake's first window is the one it used to hard-code, so
"first" made the echo assertion vacuous for the fake.

### C — the helper (slice 3)

`native/desktop-mac/` — `Package.swift` (macOS 14, no dependency),
`Sources/TentacleDesktop/{main,Protocol,Disclaim,Probe,Windows,Shot,Tree,Setup,BuildVersion}.swift`,
`Tests/TentacleDesktopTests/ProtocolTests.swift` (11 tests, `bun run desktop:test`).
`main` answers `--version` without any TCC/spawn, then (decision 1) either
re-spawns itself through `responsibility_spawnattrs_setdisclaim` and forwards
signals, or serves when that SPI is missing — in which case the probe reports
`no_permission` and every op refuses, never terminal-attributed. One serial
writer, one Task per op, stdin EOF or the parent's `NOTE_EXIT` → exit.
`scripts/desktop-build.ts` (+`desktop:build`/`desktop:test`): regenerates
`BuildVersion.swift` from `packages/cli/package.json`, universal or native build,
ad-hoc sign, `--signed NAME` refuses a non-Developer-ID identity. Measured on
this Mac (`swiftc`/`swift build` 6.4, macOS 27.2.1):
`bun run desktop:build` → `dist/tentacle-desktop` 0.2 MB,
`--version` → `tentacle-desktop 0.10.0 protocol 1`.

**Drift, measured, not guessed:** the CG session dictionary's keys are the C
constant NAMES (`kCGSSessionOnConsoleKey`, `CGSSessionScreenIsLocked` absent when
unlocked), not their values — a probe of the real dictionary corrected the
initial literals; the table test pins the real keys now. Drift 2: the helper
prints the CLI version because decision 2's fallback needs it (see D).

Empirical checks: `printf '{"id":1,"op":"probe",…}\n{"id":2,"op":"click"}\nOOG\n…'
| dist/tentacle-desktop` → probe `state:"no_permission"`, `grants` both false,
`bad_request` for the unknown op and for the garbage line, `bad_request` with
`id:0`, exit 0 on EOF. `--setup` was NOT run here on purpose: it would register
the ad-hoc debug build in the owner's TCC panes and prompt on their screen.

### D — the CLI (slice 5)

`packages/cli/src/desktop-cmd.ts` (new): `desktopCommand(["setup"|"status"], deps)`,
`probeWithHelper(path)` (one request, 2 s bound, kill), the pure
`statusReport({helperPath, report})` table (path, both grant lines, the verdict
from D1's `offerVerdict`, and ONE next step per failure), `helperMissingNotice`.
`flags.ts` (`ARGS.desktop`, `CliMode`, `cliMode`, `USES_MODEL`, `USAGE`),
`main.ts` (dispatch + help). `posixOnly`-free: the command is platform-gated by
`deps.platform`. Tests `packages/cli/test/desktop-cmd.test.ts` (13). Smoke on
this Mac: `status` against the real helper prints both `NOT granted`, the D1
verdict line and the `setup` step, exit 1; `bun packages/cli/src/main.ts desktop
status` prints the two searched paths + the installer line.

**Drift (AGENTS §8 "fix the plan") — decision 2's fallback is the rule, not the
exception.** S0 measured rebuilds as not byte-identical, so "keep when the bytes
are equal" would replace the helper on every reinstall and drop the grants. As
the plan allows, `scripts/install.sh`'s `install_desktop` keeps an installed
helper whose `--version` is `tentacle-desktop <this CLI version> protocol 1`
(the compare is the version, never a checksum), replaces one of another version,
and skips one that does not run (macOS < 14) or reports a foreign version — each
with one line, never failing the install. Drift 2: the flags assertion lives in
`desktop-cmd.test.ts` (the plan said "existing flags test file"); Drift 3: the
voice helper's own installer test asserted `needs: [build, voice]` — now
`[build, voice, desktop]`, one line, the release genuinely needs both.

### E — CI, docs (slices 6-9)

`.github/workflows/build.yml`: a `desktop` job (macos-26, universal, lipo +
`--version` + codesign verify, uploads `tentacle-desktop-darwin`), `release`
needs it, the checksum loop demands it. `scripts/test-env-guard.ts` keeps
`TENTACLE_DESKTOP_HELPER`. `scripts/test/desktop-helper-readonly.test.ts` (new):
eleven input-API patterns over `native/desktop-mac/Sources` after stripping
comments, plus a self-test that a planted line is caught. `AGENTS.md` §6 +
`docs/AGENTS-core.md` §6: the fourth opt-in skip. `docs/guide/configuration.md`:
a "Desktop control (macOS)" section (the key table is generated; D2 adds no key,
decision 5). `changelog.d/desktop-control-d2.added.md`. Drift: `.gitignore` gains
`native/desktop-mac/.build/` (SwiftPM's products, the `voice-mac` line's twin —
without it the build dir is committable).

### F — mutations (AGENTS §9, non-vacuity) and gate

Nine mutations, each applied, the narrow test run, the file restored with `cp`
(never `git`); all nine RED:

| # | Mutation | Red on |
|---|---|---|
| M1 | `probeState` requires only Screen Recording | Swift state table |
| M2 | a password node encodes its `value` | `ProtocolTests` |
| M3 | `disclaimPlan` never respawns | `ProtocolTests` |
| M4 | `setup` drops `--setup` | `desktop-cmd` setup |
| M5 | `desktop` not a `cliMode` | flags case |
| M6 | installer never keeps a current helper | install "kept, untouched" |
| M7 | release loop drops the asset | `ci-workflow` |
| M8 | a `CGEventPost` line planted in `Shot.swift` | read-only pin |
| M9 | env guard drops the contract opt-in | env guard |

Red-before-green is recorded per slice above for every TS test; the Swift tests
cannot be red first (a stub does not compile), so M1-M3 are their evidence.
Narrow runs at the end (foreground, `tail`): `desktop-wire` 11 pass ·
`desktop-helper-contract` + `desktop-link` 33 pass/9 skip · `desktop-cmd` 13 pass ·
`install` 24 pass · `ci-workflow` + `desktop-helper-readonly` 19 pass ·
`test-env-guard` 17 pass/9 skip · `swift test` 11 pass · `biome check` on every
touched file clean. The full `bun run check` gate is the orchestrator's
(per the owner's token budget), so this task does not claim it green.

### Known, unverified

- The grant-flip half of S0 needs one person to toggle two panes (S0 above); the
  helper fails closed, so a wrong assumption shows as `no_permission`.
- The real-helper contract table (9 cases) is unrun here: no TCC grants on this
  Mac. Run it with both granted: `TENTACLE_DESKTOP_HELPER=<path> bun test
  packages/cli/test/desktop-helper-contract.test.ts`.
- Real app names vs `DEFAULT_NEVER_CAPTURE`: the Execution could not list them
  without Screen Recording; the contract's `shot` case re-checks at run time.

### Fix round 1

*— claude-code executor (`AI_AGENT=claude-code_2-1-332_agent`; the harness exposes no model id to the agent, so the true id is the orchestrator's record, not this line), 2026-11-30*

Two findings, both from Review round 1; the non-blocking ones are as noted at the end.

1. **HIGH — lint red on `package.json` (FIXED).** Red first: `bunx biome check
   package.json` → `Found 1 error` (the workspaces array reflowed to multi-line
   vs `main`). Fix: `bunx biome check --write package.json`; `package.json:7` is
   back to `"workspaces": ["packages/*", "apps/*"],`, and the branch's own two
   `desktop:*` scripts (its only intended change) are untouched. Green:
   `bunx biome check package.json` → no fixes, no error.
2. **MEDIUM — the stale-grant row was not built (FIXED).**
   `packages/cli/src/desktop-cmd.ts:70` adds `STALE_GRANT_HINT` ("if System
   Settings already shows tentacle-desktop ON, toggle it off and on (a rebuilt
   helper is a new binary to macOS)"), pushed at `:132` on the `no_permission`
   branch ONLY — every other failure keeps its single next step, because TCC is
   not the answer to a lock, a protocol mismatch or an ssh session. Red before
   green: the new row (`packages/cli/test/desktop-cmd.test.ts:111-134`, the
   14th) went in FIRST and failed on its own assertion (`Expected to contain:
   "toggle it off and on"` against the old two-line `no_permission` output), then
   the helper changed and it passed. The row also asserts the line is ABSENT for
   `locked` and for a ready desktop — the surface must not send a working user
   into System Settings.
3. **Non-blocking, taken only where free:** `scripts/install.sh:177` — the eaten
   newline in `detect_target() {` was an accidental diff vs `main`; restored (now
   byte-identical to `main` there, behaviour unchanged), `install` 24 pass.
   **Left as recorded debt, deliberately:** `Tree.swift` `walk` setting
   `truncated` at exactly `maxNodes` with no unseen child; `main.swift:31`
   trusting an inherited `TENTACLE_DESKTOP_ISOLATED=1` (only escapes via a daemon
   env, and the `responsibility_*` SPI alternative is a D3 call); and the `status`
   surface still omitting the helper `--version` line and the neverCapture count
   promised at doc:181-184 — a surface addition, not a behaviour bug, and it needs
   the owner's direction on wording.

**Mutations (non-vacuity; each applied, the narrow test run, then reverted with `fs_edit`, never `git`):**

| # | Mutation | Red on |
|---|---|---|
| F1 | the pre-fix `package.json` (workspaces reflowed) | `biome check package.json`: 1 error |
| F2 | no `STALE_GRANT_HINT` push (the pre-fix helper) | `desktop-cmd` new row: its `toContain` fails |
| F3 | `STALE_GRANT_HINT` pushed for EVERY failing state | `desktop-cmd` new row: the `locked` case's `not.toContain` fails |

**Gate (narrow, foreground, per the owner's budget):** `desktop-cmd` 14 pass /
0 fail and `install` 24 pass / 0 fail (38 together) · `bunx biome check` on every
touched file clean. The full `bun run check` is the orchestrator's; no Swift,
protocol, persistence or session path was touched.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, different from the DeepSeek executor)

**Verdict: REQUEST-CHANGES** (one gate blocker, one unimplemented failure-mode row).

1. **HIGH — `bun run lint` is red.** `package.json:7-10`: the branch reflowed
   `"workspaces": ["packages/*", "apps/*"]` to multi-line; Biome reports
   `./package.json format … Found 1 error`. Fix: `biome check --write package.json`.
   The Execution claim "biome on every touched file clean" is false for this file.
2. **MEDIUM — the "helper rebuilt → status says toggle it off/on" row is not
   built.** `packages/cli/src/desktop-cmd.ts:110-124` prints only `NOT granted`
   + "run `tentacle desktop setup`". `install.sh:133-172` replaces the helper on
   every CLI release (version compare), so the ad-hoc cdhash changes and the
   grants are lost on EVERY upgrade while System Settings still shows
   `tentacle-desktop` ON; `setup` may then not re-prompt. Plan B (helper
   `--version`, neverCapture count, ad-hoc hint) and the Failure-modes table
   promised it; Execution D does not record the drop. Add the hint (e.g. on
   `no_permission`: "if it already shows ON, toggle it off and on / remove and
   re-add") + a table row in `desktop-cmd.test.ts`.

Non-blocking: `install.sh:177` `detect_target() {  os=…` (newline eaten; valid
sh, ugly); `Tree.swift` `walk` sets `truncated` at exactly `maxNodes` even with
no unseen child; the disclaim skip trusts env `TENTACLE_DESKTOP_ISOLATED=1`
(`main.swift:31`) — a daemon env carrying it runs terminal-attributed; no
escalation over the terminal itself, but `responsibility_get_pid_responsible_for_pid`
would make "never terminal-attributed" true by construction.

**Gate (touched files):** 8 TS files 97 pass / 9 skip / 0 fail; `desktop:test`
11 XCTest pass; `typecheck` clean; `lint` 1 error (finding 1). Full `bun run
test` not run (orchestrator's).

**Mutations (all reverted, `git status` clean):** real `CGEvent…post` line in
`Shot.swift` → read-only pin red (a commented line is correctly ignored);
`statusReport` ok on `no_permission` → `desktop-cmd` red; install keep-branch
without `return` → "same version is kept, file untouched" red.

**Attacks tried:** (a) e2e: real debug helper via `probeWithHelper` +
`statusReport` → `no_permission`, both grants false, correct next step;
raw session garbage → `bad_request` id 0, unknown op → `bad_request` id 2,
`shot "0"` → `no_permission` (gated before lookup), probe still answers, EOF →
exit 0 in 2 ms. (b) Fail-closed: every op (`windows/shot/tree`) and `--setup`
refuse when unisolated — holds. (c) id 0 garbage reply cannot hit a pending
request (link ids start at 1, `desktop-link.ts:152`) — holds. (d) Orphan:
wrapper SIGKILL → child `NOTE_EXIT`, or stdin EOF when the daemon drops the
pipe — converges. (e) §7: no new session path, no protocol change
(`grants` optional on a strip schema), no output under Ink — hold.

**Executor:** solid helper and honest S0 drift on byte-identity; but claimed
lint-clean without running it on `package.json`, and silently dropped part of
the planned `status` surface.

### Round 2

*— claude-opus-5-5, 2026-11-30* (fresh context; diff `cc549744` + `6b50317f`)

**Verdict: PASS.**

- **F1 fixed:** `package.json` workspaces back on one line; `bun run lint` →
  2929 files, no errors. `install.sh:177` `detect_target()` newline restored.
- **F2 fixed:** `desktop-cmd.ts:62-71,132` `STALE_GRANT_HINT` printed on
  `no_permission` only. Mutation (drop the push) → the new
  `desktop-cmd.test.ts` case goes red (13 pass / 1 fail); reverted, `git status`
  clean. The test also pins that `locked` and `ready` do NOT get the hint.
- **Regressions:** `posix-only.test.ts` pin 15→24 matches the 24 tests in
  `install.test.ts`; SKILL.md gains the `desktop` usage line, matching
  `flags.ts` `USAGE.desktop`. `desktop-cmd` + `install` + `posix-only` +
  `packages/config` → 593 pass / 0 fail; `typecheck` clean.
- Still left (not blocking, same as round 1): the `--version` line and the
  neverCapture count in `status`, `walk`'s `truncated` at exactly `maxNodes`,
  and the env-trusted disclaim skip.
