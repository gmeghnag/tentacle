# fix/mobile-hub-spinner-stall — The hub's running-turn arc stays still

> **Status:** implementation (APPROVED, with the repro as the first gate — see Design)
> **Branch:** `fix/mobile-hub-spinner-stall`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet executes (app-only, one component + one flow), standard in-context Review, simulator QA
> **Changelog:** none (not reproduced, no user-visible change — Fix round 4); **the bug stays open**

## Context

*— claude-sonnet-5-5, 2026-12-07*

Owner report 2026-12-07 (iPhone, build 10, a session on a host daemon): during
a running turn the floating hub's arc (the thin ring around the hub button
that spins while a turn runs) sometimes does not move for the whole turn;
reopening the session makes it spin. Reduce Motion is not the cause (it spins
after reopening). The header spinner state during the stall is unknown.

Characterisation (AGENTS §1): trigger = a turn runs while the session screen is
open (not every time); magnitude = total (no rotation at all, not slow);
collateral = none reported, and a remount of the session screen cures it. A
cure by remount points at per-mount state (the `Animated.Value` / the native
node's connection to its view), not at the turn or the protocol.

What the code does today (read to generate the hypothesis, not as proof):
- `apps/mobile/src/ui/FloatingActivity.tsx:466-483` — `spin` is one
  `Animated.Value` owned by the hub; an effect keyed on `turnRunning` /
  `reduceMotion` starts a native-driven `Animated.loop` on it
  (`useNativeDriver: true`, linear, `FLOATING_ARC_TURN_MS`).
- `FloatingActivity.tsx:507-509` — the component returns `null` while
  `at === null || !rendered || bounds === null`; the hub's `Animated.View`
  (and with it the arc) is therefore NOT mounted then, but the hooks above
  still run (they sit before the early return).
- `FloatingActivity.tsx:635-652` — the arc view exists only `turnRunning ? …`,
  and reads `spin.interpolate(…)`. So the loop's start (effect, on the
  `turnRunning` flip) and the arc view's mount (render, after the early
  return) are two separate events that are only ordered "usually".
- `rendered` is set true by an effect (`:222-229`) and `shown` comes from the
  hub state through `HubPane.tsx:46-48` (`turnRunning` there is
  `slice.view.composer.running`).

**Hypothesis (one, falsifiable):** the loop starts while the arc view is not
mounted (hub hidden / fading in / `bounds` not yet known when the turn starts),
and a native-driven loop started on a value with no attached view does not
drive the view that attaches later; it stays still until the component
remounts. Unverified: RN may well connect a late view to a running native
node, in which case the cause is elsewhere (see Design, branch B).

**Repro:** NOT yet run. The iOS simulators were all in use by another QA run
at planning time (`pgrep` showed `apps/mobile/e2e/run.ts`, maestro and
xcodebuild on one simulator; the two-strike/ordering rule forbids sharing).
The executor produces it first — Design step 1 — and pastes the script and
output here.

## Implementation

*— claude-sonnet-5-5, 2026-12-07*

**APPROVED** (owner delegated the details; no §7 trust rule is touched — this
is app rendering only: no protocol, persistence, pod or broker change).

### Load-bearing assumption

"On a still arc the native loop is running but drives a node that no mounted
view uses (or the view never re-attached to it)." Cited ground:
`FloatingActivity.tsx:467-483` (loop started from the hub's effect, outside the
arc) vs `:507` (early `null`) vs `:635` (arc mounted only later). It is a story
until Design step 1 shows it: two frames of the arc region identical during a
running turn that began while the hub was hidden, and different after the fix.

### Preconditions

- No RN test renderer in `apps/mobile` (`ls test`: source-wiring tests such as
  `hub-opacity-wiring.test.ts:107-164`, which already match `testID="hub-arc"`
  in the component's text), so a unit test can pin STRUCTURE, never rotation.
  Rotation is provable only on the simulator → the e2e flow.
- Maestro cannot read a transform or sub-second timing (flow 28's header says
  the same). The property is therefore measured by comparing two screenshots
  (`takeScreenshot`, used by `flows/_shot.yaml`) of the arc's region.
- The mock model's `SLOW …` prompt streams ~900 ms chunks and then ends
  (`e2e/mock-model.ts:12,104`), long enough for two screenshots 0.5 s apart.

### Design

1. **Repro first (EXECUTOR GATE).** Wait until no `apps/mobile/e2e/run.ts`,
   maestro or xcodebuild process runs (`pgrep`), use the 402 pt simulator
   `0FA4B51F`. Flow: floating hub on (flow 28's setup), open a session, send a
   `SLOW` prompt so the turn starts, with the hub hidden when it starts (the
   hub's `shown` is false — find the exact way to hide it from the hub state
   the flow can reach, e.g. the composer keyboard / sheet that sets it; name
   it in the Repro), let it appear, then `takeScreenshot` twice ~0.5 s apart
   and compare the arc crop (a small `bun` PNG diff helper under `e2e/`, the
   same pattern the perf-budget/shot helpers use; result = count of differing
   pixels). Expected on main: identical (0 diff). Also run a control where the
   hub is visible when the turn starts: expected rotating (diff > 0). Paste
   both outputs under Context → Repro.
2. **Branch A — the repro confirms the hypothesis** (still arc only when the
   turn began with the hub unmounted): fix by making the loop belong to the
   mounted arc. Extract `HubArc` (same file, no new logic module: there is no
   decision, only presentation) which owns `spin` and starts the loop from its
   OWN `useEffect([reduceMotion])` on mount and stops it on unmount; the hub
   renders `<HubArc />` where `{turnRunning ? <Animated.View testID="hub-arc">…`
   is now. The parent effect and its `spin` ref are deleted. Mount ⇒ loop
   starts on that very view's value; unmount ⇒ stops; remount mid-turn ⇒
   restarts. Reduce Motion keeps today's behaviour (still arc: `setValue(0)`,
   no loop).
3. **Branch B — the repro does NOT reproduce, or the arc still stalls with
   the hub mounted at turn start** (loop dies by itself: app backgrounded and
   returned, a `setValue(0)`/`stopAnimation` racing a quick end→start of two
   turns, native driver restarted by a screen transition). Then STOP and report
   (AGENTS §0): do not stack a second guess. Add the one next cheapest test
   (AppState background→active, then two consecutive turns) to the same flow;
   the fix then is to restart the loop on `AppState` "active" and on every
   false→true of `turnRunning` from inside `HubArc` (same structure as A).
   The plan's structure change is still correct and harmless in this branch.
4. Changelog fragment `changelog.d/mobile-hub-spinner-stall.fixed.md`:
   `- **The hub's spinner no longer stalls.** The ring around the floating hub
   button now always turns while a turn runs, even when the turn started while
   the button was hidden; before, it could stay still until the session was
   reopened.`

### Files

- `apps/mobile/src/ui/FloatingActivity.tsx` — `HubArc` extracted, parent
  `spin` effect removed (`:466-483`, `:635-…`).
- `apps/mobile/e2e/flows/NN-hub-arc-spins.yaml` (new; next free number) — the
  hidden-at-turn-start + control scenarios; `apps/mobile/e2e/` PNG-diff helper
  and its registration in `run.ts`/the flow list (follow how an existing
  flow-with-helper is registered).
- `apps/mobile/test/hub-arc-wiring.test.ts` (new) — structure pin (below).
- `changelog.d/mobile-hub-spinner-stall.fixed.md`.

### Failure modes

- Turn ends while hub hidden / fan open: `HubArc` unmounts with the arc, loop
  stopped, no stray native loop (today the effect's cleanup does this too).
- Two turns back to back: `turnRunning` stays true or flips quickly → the arc
  mounts/unmounts with it, each mount starts a fresh loop from 0.
- Reduce Motion toggled mid-turn: `HubArc`'s effect depends on it → still arc,
  setValue(0), no loop; back off → loop restarts.
- Hub unmounts (`rendered` false) mid-turn and re-mounts: the arc remounts and
  restarts — this IS the case the fix targets.
- A screenshot diff flake (anti-aliasing, a streaming text change in the
  region): compare only the arc's ring crop (the button sits over the
  composer/transcript, so keep the thresholds on pixel count, and assert
  `> 0` for the control, `== 0` for the stall).

### Tests

- **E2E (red on main, green with the fix):** the new flow's assertion "arc crop
  differs between two frames 0.5 s apart during a `SLOW` turn that started with
  the hub hidden", plus the visible-at-start control (green on both). Show the
  red output from main before the edit; after the fix, the same run green.
- **Wiring test `hub-arc-wiring.test.ts` (red on main):** `FloatingActivity.tsx`
  has no `Animated.loop` outside the `HubArc` component, and `HubArc` contains
  both the `spin` value and the loop start. Non-vacuity by mutation: move the
  loop back into the hub body → the test fails. It pins the structure only;
  rotation is the e2e's job (stated, not hidden).
- Gate: `bun test apps/mobile/test/hub-*`, `tsc -p apps/mobile`, lint on the
  changed files, and the changed flow plus 28-floating-activity (affected-only,
  per the task brief).

## Execution

*— claude-sonnet-5-5, 2026-12-07*

**STOPPED at Design step 1 (repro gate), no code edited.** The load-bearing
check needs a simulator, and none is free: at execution time `pgrep` showed a
TestFlight-QA agent plus `apps/mobile/e2e/run.ts` (a full flow list), maestro and
xcodebuild running against the 0B43D716 simulator (the 0FA4B51F one is held by
the same QA). The plan forbids sharing a simulator and allows one iOS build at
a time, so the repro was not run; the hypothesis is still unverified.
Next: re-launch this task once the QA run has released the simulators.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-07*

Done (Branch A structure, review items 1–2):
- `FloatingActivity.tsx`: `HubArc` extracted; it owns `spin` and starts the
  native loop from its own `useEffect([reduceMotion, spin])` on mount, stops on
  unmount; the hub's `spin` effect is deleted and renders
  `<HubArc arc palette reduceMotion />` while `turnRunning`.
- `test/hub-arc-wiring.test.ts` (new, 4 tests). RED on the old component
  (`git show HEAD:` copy swapped in): `0 pass / 4 fail`; green now. Mutations:
  `turnRunning` added to HubArc's deps → "starts on mount" fails; a `spin` +
  `Animated.loop` put back in the hub body → "no spin value or loop left in the
  hub body" fails (both reverted).
- `hub-opacity-wiring.test.ts`: three lookups now find `hub-arc` in the whole
  source (the arc is no longer inline in the hub's JSX); the sibling pin now
  asserts `<HubArc` in the shell.
- `changelog.d/mobile-hub-spinner-stall.fixed.md`.
- `bun test test/hub-arc-wiring.test.ts test/hub-opacity-wiring.test.ts
  test/hub-native-driver-wiring.test.ts` → 37 pass, 0 fail; `tsc -p apps/mobile`
  clean; biome clean on the three files.

NOT done: the repro gate and the e2e flow (Design step 1 + Tests "E2E"). The
simulator 0B43D716 is still held by the TestFlight-QA agent (its process and
sim.lock are alive) and 0FA4B51F by another e2e run; running
`scripts/e2e-gate.sh` there would do a clean install over the QA's app. So the
hypothesis stays unverified and no red/green rotation evidence exists; the
structure change is the plan's "correct and harmless" one (Branch B note).
Next: run the repro + a flow (`NN-hub-arc-spins`) once a simulator is free.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-07*

Review item 1 (MEDIUM, repro/e2e skipped): the repro now ran on a free simulator.

Built: flow `55-hub-arc-spins` (`apps/mobile/e2e/flows/55-hub-arc-spins.yaml`,
`55-laptop-think.js`, `55-laptop-cancel.js`), registered in `run.ts` (flow list,
`ARC_ID` session var, post-flow check) with a pure-ish checker
`apps/mobile/e2e/arc-check.ts`. Scenario: control = a held laptop turn
(`THINKHOLD`) starts with the hub visible; stall case = the Tools sheet is opened
from the fan (the hub is hidden under it and unmounts), the laptop starts the turn
under the sheet, the sheet is closed, the hub fades in. Each case takes two
screenshots 0.5 s apart; `arc-check.ts` crops the hub's box (bottom right,
clear of the header spinner and the turn clock, which also change) with `sips`
and counts differing pixels; a pair with 0 differing pixels fails the flow.
(A first crop of the whole right strip also caught the header spinner and the
clock: it was narrowed to the hub's box and re-measured on the same shots.)

Evidence:
- RED attempt on main's `FloatingActivity.tsx` (the file swapped in, then
  restored): `55-hub-arc-spins` ran to the end; measured on its screenshots:
  `arc arc-ctl: ok (1814 px differ)`, `arc arc-hid: ok (1810 px differ)`. So on
  main the arc DOES turn when the turn starts with the hub hidden: **the
  hypothesis is NOT reproduced** (this trigger only: sheet-hidden hub, laptop
  turn, iOS 26 simulator).
- With the fix: `GATE PASS — 1 passed, 0 failed` (`arc-ctl: ok (1818 px
  differ)`, `arc-hid: ok (1687 px differ)`).
- Checker non-vacuity (mutation): identical shots for both pairs →
  `arc-ctl: FAIL (0 px differ…)`, `arc-hid: FAIL (0 px differ…)`.
- `bun test e2e-flows e2e-shard hub-arc-wiring` → 147 pass, 0 fail; biome clean
  on `run.ts`, `arc-check.ts`.

Verdict per Design Branch B: **STOP**, no second guess stacked. Hub-hidden-at-start
is not the stall's cause; the `HubArc` extraction stays as the harmless structure
change, and the fixed behaviour is unproven. The flow stays as a regression
guard for the visible/hidden cases. Open: the owner decides whether to accept
the structure change as is, or to try the plan's next cheapest test (AppState
background → active, then two consecutive turns) added to flow 55. The
report was on a real device (build 10); a simulator run may not show it.

### Fix round 4

*— claude-sonnet-5-5, 2026-12-07*

The owner's one light repro (round 3, option B).

Flow 55 now has a third case (pairs `arc-bg1`, `arc-bg2`, `arc-bgrun`): Home →
8 s → `launchApp {stopApp: false}`; a laptop turn; cancel and start the next one
(`55-laptop-restart.js`); Home → 8 s → back while that second turn runs.
Background proof: `floating-activity` not visible plus the home-screen shot
(`bg-home-idle`); same instance: no lock screen on return (a cold start locks)
and the session screen is still open. The crop box is now documented in the flow
header as valid for the iPhone 17 Pro simulator only (1206x2622 px).

Command (both runs):
`bun run e2e:mobile --udid 0FA4B51F-A0E3-421B-BE66-CE29EF45213D --only 55-hub-arc-spins`

Drift: the first main run FAILED in the harness, not on the arc: `laptop-cancel`
returns before the turn ends and the prompt sent at once was dropped (no fourth
prompt on screen, no stop button). The restart step now waits for the daemon's
`turn-settled` (200 ms poll) between the two, so "immediately" means that.

RED attempt, main's `FloatingActivity.tsx` swapped in (then restored),
`GATE PASS — 1 passed, 0 failed`:

```
arc arc-ctl: ok (1782 px differ)
arc arc-hid: ok (1868 px differ)
arc arc-bg1: ok (1919 px differ)
arc arc-bg2: ok (1935 px differ)
arc arc-bgrun: ok (1917 px differ)
```

GREEN, the branch's `HubArc`, `GATE PASS — 1 passed, 0 failed`:

```
arc arc-ctl: ok (1885 px differ)
arc arc-hid: ok (1803 px differ)
arc arc-bg1: ok (1777 px differ)
arc arc-bg2: ok (1935 px differ)
arc arc-bgrun: ok (1686 px differ)
```

**Verdict: NOT reproduced.** There is no red: main's arc turns in all five cases.
No AppState / `turnRunning` restart was added (3b: no further guesses). The
changelog fragment is deleted, so nothing claims a fix; the `HubArc` extraction
(its comment reworded likewise) and flow 55 stay as structure + regression
guard. **The bug stays open**, pending an on-device repro (the report was an
iPhone on build 10 against a host daemon).

## Review

**REQUEST-CHANGES.** `git diff main...HEAD` is docs only (the plan + a STOPPED Execution note): no `FloatingActivity.tsx` change, no flow, no wiring test, no changelog fragment. The repro gate (Design step 1) never ran, so the hypothesis is unverified and there is no red/green e2e to judge. Nothing to mutate or gate; lint/typecheck/tests not applicable to a docs-only diff.

1. `apps/mobile/src/ui/FloatingActivity.tsx` (`:467-483`, `:635`): the planned `HubArc` extraction is not implemented.
2. No `hub-arc-wiring.test.ts` / e2e flow / `changelog.d/mobile-hub-spinner-stall.fixed.md`.

Privacy: no IP, user name, host or key path in the diff. Executor behaved honestly (stopped on a busy simulator, did not fake a repro). Next: re-run the executor once the simulator is free.

*— claude-opus-5-5, 2026-12-07*

### Round 2

**REQUEST-CHANGES.** Code findings 1–2 are addressed: `HubArc` extracted (`FloatingActivity.tsx`), `hub-arc-wiring.test.ts` and the changelog fragment added. Gate: `bun test apps/mobile/test/hub-*` 398 pass / 0 fail; `bun run typecheck` and `bun run lint` clean. Diff is faithful to the plan (loop owned by the mounted view; Reduce Motion still arc). Mutation: I did not re-run it (shell approval blocked the in-place edit); I rely on the executor's two reported mutations and found the pins' regexes specific.

1. MEDIUM — the plan's load-bearing gate was skipped again: no repro, no e2e flow (`NN-hub-arc-spins`), no red-on-main evidence. The hypothesis stays a story (AGENTS §0/§2), and the wiring test pins structure only, never rotation. The doc's "correct and harmless" claim is not proof the stall is fixed. Needs a simulator run (red on main, green here), or an owner decision to accept an unverified fix.

*— claude-opus-5-5, 2026-12-07*

### Round 3

**REQUEST-CHANGES (owner decision needed).** Gate: `bun test apps/mobile/test/hub-* apps/mobile/test/e2e*` 735 pass / 0 fail; typecheck and lint clean. Flow 55 and `arc-check.ts` are sound (crop + pixel count, non-vacuity shown by the executor). But the executor's own red run on main shows the arc turns when the turn starts with the hub hidden (1810 px differ), so the plan's load-bearing assumption is refuted and Branch B says STOP. The diff ships a fix whose bug is not reproduced, with no evidence it changes behaviour (a red test passing on both old and new code, AGENTS §4/§9). Also: `arc-check.ts`/flow rely on a hard-coded crop box (`ARC_BOX_*`) at 0.82-0.91 of the height, so on another device size the box may miss the hub and fail, or pass on header noise. Did not re-run the simulator myself. Options: owner accepts the harmless extraction + regression flow as-is (rename the changelog to not claim a fix), or authorises the AppState/back-to-back-turn repro.

*— claude-opus-5-5, 2026-12-07*

### Owner decision (round 3)

Owner 2026-12-07 ~13:40: **option B, light** — authorise ONE more repro, the
plan's Branch B next cheapest test (AppState background → active, then two
back-to-back turns) added to flow 55, run first on main's `FloatingActivity.tsx`.
If it reproduces → fix the real cause (restart the loop on AppState "active" and
on every false→true of `turnRunning`, from inside `HubArc`) with red→green. If it
does NOT reproduce on the simulator → no further guesses: ship the `HubArc`
extraction + flow 55 as a regression guard, reword the changelog so it does not
claim a fix, and the bug stays open (owner retries on the device).

*— claude-opus-5-5, 2026-12-07*

### Round 4

**Verdict: REQUEST-CHANGES**

One comment-only fix. Everything else holds.

1. MEDIUM — `apps/mobile/test/hub-arc-wiring.test.ts:2-5` still states the refuted hypothesis as fact («A native loop started by the hub while the arc was not mounted left a later-mounted arc still until the screen was reopened»). Fix round 4's main run shows the opposite, and the sentence implies this structure fixes the stall, against the owner decision. Reword it as `FloatingActivity.tsx`'s `HubArc` comment does: structure pin, hypothesis not reproduced, bug open.
2. LOW — `apps/mobile/e2e/flows/55-hub-arc-spins.yaml:155` («no idle wait between the two turns») and `55-laptop-restart.js:2` («at once»): the script waits for the daemon's `turn-settled`, and nothing asserts that the phone saw `turnRunning` go false. Dropping the instant case is reasonable (a prompt sent before settle was dropped, so no second turn ran) and Execution records it. The `arc-bg2` claim is only «next turn right after the daemon settled».
3. LOW — flow 55 has never been red on a really still arc on the simulator (the mutation used identical shots). By inspection of a round-4 `arc-bg2-1.png`, the crop holds only the hub and static background, so a still arc should give 0 px; not proven by a run.
4. NIT — the arc is now stopped when the hub unmounts and restarts from 0 on remount; before, the loop kept running in the hub. This is intended by the plan and not otherwise observable.

Checked and holding:
- Outcome: no changelog fragment in the diff; `FloatingActivity.tsx`'s comment and Fix round 4 say the bug stays open pending an on-device repro; `TODO.md:34` is still unchecked (keep it so at merge). The Design section's «no longer stalls» text is the superseded plan.
- `HubArc` vs the old effect: same loop (duration, linear, native driver); `turnRunning` false now unmounts and runs `loop.stop()`; Reduce Motion stops the loop through the cleanup and sets 0, and restarts it when turned off; unmount cleanup is present.
- `arc-check.ts`: unreadable pairs fail; the crop is documented as iPhone 17 Pro only. Background → active: the app's views gone, then no lock screen on return.

Gate: `bun test apps/mobile/test/hub- apps/mobile/test/e2e` 735 pass / 0 fail (42 files); `bunx tsc -p apps/mobile` clean; `bunx biome check` on the 8 changed code files clean. Not run: full `bun run check`, simulator, mutations. Same model family as the executor: shared blind spots possible.

*— claude-sonnet-5-5, 2026-12-07*

### Round 5

**Verdict: PASS**

The round-4 MEDIUM is fixed in `64d52490`: the header of `apps/mobile/test/hub-arc-wiring.test.ts` now calls the test a structure pin, says it is not a fix, that the suspected cause did not reproduce, and that the stall stays open pending an on-device repro. The commit changes only that comment (1 file, +5 −4). `bun test` on the file: 4 pass / 0 fail; `bunx biome check` on it: clean. Scope was limited to these checks; the round-4 LOW/NIT items were not revisited.

*— claude-sonnet-5-5, 2026-12-07*
