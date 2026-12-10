# fix/e2e-flaky-flows — Flows that fail in the full e2e gate and pass alone

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated the details 10/12)
> **Branch:** `fix/e2e-flaky-flows`
> **Type:** fix · **Size:** M · **Blast:** cross-module (e2e harness + ~65 flow files + one unit test file; no app code unless Step 1 finds an app race) · **Suited:** Opus executes (simulator access required); standard Review, fresh-context if Step 1 turns up an app race
> **Changelog:** none (harness/test only). If Step 1 proves an app race, it becomes `changelog.d/e2e-flaky-flows.fixed.md`.

## Context

*— claude-opus-5-5, 2026-12-10*

In the full mobile e2e gate for TestFlight builds 14–16 (10/12), seven flows failed once and then passed alone. A build only goes green because of the rerun. One unit test, `serve-autoaccept-unattended.test.ts`, also failed once in a parallel `bun run test` and passed 3/3 alone. The question is the method of `docs/fix/process-tests-parallel-flake.md`: name each cause from evidence and fix the flow or the app, with no sleeps and no new retries.

**Evidence** (logs: `.tentacle/tmp/orchestration/runs/e2e-gate-1012{,b,c}-tf.log` and the `-rerun` logs; QA: `.tentacle/tmp/qa-1012-testflight/`)

| Flow | Run | Sim | Flow just before it on that sim | Recorded failure |
|---|---|---|---|---|
| 05-daemon-down | 1012 | Pro Max | 03-refresh | 92 s, artifacts gone |
| 12-pair-declined | 1012 | Pro Max | 05-daemon-down (failed) | 50 s. Its pair window opened (`Expires in 5 min · waiting`), but the phone never claimed it (no `wants to join` line). Artifacts gone |
| 48-workflow-open-session | 1012b | Pro Max | 45-workflow-run-view | 71 s, artifacts gone |
| 36-preview-cards | 1012b | second Mac | 46-workflow-landing | 18 s, artifacts gone |
| 54-turn-error | 1012c | Pro Max | 53-tool-group | `[Failed] 54-turn-error (55s) (Assertion is false: id: session-view is visible)` (its `maestro.log`) |
| 50-tool-toggles-shots | 1012c | second Mac | — | shard lost: the second Mac stopped answering ssh mid-run, so nothing was fetched |
| 08-permission | QA 402 pt **and** QA Pro Max | both | 07-prompt (order 56, 57, 35, [34-hub-artifacts], 07, **08**) | «`session-view` not visible after opening the session». Failed **2/2**, passed alone on both sims (`REPORT.md` caveat 1) |

Every rerun log shows `GATE PASS — 1 passed` for each failed flow run alone.

**What the evidence shows (and what it does not).**
1. **One shared step.** Five of the seven flows (08, 36, 48, 50, 54) contain this exact block, and 05 taps the same row before `session-drawer`:
   ```yaml
   - scrollUntilVisible: { element: { id: "session-${X_ID}" }, direction: DOWN }
   - tapOn:        { id: "session-${X_ID}" }
   - assertVisible:{ id: "session-view" }
   ```
   It is in **65 flow files** (counted with a multiline `rg` over `apps/mobile/e2e/flows/`). Because 65 flows run it every gate, a 1–2 % per-open failure rate gives about one red per gate, landing on a random flow. That is the pattern in the table. Both failures with a recorded assertion (54, and 08 twice) fail at **this** step.
2. **`session-view` is unconditional.** It is a plain `testID` on the screen's root `KeyboardAvoidingView` (`apps/mobile/src/screens/SessionScreen.tsx:2083-2084`), with no early return before it (`:2069` is the only `return (`). So «not visible» means the session screen was not on screen within Maestro's implicit `assertVisible` wait. Either the tap did not open the session, or the open took longer than that wait. It is not a missing id.
3. **Why it passes alone.** Each flow gets its own compose session (`run.ts:1442-1450`), and lists are newest-first, so in the full suite the seeded rows sit below the fold (the comment on every such flow, e.g. `08-permission.yaml:16-17`). Alone, the row is on screen and `scrollUntilVisible` never swipes. In the full suite it swipes, and the tap that follows lands either while the list is still moving or on a row that stopped at the bottom edge, under the floating hub button. On iOS, a tap on a moving scroll view only stops the scroll. The QA order (5 flows before 08) failed 2/2, so it is a ready-made reproduction.
4. **Not established:** whether the tap was lost (momentum, or the row under an overlay) or the open was slow (> the implicit wait under load). The cause of 12. Which test in `serve-autoaccept-unattended` failed (the log records only the file name: `m1-validate-1012.log`).
5. **The harness loses its own evidence.** Three of the four local failure directories were gone by the time of planning. The fourth had only a one-line `maestro.log`. The remote shard of 1012c was never fetched. A failed attempt does not keep the screen, the view hierarchy or the app log. Without them, the next flake is as opaque as these.

**Repro (planner, 2026-12-10): not run.** This planning session could not drive a simulator or run `bun`: `xcrun simctl` and `bun test` needed an approval the non-interactive chain cannot give. The evidence above comes from the logs only. The stress script for the unit test is ready at `.tentacle/tmp/e2e-flaky-flows/unit/stress.sh`. The executor runs Step 1 first, on current `main`:

```sh
# Group A — QA's known-red order (08 failed 2/2 here); local sim lock applies (docs/fix/e2e-local-sim-lock.md)
scripts/e2e-gate.sh <402pt-udid> --only 56-scene3d,57-scene3d-live,35-gallery-shots,07-prompt,08-permission
# Group A — 1012c's order for 54
scripts/e2e-gate.sh <udid> --only 57-scene3d-live,53-tool-group,54-turn-error
# Group B — 1012's order for 05 → 12
scripts/e2e-gate.sh <udid> --only 02-session-list,03-refresh,05-daemon-down,12-pair-declined,13-pair-expired
# Group C — the unit test under parallel load (8 copies × 10 reruns)
sh .tentacle/tmp/e2e-flaky-flows/unit/stress.sh
```

## Implementation

*— claude-opus-5-5, 2026-12-10*

#### Orchestrator decisions (delegated by the owner, 10/12)

1. **Measure before fixing (Step 0 + Step 1 come first).** A failed attempt must keep the screen, the hierarchy and the app log (Step 0). Each group is then reproduced in its recorded order. No fix lands for a group whose cause was not observed. Recommended because 4 of the 7 failures have no surviving evidence.
2. **One shared subflow `_open-session.yaml`** replaces the inline block in all 65 flows, rather than 65 hand edits. A fix that holds in one place is how the 13-flow pairing cascade was handled (`_pair.yaml`).
3. **The fix for Group A, if Step 1 shows the tap was lost:** `scrollUntilVisible` with `centerElement: true` and Maestro's settle wait (`waitToSettleTimeoutMs`, a poll until the screen is still, not a sleep). Then the tap, then `extendedWaitUntil: visible: session-view, timeout: 20000`. **No re-tap and no flow-level retry:** both would hide an app that really drops a tap.
4. **If Step 1 shows a slow open** (the session screen arrives after the implicit wait), the `extendedWaitUntil` above is the flow half. The app half is a bug fix with a unit test (AGENTS §1, §9). That changes the plan's scope: **STOP and amend this doc** before coding it.
5. **Group B (12) and Group C (unit) are fixed only on a named cause.** If 12 fails only after 05 fails, it is a cascade: fix the state 05 leaks, in the harness's between-flow reset (`run.ts:1412-1434`), not in 12. If the unit failure is an `until` deadline that is too tight under load (daemon file default 2 s, `packages/daemon/test/serve-autoaccept-unattended.test.ts:44`; the CLI twin uses 8 s, `packages/cli/test/serve-autoaccept-unattended.test.ts:56`), raise that deadline. It is still a poll with a throwing timeout (AGENTS §9). Anything else: STOP and amend.
6. No AGENTS §7 invariant is touched (test harness, flows, one test helper; no protocol, persistence, trust or terminal path), so there are no owner questions.

### Load-bearing assumption

The shared step «scroll to a seeded row → tap → `session-view`» is where Group A fails, and in the full suite the row needs a scroll that it does not need alone.
- Proven for 54 (its `maestro.log` names `session-view`) and for 08 (QA, 2/2).
- `session-view` is unconditional (`SessionScreen.tsx:2083-2084`).
- Per-flow compose sessions push seeded rows down (`run.ts:1442-1450`; the comment at `08-permission.yaml:16-17`).
- **Unproven: lost tap vs slow open.** Step 1 decides it with the failure screen: the sessions list still showing (or the hub fan open) means the tap was lost; the session header showing means a slow open.

### Preconditions

- `--only` runs the given flows **in the given order** (`run.ts:207-215` → `selectedFlows`, `run.ts:2798-2815` returns `wanted` unsorted), so a recorded order can be replayed.
- Between attempts the harness stops the pairing window, terminates the app and resets the Keychain (`run.ts:1413-1421`), and restarts `serve` if its port is closed (`run.ts:1430-1434`). A Group B cascade must therefore leak through something else; Step 1 names it.
- A failed attempt's directory is `outDir` (`run.ts:1411`, `:1422`), and Maestro writes its `maestro.log` and `--test-output-dir` there (`run.ts:3061-3072`). The outcome is known at `run.ts:1484`, before the next attempt's `terminate` (`:1416`), so the app and its screen are still up at that point.
- The app log is already readable by the harness: `appLogText(udid)`, used by `perfCheck` (`run.ts:1641-1645`).
- The simulator lock serialises local runs on a udid (`apps/mobile/e2e/sim-lock.ts`; `docs/fix/e2e-local-sim-lock.md`).
- The flow guard tests read each flow's own text (`apps/mobile/test/e2e-flows.test.ts:128-130`, and e.g. `:273-288`, which requires `session-view` among a compose flow's ids).

### Design

**Step 0 — keep the evidence of a failed attempt** (`run.ts`, after `attempts.push(outcome)` at `:1484`, only when `outcome !== "pass"`). Write into `outDir`:
- `failure-screen.png` (`xcrun simctl io <udid> screenshot`),
- `failure-hierarchy.json` (`maestro --device <udid> hierarchy`),
- `failure-app.log` (the tail of `appLogText`).

Each capture is best-effort: a failed capture writes `failure-capture-error.txt` and never changes the outcome. First, check what Maestro's `--test-output-dir` already saves on failure. Skip a capture only if Maestro already records the same thing (say which in Execution). Android: the screenshot uses `adb exec-out screencap`, or Android is left out and that is stated.

**Step 1 — reproduce each group** with the Repro commands above: up to 5 runs per order, before any fix, and record each red's three captures.
- **Group A** decision: the sessions list or the hub fan is on screen → tap lost (decision 3). The session screen arrives late in the app log → slow open (decision 4, STOP).
- **Group B:** run 05 → 12 with 05 passing, then with 05 failing. To force a 05 failure without changing 05, use `--flow-timeout` small enough to kill it after `05-stop-serve`, or run 05's first half by hand under `--hold`. That shows whether 12 is a cascade.
- **Group C:** the stress script prints which test fails and at which line.

**Step 2 — fix by group.**
- **Group A:** add `apps/mobile/e2e/flows/_open-session.yaml`. Input: env `SESSION_ID`. It runs `scrollUntilVisible` (element `session-${SESSION_ID}`, `direction: DOWN`, `centerElement: true`, `waitToSettleTimeoutMs`), then `tapOn session-${SESSION_ID}`, then `extendedWaitUntil visible session-view timeout 20000`. Each of the 65 flows replaces its inline block with
  ```yaml
  - runFlow:
      file: _open-session.yaml
      env:
        SESSION_ID: ${X_ID}
  ```
  `05-daemon-down.yaml:32-37` gets it too (and its later scrolls at `:73`, `:121` stay as they are: they look for a row and don't open a session): its `tapOn session-drawer` needs the screen. Check `maestro --version` supports `waitToSettleTimeoutMs`. If it does not, use `centerElement: true` + `waitForAnimationToEnd` (which polls for stillness) and record that in Execution.
- **Group B / C:** decision 5, on the named cause only.

### Files

1. `apps/mobile/e2e/run.ts`: failure captures (Step 0), plus any Group B reset fix.
2. `apps/mobile/e2e/flows/_open-session.yaml` (new).
3. `apps/mobile/e2e/flows/*.yaml`: the 65 flows with the inline block, and `05-daemon-down.yaml` (mechanical; the list is the multiline `rg` in Context).
4. `apps/mobile/test/e2e-flows.test.ts`:
   - `readFlow` (`:128-130`) inlines `_open-session.yaml`'s assertions when a flow runs it, so the existing guards (e.g. `:286`) keep holding;
   - a new guard: no flow except `_open-session.yaml` taps a `session-${…}` row and then asserts `session-view` inline.
5. `packages/daemon/test/serve-autoaccept-unattended.test.ts`: only on decision 5's named cause.
6. `docs/fix/e2e-flaky-flows.md`: Execution, with each group's before/after.

### Failure modes

- **Capture hangs** (`maestro hierarchy` on a wedged driver): give each capture a short bound (as `runAttempt`'s `timeoutMs` does) and record it in `failure-capture-error.txt`. The gate's outcome and its timing budget stay the same.
- **Capture on a passing attempt:** never. It runs only when `outcome !== "pass"`, so passing runs cost no extra time.
- **The row is already centred (alone):** `centerElement` does not scroll. The flow is the same as today.
- **The row is not in the list at all** (seed missing): `scrollUntilVisible` fails at its own step, as today. The error names the row, not `session-view`.
- **A tap really dropped by the app:** the subflow does not re-tap, so the flow still goes red and Step 0's captures show it.
- **Slow open:** the 20 s `extendedWaitUntil` absorbs load. A real hang still fails, with captures. The app half follows decision 4.
- **Guard drift:** a new flow that writes the inline block fails the new guard test.
- **Remote shard lost** (1012c, the second Mac stopped answering ssh): out of scope. Its 57 `FAIL 0 0` rows are honest «not run», and Step 0 cannot save what was never fetched. Recorded under Notes.
- **Group B or C cause outside decision 5:** STOP and amend this doc.

### Tests

- **Red before green, by replay** (the real property is «the shared open is reliable after a scroll»):
  - The QA order `56,57,35,07,08` on the 402 pt sim: ≥ 1 red in 5 runs on `main` (QA got 2/2), and 0 red in 5 runs on the branch.
  - The 54 order: the same rule.
  - Then one full parallel gate on both local sims: **0 failures with tries = 1**, and none of the seven flows red.
- **Non-vacuity by mutation:** on the branch, put 08's inline block back (no `centerElement`/settle, `assertVisible`). Its order must go red again within 5 runs. Revert.
- **Guard test** (`e2e-flows.test.ts`): red on `main` (65 flows carry the inline block), green on the branch. Mutation: re-inline one flow, and the guard fails.
- **Step 0:** a unit test of the capture helper, with an injected spawner (the existing fake-spawner pattern). A failed attempt writes the three files. A capture that throws writes `failure-capture-error.txt` and leaves the outcome `fail`. A passing attempt writes nothing.
- **Group C** (if decision 5 applies): the stress script, ≥ 1 red before and 0 in 8×10 after. Full `bun run test` green.
- Gate before done: `bun run check` (AGENTS §4); lint baseline clean.

## Execution

## Review
