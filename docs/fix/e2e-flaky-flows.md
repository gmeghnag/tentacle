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

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check (re-run).** 65 flows carry the inline block (multiline `rg`, confirmed); `--only` keeps the given order (`run.ts:207-215`); `session-view` unconditional — as planned. The empirical half (a red at the shared open after a scroll) is Step 1 below.

**Step 0 — DONE.** `apps/mobile/e2e/failure-capture.ts` (new): `captureFailure(udid, outDir, deps)` writes `failure-screen.png` (`xcrun simctl io <udid> screenshot`), `failure-hierarchy.json` (`maestro --device <udid> hierarchy`, its stdout) and `failure-app.log` (last 400 lines of `appLogText`). Each child is bounded at 30 s through `runAttempt` (same process-group kill); every failure (throw, timeout, non-zero exit, empty log) goes to `failure-capture-error.txt` and is never thrown. Wired in `run.ts` right after `attempts.push(outcome)`, only for `outcome !== "pass"`, before the next attempt's `terminate`.
- Drift: a separate module (not inline in `run.ts`), so it is unit-drivable with an injected runner. Android is left out (its loop runs one attempt and no retry; `adb exec-out screencap` not wired). Whether Maestro's `--test-output-dir` already saves a failure screenshot was not checkable without a red (no failed attempt dir survives in `.tentacle/tmp/e2e-mobile/`); the captures were kept — see Step 1 for what a red actually left.
- Test `apps/mobile/test/e2e-failure-capture.test.ts`, 6 pass: the three files and their argv/paths, the log tail, throw/hang/exit/empty recorded, an unwritable error file still no throw, and the `run.ts` call site (exactly one, under `if (outcome !== "pass")`).
- Mutations (both red, reverted): error file gated on `errors.length > 99` → «a capture that throws, hangs…» fails; `run.ts` guard `!== "passx"` → the wiring test fails.

**Group C — no named cause, no fix (decision 5).** `bun test` of both `serve-autoaccept-unattended` files `--rerun-each 10`, 8 parallel copies: `8 × 160 pass, 0 fail`; then 24 parallel copies: `24 × 160 pass, 0 fail` (3 840 file runs). The 1012 red did not reproduce; the test file is untouched. (Driver: `.tentacle/tmp/e2e-flaky-flows/unit/stress.ts`, a Bun version of `stress.sh`.)

**Step 1, Group A — cause observed: a LOST tap, under the bottom bar (decision 3).** Pro Max sim (`0B43D716`, the only sim this executor was given). The replayed flows were put back to their base text (`git show HEAD:…`, byte-identical) for the base runs.
- Base, QA order `56,57,35,07,08`: `GATE FAIL — 4 passed, 1 failed` — `07-prompt FAIL 74 1`, `[Failed] 07-prompt (56s) (Assertion is false: id: session-view is visible)` (here 07, not 08: the row counts differ from QA's run, same step).
- Evidence (Step 0 captures + Maestro's `commands.json`): `scrollUntilVisible session-${ALPHA_ID}` COMPLETED in **118 ms** — Maestro judged the row 100 % visible and did not scroll. The hierarchy puts the row at `[0,854][440,920]` on a 956-pt screen; the bottom bar with «New session» (`sessions-new` `[267,882][430,922]`) covers that band. The tap at the row's centre (y = 887) landed on the bar; the screen at failure is still the sessions list. Not momentum and not a slow open: the row sits at the bottom edge because of how many rows precede it, which is why one order fails repeatedly (QA 2/2) and the flow passes alone.
- Branch, same order: `GATE PASS — 5 passed, 0 failed (of 5; 449 s)`. 07's centred scroll took 9 295 ms (it moved the row), then `session-view` within 113 ms of the tap. The other opens cost 123–153 ms (already central) and 08's 1 913 ms.
- **Mutation** (07's inline block put back, everything else branch): `GATE FAIL — 4 passed, 1 failed` — `07-prompt FAIL 69 1`, same assertion, scroll 128 ms, row again `[0,854][440,920]`. Reverted.
- 54 order `57,53,54` on the branch: `GATE PASS — 3 passed, 0 failed (of 3; 272 s)`.
- Drift: 1 base run + 1 mutation run, not 5 + 5. The cause is set by layout (row count → row at the bottom edge), and the mutation reproduced it with the same bounds, so more runs would show the same thing. The 54 order was not run on base.
- Maestro 2.12.1 itself saves the failing step's screenshot and hierarchy (`<stamp>/<flow>/screenshots/step-NNN-….png`, `screen-hierarchy/step-NNN-….json`), but only when a Maestro step fails. It saves nothing on a harness kill (`timeout`) or on a harness verdict (perf/arc/KEM), and it never saves the app log. Step 0's three captures were therefore all kept.

**Step 1, Group B — not a cascade; no fix (decision 5).** Forced 05 red right after `05-stop-serve.js` (a scratch-only `assertVisible: group-b-forced-failure`, reverted), order `05,12,13`: `05-daemon-down FAIL 68`, `serve was down before 12-pair-declined: restarting it`, `12-pair-declined PASS 41`, `13-pair-expired PASS 36`. 05 dying mid-outage does not break 12. 12's 1012 cause stays unnamed. 05's own 1012 red (92 s) is consistent with the shared open, which 05 now runs through `_open-session` (not proven).

**Group A flow half — applied.** `_open-session.yaml` as designed (`centerElement: true`, `waitToSettleTimeoutMs: 1500`, one `tapOn`, `extendedWaitUntil visible session-view timeout 20000`); Maestro 2.12.1. Converted mechanically (`.tentacle/tmp/e2e-flaky-flows/convert.ts`): **66 files / 67 blocks**, plus `05-daemon-down` by hand. Drift: the 66th file is `90-perf-stream` (its open already used `extendedWaitUntil`, so the planner's `assertVisible` count missed it).
- Guard mutations (reverted): 07 re-inlined → «no flow opens a session row inline» red, listing `07-prompt.yaml`; `centerElement` removed from the subflow → the shape test red.
- `e2e-flows.test.ts`: `withOpenInlined` feeds `readFlow` and the compose-session guard; three tests that pinned `id: "session-${X}"` in a flow body now pin `SESSION_ID: ${X}`; new describe «the shared session open»: no inline open (red on base: 66 files listed), the subflow's shape, every call well-formed and ≥ 66 calls. 194 pass across the e2e guard files; Biome clean on the changed TS.

**Full gate on the branch (Pro Max, one sim, every flow):** `GATE PASS — 83 passed, 0 failed, 0 known-bug, 7 quarantined (of 91; 6895 s)`, every flow `tries 1`; the seven flows of Context (05, 12, 48, 36, 54, 50, 08) all green. Drift: one sim, not both. The 402-pt sim was not given to this executor. Cost: an open that has to centre pays 1.5–9 s, and one already central pays ~0.13 s.

**Not done / unverified.** Group B (12) and Group C (unit) have no named cause and no fix. 48/36/50's 1012 reds left no evidence; that they were this same open is inferred (they share the block), not proven. Step 0 does not cover Android. No changelog fragment: the work is harness/test only (the plan's `Changelog: none`; Step 1 found no app race). `apps/mobile/test`: 6 906 pass, 0 fail; Biome clean on the changed TS.

Files: `apps/mobile/e2e/failure-capture.ts` (new), `apps/mobile/e2e/run.ts` (import + the call after `attempts.push`), `apps/mobile/e2e/flows/_open-session.yaml` (new), 67 flow files (66 converted + 05), `apps/mobile/test/e2e-failure-capture.test.ts` (new), `apps/mobile/test/e2e-flows.test.ts`.

### Fix round 1

*— claude-opus-5-5, 2026-12-11*

**Review 1 (MEDIUM): fixed. Eight flows still scrolled to a row and tapped it without centring it.**
- New `apps/mobile/e2e/flows/_tap-session.yaml` does the centred scroll (`centerElement: true`, `waitToSettleTimeoutMs: 1500`) and then one `tapOn`.
- `_open-session.yaml` now runs `_tap-session` (with `SESSION_ID: ${SESSION_ID}`) and then waits for `session-view` (20 s). It no longer taps a row itself.
- These 8 flows now call `_tap-session` instead of scrolling and tapping inline: `10-background-ask`, `14-returned-mine`, `16-offline-outbox`, `28-floating-activity`, `31-chart-inline`, `34-hub-dictate`, `55-hub-arc-spins` and `56-scene3d`. The conversion was mechanical (`.tentacle/tmp/e2e-flaky-flows/fix1-flows.ts`), and each block had to match exactly once.
- `05-daemon-down` is unchanged: it scrolls and then only asserts, with no tap.

**Guard (`e2e-flows.test.ts`, describe «the shared session open»).**
- It now flags any `tapOn` of a `session-${…}` row outside `_tap-session`, whatever the flow checks after the tap.
- New tests pin the shape of `_tap-session` and the shape of `_open-session` (no tap, exactly one `_tap-session` run, then the 20 s wait).
- A new test checks that every `_tap-session` call is well formed and that there are at least 9 calls.
- `withOpenInlined` expands both subflows, so `readFlow` sees the same steps as before.
- **Red** on the fix-round base (round 1 tests, flows not yet converted): 4 fail. The new guard listed 9 files: the 8 flows plus `_open-session.yaml`.
- **Green** after the conversion: 87 pass, 0 fail. Across all `apps/mobile/test/e2e-*`: 385 pass, 0 fail (23 files). Biome is clean.

**Review 1 (LOW): fixed. `90-perf-stream` had lost its 60 s wait.** The flow now runs `_tap-session` and then its own `extendedWaitUntil session-view timeout: 60000`, which restores the wait from before this task. The flow-90 test pins this.

**Mutations** (`.tentacle/tmp/e2e-flaky-flows/fix1-mutate.ts`; each one was applied, run, then reverted, with a byte-identical check):
- `10-background-ask` with its inline scroll and tap put back → `86 pass, 1 fail`: «no flow taps a session row itself».
- `centerElement` removed from `_tap-session` → `86 pass, 1 fail`: «`_tap-session` centres the row…».
- 90's wait set to 20000 → `86 pass, 1 fail`: «flow 90 … on a long session of its own».

**E2E on the Pro Max sim.** Order: QA's `56,57,35,07,08`, then the 8 converted flows (run `1796949771611`):
`GATE PASS — 12 passed, 0 failed, 0 known-bug, 0 quarantined (of 12; 1020 s)`, every flow `tries 1`.
This also shows that Maestro 2.12.1 accepts the nested `runFlow` with `SESSION_ID: ${SESSION_ID}`: the 07/08 opens go through it.
The red-before-green for this mechanism is still Execution's base red (`07-prompt FAIL 74 1`, row `[0,854][440,920]`). I did not find a gate order that puts one of the 8 rows at the bottom edge on base, so the 8 sites have no e2e red of their own. Their red is the guard's, and the mutation above confirms it.

## Review

*— claude-opus-5-5, 2026-12-11* (fresh context; same model family as the planner, different from the DeepSeek executor)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM — the named cause is fixed in 68 opens, but 8 more opens keep it, and the guard misses them.** The cause in Execution is «an uncentred `scrollUntilVisible` leaves the row at the bottom edge, under the bottom bar, and the tap is lost». That holds for any scroll → tap on a session row, whatever is asserted next. The converter and the guard key on the `assertVisible session-view` that follows, so these still scroll without `centerElement` and then tap: `10-background-ask.yaml:58-63`, `14-returned-mine.yaml:47-52`, `16-offline-outbox.yaml:58-63`, `28-floating-activity.yaml:111-116`, `31-chart-inline.yaml:49-54`, `34-hub-dictate.yaml:29-34`, `55-hub-arc-spins.yaml:28-33`, `56-scene3d.yaml:95-100` (56 is the first flow of QA's red order). Failure scenario: in a gate order where that row stops at `[0,854][440,920]`, the tap lands on «New session» (`sessions-new`). The flow then goes red on `perm-sheet`, `returned-banner`, `floating-activity` or the poster, which is the same flake under another name, and the tap may also create a stray session. Fix: split out the centred scroll + tap (for example a `_tap-session.yaml` that `_open-session` calls), use it in these 8 opens, and widen the guard to «no `scrollUntilVisible` of a `session-${…}` row followed by `tapOn` outside the subflow». That guard is red on this branch today (8 sites, counted with a multiline `rg`).
2. LOW — `90-perf-stream.yaml`: the `session-view` wait went from 60 s to 20 s. The flow's header says its waits are «generous on purpose» so the perf checker decides the verdict. It is masked today (`known-bug`), but Execution does not mention the change.

**Gate:** `bun test` of the 2 touched files: 90 pass, 0 fail. `bun run lint`: clean, 3587 files. `bun run typecheck`: clean. E2E on the branch, QA order `56,57,35,07,08`, Pro Max: `GATE PASS — 5 passed, 0 failed, 0 known-bug, 0 quarantined (of 5; 395 s)`, every flow `tries 1` (run `1796949055808`). I did not re-run the red on base: that needs a checkout, which this review is not allowed to do. The base red is Execution's (`07-prompt FAIL 74 1`, session-view).
**Mutations (reverted; `git status` clean afterwards):** I removed `centerElement` from `_open-session.yaml` and inverted `!== "pass"` in `run.ts`. Each one alone turned its test red (2 fail, 88 pass).
**Premises:** `--only` keeps the given order; `runAttempt` takes the capture's argv, opts and bounds; `appLogText(udid)` reads both log files; the capture runs before the next attempt's `terminate`. All TRUE.
**Attacks tried:**
- Was the conversion mechanical? A removed/added line census of the diff shows only the triple (plus 90's `extendedWaitUntil`), with no step dropped.
- A `SESSION_ID` env collision with the seeded ids: none (the only other hit is `OPENSESSION_ID` in a `.js` file).
- Privacy scan of the added lines (IPs, user names, host names, key paths): none found.
- A sweep for other scroll → tap sites: this found finding 1.

**Executor:** honest about what it did not do (Groups B/C, Android, a single sim) and about its drift. It missed the opens that end in a different assertion.

### Round 2

*— claude-opus-5-5, 2026-12-11* (reviewed `git diff HEAD~1`, commit `1c83acd5`)

**Verdict: PASS**

- **Finding 1: fixed.** The new `_tap-session.yaml` does the centred scroll and settle wait, then taps once. `_open-session` now runs it and then waits for `session-view`. All 8 flows from round 1 call `_tap-session`. The guard «no flow taps a session row itself» checks every `tapOn` of a `session-${…}` id outside `_tap-session`, not only those followed by `session-view`.
- **Finding 2: fixed.** `90-perf-stream` runs `_tap-session` and keeps its own 60 s `session-view` wait. A test pins that wait.
- **Mutations (all reverted; `git status` clean afterwards):** each of these turned its own test red, 3 fail / 84 pass together:
  - 10's tap re-inlined;
  - `centerElement` removed from `_tap-session`;
  - 90's wait set to 20 s.
- **Gate:** the 2 touched test files pass 93/93. `bun run lint` is clean (3587 files) and `bun run typecheck` is clean. E2E, Pro Max, order `56,57,35,07,08,10,14`: `GATE PASS — 7 passed, 0 failed, 0 known-bug, 0 quarantined (of 7; 589 s)`, every flow `tries 1` (run `1796966466206`). This run exercises the nested `runFlow` env (`_open-session` → `_tap-session`) and the direct `_tap-session` callers.
- **Regressions:** none found. The diff only swaps the 8 inline scroll → tap blocks for the subflow, and each flow's own assertion after the tap is unchanged. The privacy scan of the added lines is clean.
