# fix/mobile-e2e-push-permission-regression — e2e flows blocked by the push explainer

> **Status:** implementation (APPROVED)
> **Branch:** `fix/mobile-e2e-push-permission-regression`
> **Size:** S · **Blast:** cross-module · **Suited:** Opus plan, Sonnet exec (simulator loop), standard Review
> **Changelog:** none — test harness only; the app's behaviour does not change.

Type: fix · Size: S · Blast: cross-module (mobile e2e harness ↔ push ask copy) · Suited: Sonnet exec + simulator

## Context

*— claude-opus-5-5, 2026-11-29*

After the merge of `fix/mobile-push-permission-never-asked` (0cbdf334), the
mobile e2e gate fails on almost every session flow. This blocks TestFlight
build 2. Bisect on `06-session-open`, same simulator 0B43D716 (TODO.md item):
0aa4d86e PASS · **0cbdf334 FAIL** (60 s) · efe5e74e FAIL (57 s).

**Repro / evidence** (run 1795956095307 at efe5e74e, in the `main-ro` worktree,
`.tentacle/worktrees/main-ro/.tentacle/tmp/e2e-mobile/1795956095307/ios26/06-session-open/`):

- `maestro.log`: `[Failed] 06-session-open (48s) (Assertion is false: id: sessions-list is visible)`.
- `screenshots/step-029-assertCondition-sessions-list.png`: the **Computers**
  screen ("gmeghnag-mac · Online") is covered by the app's own explainer alert
  "Get notified when a computer needs you … [Not now] [Continue]". `tapOn
  computer-<id>` hit the alert's dimmed area, so the Sessions screen never opened.
- `xctest_runner_*.log:61,78-80`: Maestro's iOS driver gets `POST /setPermissions`
  and then, on every hierarchy read, logs `Foreground app is springboard
  attempting to tap on permissions dialog`. So Maestro does **not** pre-grant
  notifications on iOS (`applesimutils` is not installed here). It *answers the
  SpringBoard sheet* when one is in front.
- `triage-06-head.log:70-83` (`RpcError: connection closed` at `e2e/seed.ts:130`)
  is teardown noise. `run.ts:1138` closes the seeded client after the flows,
  so it is a consequence of the failure, not its cause.

A fresh run on this branch (`scripts/e2e-gate.sh 0B43D716-… --only 06-session-open`)
was **not** made: the planner session could not get approval for the command.
The executor makes it as the red step (Tests).

**Root cause (one sentence).** The previous plan's precondition, "Maestro grants
every permission by default" (`docs/fix/mobile-push-permission-never-asked.md:137-141`),
is false on iOS. Notifications stay `undetermined` after a `clearState` launch,
so the new once-per-install explainer (an in-app `Alert`, which Maestro never
answers) now covers every flow that pairs from a clean install.

Why 0aa4d86e passed: its `paired()` called `platform.request()` directly
(`git diff 0aa4d86e 0cbdf334 -- apps/mobile/src/push-manager.ts`, removed
`await deps.platform.request()`). That raised the **SpringBoard** sheet, which
Maestro taps "Allow" on. 0cbdf334 shows `explainPushAsk()` first
(`apps/mobile/src/push-expo.ts` `Alert.alert(PUSH_ASK_TITLE, …)`), from
`askOnce` (`apps/mobile/src/push-manager.ts` `askOnce`). `askOnce` runs on every
link-open (`App.tsx` `LINKS` `followLinkUp(... PUSH.sync ...)`).

Constraint: the explainer is the owner-approved product behaviour (decision 10 in
`docs/fix/mobile-push-permission-never-asked.md`) and stays. The app has no
test-only branch (`e2e/flows/_pair.yaml:30-31`). The previous task's tests stay
green.

## Implementation

*— claude-opus-5-5, 2026-11-29* — **APPROVED** (orchestrator decision below, delegated by the owner)

### Load-bearing assumption

On a `clearState` launch, Maestro leaves the notification permission
`undetermined` and only answers a SpringBoard sheet. It never answers an in-app
alert. Proof:
- The explainer appears at all only if `shouldAskNotificationPermission`
  returned true. That needs `permission === "undetermined"`
  (`apps/mobile/src/push-registration.ts` `shouldAskNotificationPermission`),
  and the screenshot shows the explainer.
- Maestro's handler acts only when "Foreground app is springboard"
  (`xctest_runner_2026-11-29_134148.log:78`). An RN `Alert` belongs to
  `so.tentacle.app`, so the handler never sees it.

### Preconditions

- The explainer text and button are constants: `PUSH_ASK_TITLE` = "Get notified
  when a computer needs you" (`push-registration.ts:258`) and
  `PUSH_ASK_CONTINUE` = "Continue" (`:262`).
- XCUITest can read and tap a native `UIAlertController`'s labels by text, as
  flow 49 already does (`e2e/flows/49-push-ask-undetermined.yaml:39-42`). This
  is unlike RN text, which needs testIDs.
- The ask runs at most once per install (`askedThisSession` plus the Documents
  file, `push-manager.ts` `askOnce` and `push-expo.ts` `PUSH_ASKED_FILE`). So a
  later `launchApp` without `clearState` (`22-relay-only.yaml:85`,
  `37-projects.yaml:88,112`) and a second pairing (`37-projects.yaml:51`) never
  show it again.
- The phone-wide switch defaults to `enabled: true` when it is absent, including
  after `clearKeychain` (`apps/mobile/src/push-toggle-store.ts:50`). So every
  clean install that pairs meets the explainer, deterministically.
- Flows that pair from a clean install (`clearState: true` and the
  `pair-answer.js` step): `_pair.yaml:58`, `18-camera-denied.yaml:78`,
  `20-camera-close.yaml:74`, `22-relay-only.yaml:46`, `24-ui-shots.yaml:64`, and
  `49-push-ask-undetermined.yaml:38` (which answers "Not now" on purpose).
  `12`/`13`/`14` never complete a pairing. `19-deep-link` has no `pair-answer.js`.
- `FLOWS` in `e2e/run.ts` lists only top-level flows. A `_` subflow needs no entry.

### Orchestrator decisions

- **Options.**
  - (A) The flows answer the explainer with "Continue", as a person does. The OS
    sheet then appears and Maestro allows it, as it did before 0cbdf334.
  - (B) Pre-grant notifications with `applesimutils`. This is a new tool on both
    Macs, and it skips the real explainer → sheet path.
  - (C) A test-only switch in the app. Rejected: `_pair.yaml:30-31` says the app
    has no test-only branch.
- **Recommended and taken: A.** No app change and no new dependency, and the
  gate now walks the real first-run path. No AGENTS §7 trust rule is touched, so
  no owner question is needed.

### Design

1. New subflow `apps/mobile/e2e/flows/_push-allow.yaml`:
   ```yaml
   appId: so.tentacle.app
   ---
   # The once-per-install push explainer (docs/fix/mobile-e2e-push-permission-regression.md):
   # Maestro does NOT pre-grant iOS notifications, it answers the SpringBoard sheet.
   # The explainer is an in-app alert, so a flow answers it as a person does; the
   # OS sheet that follows is Maestro's ("all: allow" / "notifications: allow").
   - extendedWaitUntil:
       visible: "Get notified when a computer needs you"
       timeout: 30000
   - tapOn: "Continue"
   - extendedWaitUntil:
       notVisible: "Get notified when a computer needs you"
       timeout: 10000
   ```
   The wait is deterministic. It never uses `optional:` or `when:`, because the
   alert comes asynchronously at link-open and a conditional step would race it.
2. In each of `_pair.yaml`, `18`, `20`, `22-relay-only` and `24-ui-shots`, the
   step right after `- runScript: file: "pair-answer.js"` is
   `- runFlow: _push-allow.yaml`. For 24 this comes before the `24-computers`
   shot, so the shot is clean.
3. Flow 49's header comment (`:8-10`, "every other flow runs with them allowed")
   is corrected: the other flows answer "Continue", and Maestro allows the sheet.

### Files

1. `apps/mobile/e2e/flows/_push-allow.yaml` (new)
2. `apps/mobile/e2e/flows/_pair.yaml`, `18-camera-denied.yaml`,
   `20-camera-close.yaml`, `22-relay-only.yaml`, `24-ui-shots.yaml` (one step each)
3. `apps/mobile/e2e/flows/49-push-ask-undetermined.yaml` (comment only)
4. `apps/mobile/test/e2e-push-ask-flows.test.ts` (new)

No app source, protocol or persistence change.

### Failure modes

- **The explainer never appears** (a future change to the ask, or a pre-granted
  sim). `_push-allow` fails loudly after 30 s on its first step, so a dropped
  first-run ask can never pass silently. If the ask is removed on purpose, the
  subflow goes with it, and the unit test points at every caller.
- **The copy changes.** The unit test pins the YAML text to `PUSH_ASK_TITLE` and
  `PUSH_ASK_CONTINUE`, so a copy edit goes red in `bun run test`, not 30 s into a
  simulator run.
- **The OS sheet is still up at the next step.** Maestro's SpringBoard handler
  runs on every hierarchy read (runner log `:78`). This is the path that was
  green before 0cbdf334. The `notVisible` wait also forces a hierarchy read.
- **A new clean-install pairing flow forgets the step.** The unit test scans
  *all* flows (below).
- **A relaunch or second pairing in the same install** does not re-ask (see
  Preconditions), so no second answer is needed. `37` is covered by `_pair`.
- **Teardown `RpcError: connection closed`** (`seed.ts:130`) is out of scope. If
  it shows up on a GREEN run, the executor records it as a follow-up in TODO.md.

### Tests

- **Unit, red → green:** `apps/mobile/test/e2e-push-ask-flows.test.ts`, which
  reads the flows the way `workflow-start-wiring.test.ts:24` does.
  1. For every `e2e/flows/*.yaml` with both `clearState: true` and
     `file: "pair-answer.js"`, except `49-push-ask-undetermined`, the next step
     after the `pair-answer.js` runScript is `runFlow: _push-allow.yaml`. The
     failure message names the flow.
  2. `49` answers the explainer itself: it contains `tapOn: "Not now"`, which is
     `PUSH_ASK_LATER`.
  3. `_push-allow.yaml` contains `PUSH_ASK_TITLE` and `tapOn: "<PUSH_ASK_CONTINUE>"`
     (imported from `src/push-registration.ts`).
  Red: on the current tree, (1) fails for all five flows and (3) fails because
  the file is missing. Assert on the property, not on an import error: read the
  file with `.catch(() => "")`. Non-vacuity: after green, delete the step from
  `_pair.yaml` and (1) must name `_pair`; then revert.
- **E2e, red → green** (one iOS build at a time):
  - Red: `scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only 06-session-open`
    on this branch before the edit. Expect FAIL with the explainer in the
    screenshot.
  - Green: the same command after the edit, then `--only` the changed flows
    (`18-camera-denied`, `20-camera-close`, `22-relay-only`, `24-ui-shots`,
    `37-projects`, `49-push-ask-undetermined`, `06-session-open`). Then one full
    gate on 0B43D716 to confirm the other session flows are back, with every
    non-known red explained. Paste the summary tables into Execution.
- **Kept green:** the previous task's suites in `apps/mobile/test`
  (`push-manager`, `push-registration`, `push-trace`, `push-expo-rules`,
  `push-wiring-guards`, `link-status-watcher`, `connection`) are untouched. Run
  them, then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Status: PARTIAL.** The edit and unit test are done. **No simulator run was
made (neither red nor green), so the e2e fix is not yet verified.**
`scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only 06-session-open`
was refused by the permission system ("requires approval"), as it was for the
planner. It was not retried or invoked another way.

**Load-bearing check (partly re-run; nothing contradicted it).**
- Re-checked: the cited `step-029` screenshot (run 1795956095307) shows the
  explainer over Computers. `shouldAskNotificationPermission` requires
  `permission === "undetermined"` (`push-registration.ts:248-255`).
- Not re-checked: the `xctest_runner` SpringBoard lines. A search for the log was
  blocked as outside the allowed directories. So "Maestro answers only the
  SpringBoard sheet" still rests on the planner's citation. The e2e green run is
  what would confirm it.

**As built.** New unit test, then new `_push-allow.yaml` (as in Design 1), one
`runFlow` step each in `_pair`, `18`, `20`, `22-relay-only` and `24-ui-shots`,
and the flow 49 comment. No app source changed.

**Unit red (flows unedited):** 1 pass, 2 fail. (1) listed `18-camera-denied`,
`20-camera-close`, `22-relay-only`, `24-ui-shots` and `_pair`. (3) got `""` for
the missing subflow. (2) passed, as expected. **Green:** 3 pass, 0 fail.

**Mutations (each reverted):**
- Step removed from `_pair.yaml`: 2 pass, 1 fail; (1) listed `+ "_pair.yaml"`.
- `_push-allow` tap changed to `"Allow"`: 2 pass, 1 fail;
  `Expected to contain: "- tapOn: \"Continue\""`. This changes the YAML side
  only; the app constant was not edited.

**Kept green:** the new test plus the seven named suites: 134 pass, 0 fail. This
needed `bun install --frozen-lockfile` in the worktree first (`@tentacle/agent`
and `@noble/hashes` did not resolve). `biome check` on the new test is clean.
The full gate was left to the orchestrator.

**Drift.**
- The unit test ignores YAML comment lines. It also pins the `notVisible` wait,
  rejects `optional:`/`when:` in the subflow, and checks that the scan finds
  `_pair`.
- Added `changelog.d/mobile-e2e-push-permission-regression.fixed.md` because the
  executor instructions require it. This conflicts with "Changelog: none" above
  and with AGENTS §10 (test-only work). Delete it if the plan should win.

**Still to run:** the e2e steps under Tests. A red run now needs the pre-change
flows (base `7b643245`). Then run the listed `--only` flows and one full gate,
and paste the summary tables here.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-29*

- **HIGH (e2e not verified): PARTIAL, still open.** For the red run, the
  `runFlow` step was temporarily removed from `_pair.yaml`, then
  `scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only 06-session-open`
  was run. The permission system refused it ("requires approval"). It was not
  invoked another way. No simulator ran, so there is no red or green e2e
  evidence and no summary table. The step is restored. Someone allowed to run
  the gate must do the e2e steps under Tests before merge.
- **MEDIUM (changelog fragment): FIXED.** Deleted
  `changelog.d/mobile-e2e-push-permission-regression.fixed.md`, which
  supersedes the "Added" drift note above. This is a deletion, so it has no
  red test.
- **Mutation** (`_pair.yaml` step removed): 2 pass, 1 fail:
  `expect(missing).toEqual([])` received `[ "_pair.yaml" ]`.
- **Restored:** `e2e-push-ask-flows.test.ts` plus
  `scripts/test/changelog*.test.ts`: 24 pass, 0 fail (3 files).

### Fix round 2

*— claude-sonnet-5-5, 2026-11-29*

- **HIGH (e2e not verified, Review round 2): NOT FIXED, still open.** The green
  command, `scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only
  06-session-open` (wrapped to save its output to a scratch log), was requested
  once. The permission system refused it ("require approval"). It was not
  reworded or invoked another way. `pgrep` had shown no other e2e or Xcode
  build. No simulator ran: no red or green e2e evidence, no summary table.
- No other HIGH/MEDIUM is open. No code, test or flow changed, so this round
  has no new red test or mutation.
- `e2e-push-ask-flows.test.ts`: 3 pass, 0 fail. The `_push-allow.yaml` step is
  present in all five pairing flows.
- **To close:** the owner, or a session with that approval, runs the e2e steps
  under Tests. For the `06` red run, first remove the `runFlow` step from
  `_pair.yaml`, then put it back. Paste the summary tables here.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same model as the planner, other than the deepseek executor)

**Verdict: REQUEST-CHANGES.**

1. **HIGH: the fix is not verified.** Neither the red nor the green simulator run
   was made (Execution, Status PARTIAL). The premise that `notifications: allow`
   (`18-camera-denied.yaml:21`, `20-camera-close.yaml:20`) leaves the permission
   `undetermined` is inferred from one runner log, which came from a `_pair`
   flow. If it is wrong, `_push-allow` times out at 30 s in 18 and 20. That
   failure is loud, but the gate stays red. Needed: the plan's e2e red → green
   runs on 0B43D716, with the summary tables pasted into Execution.
2. **MEDIUM: the changelog fragment breaks the rules.**
   `changelog.d/mobile-e2e-push-permission-regression.fixed.md` contradicts the
   metadata ("Changelog: none") and AGENTS §10 ("test-only work adds no
   fragment"). It would put a harness-only line into the user-facing
   CHANGELOG. Delete it.

**Gate (touched scope):** the new test plus the 7 kept suites: 134 pass, 0 fail.
`bun run lint` is clean. `bun run typecheck` is clean. The full `bun run test`
was not run (scope given).

**Mutations (restored from scratch copies; `git status` clean afterwards):**
- `_push-allow` step removed from `22-relay-only`: test 1 fails.
- The `tapOn` in `_push-allow` rewritten as `optional: true`: test 3 fails.

**Premises:** these are TRUE. The scan matches the six clean-install pairings.
The other `clearState` flows (10, 15, 16, 17, 19-lock, 20-lock, 43) pair via
`_pair`. `19-deep-link` never completes a pairing. `37` pairs a second time
inside one install (it does not re-ask).

**Attacks tried:**
- A flow with two pairings that only `findIndex` would check: none exists.
- A comment line satisfying an assertion: filtered out.
- The vacuous empty scan: guarded by the `_pair` check.

**Executor:** honest about PARTIAL, and flagged the changelog conflict itself
instead of hiding it.

### Round 2

*— claude-opus-5-5, 2026-11-29*

**Verdict: REQUEST-CHANGES.** The only remaining blocker is the e2e evidence.
The code and tests are acceptable.

- **Finding 2 (MEDIUM, changelog fragment): FIXED.** The branch no longer has a
  `changelog.d/mobile-e2e-push-permission-regression.*` file
  (`git diff main...HEAD`: 9 files, none in `changelog.d/`). This is a deletion,
  so no mutation applies. `scripts/test/` runs 269 pass, 0 fail, so nothing in
  the gate expected the fragment.
- **Finding 1 (HIGH, e2e not verified): STILL OPEN.** The gate command was
  refused again, so there is still no red or green simulator evidence. The
  premise behind flows 18 and 20 (`notifications: allow` leaves the permission
  `undetermined`) is still unproven.
- **Regressions:** HEAD~1 touches only the fragment and this doc. No flow
  changed: `_pair.yaml` was restored byte-identical after the executor's
  mutation. The new test runs 3 pass, 0 fail. `bun run lint` and
  `bun run typecheck` are clean. `git status` is clean.
- **To close:** the owner, or a session allowed to run it, runs the e2e steps
  under Tests on 0B43D716 and pastes the tables into Execution. If they are
  green, this becomes PASS with no code change.

### Round 3

*— claude-opus-5-5, 2026-11-29*

**Verdict: REQUEST-CHANGES.** The only blocker is still the missing e2e
evidence.

- **Finding 1 (HIGH, e2e not verified): STILL OPEN.** HEAD~1 is docs-only (18
  lines of "Fix round 2"). The gate command was refused a third time, so there
  is still no red or green simulator run. Another executor round cannot close
  this. It needs the owner, or a session with approval for
  `scripts/e2e-gate.sh`.
- **Regressions:** HEAD~1 changes no code, flow or test, so no mutation
  applies. The new test runs 3 pass, 0 fail. `bun run lint` is clean.
  `bun run typecheck` is clean. `git status` is clean.
- **Escalation (AGENTS §0):** this is the third round blocked on the same
  permission. Stop the review loop. The owner should either run the e2e steps
  under Tests and paste the tables, or explicitly accept merging with the
  simulator check deferred.

### Round 4

*— claude-opus-5-5, 2026-11-29*

**Verdict: PASS.** Finding 1 (HIGH) is closed by the orchestrator's simulator
runs, checked against the logs in
`.tentacle/tmp/orchestration/runs/`.

- **Red.** `06-session-open` FAILS on efe5e74e (`triage-06-head.log:89`,
  `GATE FAIL`) and on 0cbdf334 (`triage-06.log:17`, `FAIL 60`). It PASSES on
  0aa4d86e (`triage-06.log:15`) and in `triage-06-probe.log:120` and
  `triage-06-pre-local.log:121`.
- **Green.** The full parallel gate at HEAD 47dbf885
  (`regression-e2e-full.log:696`): GATE PASS, 70 passed, 0 failed, 1
  known-bug, 7 quarantined, of 78. Every flow this branch changes passes: 06,
  18, 20, 22-relay-only, 24, 37, and 49 (which declines the prompt). Every
  other flow that pairs through `_pair` also passes.
- **No new exclusions.** The known-bug is `90-perf-stream`. The 7 quarantined
  are `19-lock-unlock-button`, `push-placeholder` and `22-notify-*`, each with
  its pre-existing reason. The branch changes only flow YAML, the new test and
  this doc. It does not touch `run.ts` or any quarantine or known-bug list, so
  it cannot add an exclusion.
- Finding 2 was fixed in Round 2. No open HIGH or MEDIUM.
