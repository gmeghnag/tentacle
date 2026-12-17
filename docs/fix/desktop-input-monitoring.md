# fix/desktop-input-monitoring — «ready» without Input Monitoring, then every action «nothing armed»

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-17)
> **Branch:** `fix/desktop-input-monitoring`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes (Swift helper + `@tentacle/tools` + `@tentacle/cli`), standard Review; live check on the owner's Mac
> **Changelog:** `changelog.d/desktop-input-monitoring.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-17*

Owner, live on their Mac (2026-12-17): Screen Recording + Accessibility granted,
**Input Monitoring NOT granted**. `tentacle desktop status` said «desktop control:
ready», the acting tools were offered, and every action failed with «the helper had
nothing armed for that action — nothing was done». The model then invented a
permission popup that did not exist.

Real-helper evidence (owner's Mac): `probe` → `controls.inputTap: true`; `arm` →
refused `not_armed` «kill switch unavailable (event tap)»; the next `probe` →
`inputTap: false`.

Cause, in three parts:

1. The helper records the event tap as present when `CGEvent.tapCreate` returns a
   port (`Control.swift:476-479`, `633-658`). Without Input Monitoring macOS
   creates the tap but never enables it. The probe reports that start-up snapshot
   (`main.swift:130`, `main.swift:166`: `control.facts`). So the offer says
   `actions: true`, and `status` says ready.
2. `arm` reads the live state (`refreshFacts`, `Control.swift:465-472`, used at
   `Control.swift:747/751/768`) and refuses `not_armed` with the reason
   (`Control.swift:36-47`). The TS side throws that reason away
   (`packages/tools/src/desktop-wire.ts:603-604`), so the model gets no cause.
3. Nobody checks or asks for Input Monitoring. `--setup` asks for two grants and
   opens two panes (`Setup.swift:14-17, 29-43`). The probe reports two grants
   (`Probe.swift:43-46`, `packages/tools/src/desktop-wire.ts:181-184`).
   `status`/`setup` know only those two (`packages/cli/src/desktop-cmd.ts:196-205`,
   `desktop-setup-view.ts:11-14, 22-25`).

Constraint: this branch starts after `fix/desktop-setup-concise` merged
(`2024dadba`). Its append-only setup output (`desktop-setup-view.ts`, `setupMac`
`desktop-cmd.ts:377-414`) is extended, not replaced.

**Repro** (2026-12-17, fake helper that copies the Swift logic:
`.tentacle/tmp/desktop-not-armed/{repro.ts,fake-helper.ts}`). The fake probes
`inputTap` from a «tap created» snapshot (`true`), and its `arm` re-reads
`tapIsEnabled` (`false`):

```ts
// repro.ts
import { createDesktopLink } from "../../../packages/cli/src/desktop-link.ts";
import { desktopFailureReason, helperFailureOf } from "@tentacle/tools";
const FAKE = `${import.meta.dir}/fake-helper.ts`;
const link = createDesktopLink({ configDir: `${import.meta.dir}/cfg`, execPath: "/nonexistent/tentacle", candidates: () => [FAKE], cmdFor: () => [process.execPath, FAKE] });
const offer = await link.ready();
console.log("offer:", JSON.stringify(offer));
try {
  await link.call("arm", { token: "t1", kind: "once", expiresInMs: 60000, session: "s" });
} catch (e) {
  const f = helperFailureOf(e);
  console.log("helper said:", JSON.stringify(f));
  console.log("model sees:  not done:", desktopFailureReason(f.code, f.message));
}
link.dispose();
```

```
offer: {"offered":true,"actions":true,"os":"darwin"}
helper said: {"code":"not_armed","message":"kill switch unavailable (event tap)"}
model sees:  not done: the helper had nothing armed for that action — nothing was done
```

After the fix the expected output is: the offer has `actions:false` with an
`actionsReason` that names Input Monitoring (so the acting tools are never offered).
If a tap is lost later anyway, the model sees the helper's reason.

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**The offer and `status` turn honest as soon as the probe reports the LIVE tap
state.** With `inputTap: false` the TS side already offers read-only:
`controlsReady` needs `inputTap === true` (`desktop-wire.ts:720-722`), and
`offerVerdict` then returns `actions: false` plus `actionsReason`
(`desktop-wire.ts:702-714`). This was proved in Swift: the live read
(`refreshFacts` → `tapIsLive(tapPort)`, `Control.swift:465-472`, default
`CGEvent.tapIsEnabled`, `Control.swift:425-428`) is the same read `arm` refuses on,
and on the owner's Mac it returned `false` (the arm refusal above). So reporting
that read in the probe closes the «ready but nothing works» gap without a new
decision path.

### Preconditions

- `control.start()` runs on the main thread before the reader thread answers
  any `probe` (`main.swift:74-80`). `tapPort` is written once in `start()`
  (`Control.swift:656`) and never written again, so the reader thread can read
  it without a lock. `refreshFacts` writes only through `note`, under
  `factsLock` (`Control.swift:454-458`).
- Each CLI `status`/`setup` probe is a fresh helper child (`desktop-cmd.ts:416-420`
  «the CLI's own child»), so each one re-creates the tap. A grant given during
  `setup` shows up on the next poll. The daemon's long-lived helper needs a
  restart, which the ready line already says (`SETUP_READY_LINE`,
  `desktop-setup-view.ts:17`).
- `grants` is additive and optional on a strip schema, with no helper-protocol
  bump (`desktop-wire.ts:209-216` and the precedent comment there). An optional
  `inputMonitoring` follows the same rule. This is the local helper protocol, not
  the `@tentacle/protocol` wire, so no `protocol.d/` note is needed.
- `desktopFailureReason` already passes a helper detail through for `stopped`
  (`desktop-wire.ts:598-601`) and `no_permission` (`587-592`), so `not_armed`
  can do the same. The helper is a local laptop binary, not a pod. §7's
  untrusted-pod rule does not apply, and no trust rule is weakened.

### Design

**Swift helper (`native/desktop-mac`)**

1. **The tap counts only when the OS enabled it.** In `start()`, replace
   `note(ControlFacts(hotkey: hotkey, inputTap: tap))` with
   `inputTap: tap && tapIsLive(tapPort)`.
2. **The probe reports the live read.** Add
   `func probeControls(_ control: DesktopControl) -> ControlFacts { control.refreshFacts() }`
   in `Control.swift`. Use it at both probe sites: `main.swift:130` and `:166`
   (`liveProbe(unisolated:controls: probeControls(control))`).
3. **Input Monitoring is a reported grant.** Add `inputMonitoring: Bool` to
   `ProbeOutcome`. It is read with `IOHIDCheckAccess(kIOHIDRequestTypeListenEvent)
   == kIOHIDAccessTypeGranted` (IOKit, macOS 10.15+). Encode it as
   `grants.inputMonitoring`. It does **not** change `probeState`: the read-only
   tools work without it, so `state` stays `ok` (decision 3). Only the acting
   tools need it, through `controls.inputTap`.
4. **`arm`'s refusal names the grant.** `DesktopControl.init` gains an injectable
   `inputMonitoring: () -> Bool` (default `IOHIDCheckAccess` as above). The
   refusal text is built in one place, `controlsMissingReason(_:inputMonitoring:)`.
   When the tap is missing and Input Monitoring is not granted, it appends
   `": grant Input Monitoring to tentacle-desktop (tentacle desktop setup)"`. The
   other reasons stay word for word.
5. **`--setup` asks for it.** `requestGrants()` also calls
   `IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)`, which registers
   `tentacle-desktop` in the pane and prompts once. Add
   `INPUT_MONITORING_PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"`
   to the panes opened. The narration and the exit code cover all three grants.
   The CLI captures that narration anyway (`runHelperQuiet`).

**`@tentacle/tools` (`desktop-wire.ts`)**

6. `DesktopGrants` gains `inputMonitoring: z.boolean().optional()`. An older
   helper omits it, which means «not reported», never «denied».
7. `controlsMissingReason(probe)` appends `: Input Monitoring not granted` when
   the event tap is missing and `probe.grants?.inputMonitoring === false`. This is
   the `actionsReason` that `status` prints.
8. `not_armed` keeps the detail. With a detail:
   `the helper had nothing armed for that action (<detail>) — nothing was done`.
   Without one: today's sentence, unchanged.

**`@tentacle/cli`**

9. `statusReport` (darwin): a third grant line,
   `grantLine("Input Monitoring", …)`, printed only when reported. When the
   desktop is offered but `actions` is false, the last line is no longer
   «desktop control: ready». It becomes
   `desktop control: read-only — <actionsReason>`, plus the setup hint when
   Input Monitoring is the cause. «ready» is printed only when `actions` is true.
10. `desktopRow` (`setup-status-view.ts:93-97`): offered with `actions: false` →
    a not-ready row. With `grants.inputMonitoring === false` on darwin it is
    `missing: Input Monitoring` with next step `tentacle desktop setup`. Otherwise
    it is `missing: <actionsReason>` with no setup step. `rowExit` becomes 1, so
    `status` exits non-zero and `setup` no longer says «already set up».
11. `SetupGrants` gains `inputMonitoring?: boolean`. `missingNames` lists
    «Input Monitoring» when it is `false`. `setupStep` compares it and appends
    `  Input Monitoring: granted` on that edge. `setupMac`'s «all granted but
    unusable → print the report» guard (`desktop-cmd.ts:403`) counts it as well,
    with `undefined` counting as granted.

#### Orchestrator decisions

- **OD1 — Input Monitoring is a grant, not a probe state.** Recommended and taken:
  `state` stays `ok`, and only the acting tools are gated (O4 already does this
  through `inputTap`). Rejected: `no_permission`. It would take away the
  read-only tools, which work without the grant.
- **OD2 — The hint lives in the helper, the TS passes it through.** Recommended
  and taken: the helper knows the TCC state when it refuses. The TS does not
  match on «event tap» text.
- **OD3 — `status`'s read-only state is not «ready».** Taken, as the owner asked
  («ready» only when the tap is live). The read-only tools are still offered to
  the daemon; only the CLI wording and the exit code change.
- **OD4 — No pane only for missing grants.** `--setup` opens all three panes,
  the same as today's «open both». Choosing panes is a UX change left out of this
  fix.

### Files

1. `native/desktop-mac/Sources/TentacleDesktop/Control.swift`: `start()`, the
   `inputMonitoring` seam, `controlsMissingReason`, `probeControls`.
2. `native/desktop-mac/Sources/TentacleDesktop/Probe.swift`: `inputMonitoring`
   in `ProbeOutcome` and `liveProbe`.
3. `native/desktop-mac/Sources/TentacleDesktop/main.swift`: the two probe sites.
4. `native/desktop-mac/Sources/TentacleDesktop/Setup.swift`: request, pane,
   narration, exit code.
5. `native/desktop-mac/Tests/TentacleDesktopTests/{ControlTests,ProtocolTests}.swift`.
6. `packages/tools/src/desktop-wire.ts` + `packages/tools/test/desktop-wire.test.ts`.
7. `packages/cli/src/{desktop-cmd.ts,setup-status-view.ts,desktop-setup-view.ts}`
   + `packages/cli/test/{desktop-cmd,desktop-setup-view}.test.ts`.
8. `changelog.d/desktop-input-monitoring.fixed.md`.

### Failure modes

- **Tap created, never enabled (this bug):** probe `inputTap:false`, so the
  offer is read-only and `status`/`setup` name Input Monitoring. Converges once
  the grant is given and the daemon restarts.
- **Grant given while the daemon runs:** the daemon's helper still has its dead
  tap. Its probe now says `false` (live), so it stays read-only, which is honest.
  `setup`'s ready line already says to restart the daemon.
- **Tap lost mid-session (timeout, revoked):** unchanged. `tapFired` clears the
  tokens and refreshes (`Control.swift:663-683`). The next probe now reports it
  too, and an `arm` refusal reaches the model with its reason.
- **Input Monitoring granted but tap still dead** (another cause): the reason has
  no grant hint, and the row is `missing: kill switch unavailable (event tap)`
  with no setup step. «ready» is not claimed.
- **Older helper (no `grants.inputMonitoring`):** treated as «not reported». No
  line is printed and setup does not wait on it. Its `inputTap` snapshot bug
  stays until the helper is reinstalled (the installer ships the matching one).
- **Probe vs `tapFired` race:** both call `refreshFacts` → `note` under the
  lock. Each one writes a fresh live read, so the last write is correct.
- **Windows:** no `grants` and no TCC. Nothing changes (all branches check
  darwin and `grants?.inputMonitoring === false`).
- **`not_armed` with an empty detail:** today's sentence, word for word.

### Tests (each red on today's code first, then green)

- **Swift `ControlTests`:** `DesktopControl(tapIsLive: { _ in false })`,
  `note(hotkey:true, inputTap:true)` (the start-up snapshot), then
  `probeControls(control).inputTap == false`. Red step: add `probeControls`
  returning `control.facts` (today's `main.swift` behaviour) and show it fails.
  Then switch it to `refreshFacts()`. Mutation: revert to `facts` → red.
- **Swift `ControlTests`:** with `inputMonitoring: { false }` and the tap dead,
  `armOutcome` is refused with the hint. With `{ true }`, the existing exact
  text stays (`ControlTests.swift:50-51, 232-235` must still pass).
- **Swift `ProtocolTests`:** `ProbeOutcome.json["grants"]` contains
  `inputMonitoring`.
- **`desktop-wire.test.ts`:**
  `desktopFailureReason("not_armed", "kill switch unavailable (event tap): grant Input Monitoring…")`
  contains the detail (red today, `:603-604`). With no detail the line is
  unchanged (`:405`). `controlsMissingReason` names Input Monitoring when
  `grants.inputMonitoring:false` and does not when it is absent. The schema
  parses a probe without `inputMonitoring`.
- **`desktop-cmd.test.ts` (status):** a darwin probe with `state:"ok"`, SR+AX
  granted, `inputMonitoring:false`, `controls:{hotkey:true,inputTap:false}`.
  Expect the lines to have `Input Monitoring: NOT granted`, a
  `desktop control: read-only —` line naming Input Monitoring, NO
  `desktop control: ready`, and exit 1 (red today: «ready», exit 0).
- **`desktop-cmd.test.ts` (setup):** a fake probe sequence: IM false/tap dead,
  then IM true/tap live. Expect «waiting for 1 grant», `  Input Monitoring: missing`,
  then `  Input Monitoring: granted` + the ready line, and exit 0 (red today:
  «desktop: already set up»).
- **`desktop-setup-view.test.ts`:** `setupFrame`/`setupStep`/`setupTimeoutLines`
  with `inputMonitoring:false`, and with it absent (no line).
- **Not unit-testable:** `start()`'s `tap && tapIsLive` and the real
  `IOHID*` calls (they need real TCC). They are covered by the opt-in real-helper
  contract (`TENTACLE_DESKTOP_HELPER`) and the live check below.

No journey test: a single principal (the local CLI/daemon + its own helper).

**Live use (owner's Mac, needed before `done`):** with Input Monitoring OFF,
`tentacle desktop status` shows `Input Monitoring: NOT granted` and read-only,
not «ready». `tentacle desktop setup` prompts and waits; after the toggle it
prints ready. Restart the daemon, and one desktop action succeeds.

## Execution

*— claude-sonnet-5-5, 2026-12-17*

**Load-bearing check re-run: holds.** `refreshFacts`/`tapIsLive` (`Control.swift`), `controlsReady` and `offerVerdict` (`desktop-wire.ts`) are as the plan cites; nothing contradicted the code.

**As built (dependency order):**

1. `desktop-wire.ts`: `DesktopGrants.inputMonitoring` (optional); `not_armed` keeps the detail; `controlsMissingReason` appends `: Input Monitoring not granted` only when the tap is missing and `grants.inputMonitoring === false`. Tests (`desktop-wire.test.ts`, new describe) were RED on the 4 assertions before the edit (4 fail), green after.
2. CLI: `setup-status-view.ts` `desktopRow` (offered + `actions:false` → `missing: Input Monitoring` + `tentacle desktop setup`, or `missing: <actionsReason>` with no step); `desktop-cmd.ts` `statusReport` (third grant line only when reported; `desktop control: read-only — <reason>` instead of «ready», plus the setup hint when IM is the cause; `ok:false`) and the `setupMac` guard; `desktop-setup-view.ts` (`SetupGrants.inputMonitoring?`, `missingNames`, `setupStep` edge incl. the ready branch).
3. Swift: `Control.swift` (`start()` counts the tap only if `tapIsLive`; `probeControls`; `inputMonitoringGranted()` via `IOHIDCheckAccess`; `DesktopControl.init(inputMonitoring:)`; `controlsMissingReason(_:inputMonitoring:)` + `INPUT_MONITORING_HINT`; `ActionLatch.arm(... inputMonitoring:)`; `armOutcome` passes it), `Probe.swift` (`ProbeOutcome.inputMonitoring`, `grants.inputMonitoring`, never touches `state`), `main.swift` (both probe sites use `probeControls`), `Setup.swift` (`IOHIDRequestAccess`, third pane, narration, exit code).
4. `changelog.d/desktop-input-monitoring.fixed.md`.

**Drift / notes:**
- Existing tests that asserted the OLD behaviour were updated on purpose (OD3): `desktop-cmd.test.ts` «actions line…» (now exit 1, read-only), the «reports no grants» test (now carries `controls`, else it is read-only), `setup-status-view.test.ts` (`ready (actions off…)` → `missing: …`), Swift `testProbeResultCarriesProtocolOsStateAndGrants` (third key), and Swift `testArmReadsTheControlsLive…` (pins `inputMonitoring: { true }`, since the default reads the test host's real TCC).
- `inputMonitoring` default on `ProbeOutcome` is `false` (only tests build one without it; `liveProbe` always passes the real read).
- `inputMonitoring` is read only when the tap is dead (`facts.inputTap || control.inputMonitoring()`), so a healthy arm makes no IOKit call.
- CLI tests were written after the fix; red-ness is shown by mutation below, not by a pre-fix run (the wire tests were run red first).
- No `@tentacle/protocol` change: `protocol.json` untouched, no `protocol.d/` note.

**Mutations (each red, then reverted):**
- `statusReport` always «ready» → 3 `desktop-cmd` tests red.
- `setupMac` guard without `inputMonitoring !== false` → «Input Monitoring missing: setup waits…» red.
- Swift `probeControls` → `control.facts` → `testProbeReportsTheLiveTapNotTheStartupSnapshot` red (2 assertions).
- Swift hint dropped (`hint = ""`) → `testArmRefusalNamesInputMonitoring…` and `testControlsMissingReasonHintOnlyForTheTap` red.
- Not mutation-checked: `start()`'s `tap && tapIsLive` and the real `IOHID*` calls (need real TCC; plan says so).

**Evidence:** `swift test` (native/desktop-mac) 207 tests, 0 failures (2 skipped, pre-existing); `bun test packages/tools/test packages/cli/test` 5464 pass / 0 fail; `biome check packages/tools packages/cli changelog.d` clean. Whole-repo typecheck/lint/test not run (the script's gate does).

**Live use: NOT done** — needs the owner's Mac with Input Monitoring OFF (status → `Input Monitoring: NOT granted` + read-only; `setup` prompts and waits; after the toggle + daemon restart one desktop action succeeds). Task stays in `execution` until then.

## Review

*— claude-opus-5-5, 2026-12-17* (fresh context; same model family as the planner, different from the executor)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM findings. Not `done` until the owner's live check (Execution says it is pending).

**Gate (re-run):** the 4 touched TS test files: 89 pass, 0 fail. `swift test --filter 'ControlTests|ProtocolTests'`: 38 tests, 0 failures. `bun run lint`: clean. `bun run typecheck`: green. The full `bun run test` was not re-run here.

**Mutations (each red, reverted, tree byte-clean per `git status`):** `statusReport` always «ready» → 3 fail. `setupMac` guard without `inputMonitoring !== false` → 1 fail. `missingNames` without IM → 3 fail. `not_armed` drops the detail → 1 fail. TS `controlsMissingReason` ignores IM → 3 fail. `desktopRow` IM branch off → 1 fail. Swift `probeControls` → `control.facts` → `testProbeReportsTheLiveTap…` red (2 assertions).

**Premises:** TRUE. `controlsReady` needs `inputTap === true` (`desktop-wire.ts:728-730`). `refreshFacts` reads `tapIsLive(tapPort)` and writes through `note` (`Control.swift:493-500`). The tap is `.listenOnly` (`Control.swift:669`), which is the tap kind that Input Monitoring gates, not Accessibility. The CLI probe is its own child (`desktop-cmd.ts:435`), so `setup` converges after the toggle. The Windows helper reports `controls` (`native/desktop-win/src/protocol.rs:368`).

**Attacks tried:**
1. Probe vs `tapFired` race. `refreshFacts` already ran off the main thread in `armOutcome`. The probe adds a reader-thread caller of the same locked path. Nothing found.
2. An older helper without `grants.inputMonitoring`: no line is printed, `setup` does not wait, and the reason has no hint. Covered by tests.
3. IM granted but the tap still dead: `setup` prints the report and exits 1 with no loop. Tested.
4. Privacy: grepped the doc and changelog for IPs, user/host names and key paths. None found.

**Nits (low):**
- (a) The Failure-modes line «Windows: … Nothing changes» is not quite right. OD3 applies on every platform: a Windows helper with the hotkey taken now makes `status` exit 1 with `read-only`, and its `desktopRow` is `missing` (`desktop-cmd.ts:439-447`, `setup-status-view.ts:527-533`). This is the intended OD3 behaviour, but the doc sentence is wrong.
- (b) The header still says `Status: implementation`.

**Executor behaviour:** it followed the plan in order and stated its drift (the updated old tests, mutation used in place of a pre-fix red for the CLI). It reported live use as NOT done instead of claiming it.
