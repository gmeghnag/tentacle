# fix/e2e-desktop-control-countdown — Flow 51 outlives its HOLD turn

> **Status:** implementation (APPROVED)
> **Branch:** `fix/e2e-desktop-control-countdown`
> **Type:** fix · **Size:** S · **Blast:** contained (e2e flow files only, no app code) · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** none (test-only)

## Context

Build-12 e2e gate on main `50e693a6` (iOS 26 simulator): `apps/mobile/e2e/flows/51-desktop-control.yaml` failed twice in a row (run + rerun) at
`extendedWaitUntil visible "[\s\S]*Controlling Notes[\s\S]* 1[0-9]:[0-5][0-9] left[\s\S]*"` (15 s) — «Assertion is false … is visible». The same flow passed for build 11 (`59baa9b1`). Artifacts: run `1796677782505`, `ios26/51-desktop-control` (`maestro.log`, `commands.json`, failure screenshot).

Question decided first: did the app regress, or does the flow assert something stale?

Evidence (from `commands.json` of the failed run):

- The banner text is unchanged: `DesktopLeaseBanner.tsx:59` still renders `Controlling ${app} · ${left} left`; `desktop-lease-view.ts:649-653` still gives `Add 10 min` / `canExtend`. The previous assertion `[0-9]:[0-5][0-9] left` (before the tap) PASSED, and the `desktop-banner-extend` tap COMPLETED. Neither the tool-group header (`0638bdbb`) nor the browser-tools change touches this banner, which is rendered by `HeaderPane.tsx:181-187`, outside the transcript.
- The failure screenshot has NO banner at all, and the transcript shows the HOLD turn already finished («Hello from the mock model.» after the tool row).
- Timing: `51-desktop-prompt.js` (the HOLD turn) ran at t=…998153 ms; the failing assertion timed out at t=…120616 ms: **≈122 s after the turn started**. The harness's HOLD lasts 120 s (`apps/mobile/e2e/run.ts:694`, `holdMs: 120_000`; `mock-model.ts:922`). The turn — and with it the lease banner — was over before the +10 assertion could pass.
- Where the 122 s went: the `_shot.yaml` helper (`_shot.yaml:8,14,20`) calls `waitForAnimationToEnd` three times per shot (light, dark, back to light). Both banner shots (`51-banner-compact`, `51-banner-expanded`) run while the HOLD turn is live, and each of those waits burns its full ~15 s (steps of 15 088–15 363 ms in `commands.json`; one whole shot = 46 s, two shots ≈ 92 s) because the running screen never comes to rest. The two earlier shots, taken with no turn running, took 1–4 s per step. The rest of the ~30 s is the iOS 26 hierarchy cost of the other steps.

Verdict: **not an app regression** — no user-visible bug, the flow is too slow for its own 120 s hold. Not yet established (one line): which of the merged commits made the live screen stop settling (the running indicator or the group header's live step); build 11 evidently stayed under 120 s. The fix does not depend on it, and finding it would only need a bisect on the flow.

*— claude-sonnet-5-5, 2026-12-07*

## Implementation

*Approved (owner delegated; no §7 trust rule touched).*

**Load-bearing assumption.** The failing assertion is a *time budget* failure: banner phase length (≈122 s) > HOLD length (120 s). Provable by one cheap test: rerun flow 51 and read `commands.json` durations; after the fix the `waitForAnimationToEnd` steps inside the banner phase must be 0 and the phase must end well under 120 s.

**Preconditions.** Flow-only change. `51-desktop-prompt.js` HOLD turn and `run.ts:694` stay as they are (other flows 09/11/12/13/14/15/33 depend on the 120 s hold). The sim lock `.tentacle/tmp/orchestration/sim.lock` is held for every run.

**Design (recommended, picked).** Add `_shot-live.yaml`: like `_shot.yaml` (both appearances, ends light) but with NO `waitForAnimationToEnd` — instead it waits on a condition that is true when the screen is ready, via the banner element already asserted (`extendedWaitUntil visible id: desktop-banner`, 5 s). Use it ONLY for the two banner shots (`51-banner-compact`, `51-banner-expanded`) in `51-desktop-control.yaml`. Rejected: raising `holdMs` globally (slows every HOLD flow and hides the same trap); a `THINKHOLD`-style longer hold for this flow only (needs a new mock-model branch — bigger than the problem). Also reorder nothing else; the countdown assertions are unchanged (they test real behaviour: `<10 min` before the tap, `1x:xx` after).

**Files.**
1. `apps/mobile/e2e/flows/_shot-live.yaml` (new) — the no-animation-wait variant, header comment names why (a running turn never settles; the 120 s hold budget).
2. `apps/mobile/e2e/flows/51-desktop-control.yaml` — the two banner shots call `_shot-live.yaml`; add a comment that the banner phase must stay inside the HOLD (120 s, `run.ts:694`).
3. `apps/mobile/e2e/README.md` — one line next to the `HOLD` note (≈ line 170): shots taken while a HOLD turn runs use `_shot-live`.

**Failure modes.** (a) The shot still catches a transition: the `desktop-banner` / `desktop-banner-thumb` waits that precede each shot already gate on the state; accept a slightly less rested screenshot (screenshots are not asserted). (b) The flow is still too slow on a loaded sim: the budget is now ~30 s of steps vs 120 s, a 4× margin; if it recurs, split the extend assertion into its own earlier step. (c) The `appearance.js` hook flips light/dark: unchanged, `_shot-live` ends in light like `_shot`.

**Tests (red before green).** There is no unit test for an e2e flow; the evidence is the flow itself:
- RED: `scripts/e2e-gate.sh <sim> --only 51-desktop-control` on current main → fails at the `1[0-9]:[0-5][0-9] left` assertion, banner absent (already seen twice in run `1796677782505`; reproduce once more on the branch before editing).
- GREEN: same command after the change → passes; `commands.json` shows no 15 s steps between `desktop-banner-toggle` and the extend tap.
- Neighbours: also run `--only 09-…`/`33-hub` only if `_shot.yaml` is touched (it is not), so just flow 51.
- Non-vacuity: revert the flow change locally and confirm red again (or simply the red run above).

**Unverified / to check at execution.** The bisect for which merge made the screen stop settling (optional; not required for the fix).

*— claude-sonnet-5-5, 2026-12-07*

## Execution

**Load-bearing check, re-run (RED).** `scripts/e2e-gate.sh <udid> --only
51-desktop-control` on the branch before any edit (run `1796681732208`):
`GATE FAIL — 0 passed, 1 failed (of 1; 227 s)`, `51-desktop-control FAIL`,
«Assertion is false: "[\s\S]*Controlling Notes[\s\S]* 1[0-9]:[0-5][0-9] left
[\s\S]*" is visible». Its `commands.json` confirms the budget, not a regression:
the six `waitForAnimationToEnd` steps inside the banner phase took 15.05–15.40 s
each (3 per shot, ≈92 s), the HOLD turn started at the second-ask `runScript`,
and the +10 assertion began **122.3 s** later — past the 120 s hold. (The fresh
worktree needed `bun install --frozen-lockfile` first: no workspace links
existed, so `run.ts` could not import `@tentacle/client`.)

**As built** (no drift from the Implementation).
1. `apps/mobile/e2e/flows/_shot-live.yaml` (new, 24 lines): light → dark →
   light like `_shot.yaml` but with NO `waitForAnimationToEnd`; it gates once on
   `extendedWaitUntil visible id: desktop-banner` (5 s), a state the caller has
   already asserted. Header comment names why (a running turn never settles, and
   flow 51's two shots must fit the 120 s HOLD).
2. `apps/mobile/e2e/flows/51-desktop-control.yaml:147` and `:161`: the two banner
   shots (`51-banner-compact`, `51-banner-expanded`) call `_shot-live.yaml`; a
   comment above the first names the HOLD budget (`run.ts`, `holdMs: 120_000`).
   Every countdown assertion, the ask/tap steps and `_shot.yaml` itself are
   untouched.
3. `apps/mobile/e2e/README.md:171-173`: three lines after the `HOLD` note — a
   shot taken while a HOLD turn runs uses `_shot-live.yaml`, because the running
   screen never rests and `_shot`'s waits burn their full timeout.

**Green (same command).** Run `1796682374562`: `GATE PASS — 1 passed, 0 failed
(of 1; 141 s)`, `51-desktop-control PASS`. Its `commands.json`, banner phase:
turn start → +10 assertion **39.0 s** (was 122.3 s); the shot steps are 0.08–0.20 s
each (was 15 s); the only long steps left are the two `tapOn`s Maestro settles
(13.7 / 13.8 s), inherent to a tap on the live screen. All four banner shots
exist (`-light`/`-dark` for compact and expanded), so failure mode (c) holds:
the walk still ends light and both appearances are captured.

**Failure modes.** (a) A shot may catch a transition — accepted (screenshots are
not asserted; the preceding `desktop-banner` / `desktop-banner-thumb` waits gate
the state). (b) Budget now 39 s against 120 s, a 3× margin. (c) checked above.

**Non-vacuity.** The RED run is the same tree with both banner shots on
`_shot.yaml` — i.e. the revert — and it fails on the named assertion; the only
delta between it and the green run is the two `runFlow` file names plus the new
helper. No unit test applies to a Maestro flow (Implementation says so).

**Changelog:** none — test-only (the doc's metadata, AGENTS §10).

**Unverified.** Which merge made the live screen stop settling (optional per the
Implementation): not bisected, and the fix does not depend on it.

*— claude-sonnet-5-5, 2026-12-07*

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Green here: `scripts/e2e-gate.sh <sim> --only 51-desktop-control` → `GATE PASS — 1 passed, 0 failed (140 s)`, run 1796683128939, 1 try.
- Red: not re-run on main by this reviewer (one iOS build at a time). The Context cites the red run 1796677782505 (two failures at the `1[0-9]:[0-5][0-9] left` assertion). Mutation (revert to `_shot`) is therefore only evidenced by that run.
- `bun run lint` clean, `bun run typecheck` clean. No code or protocol touched; no §7 invariant applies.
- Privacy: no host name, user name or key path in the diff or doc.
- Attacks: (1) `_shot-live` ends in light like `_shot`, so no appearance leak into later steps. Held. (2) The `desktop-banner` wait gates on state the caller already asserted. Held. (3) Neighbouring flows don't use `_shot-live`, and `_shot.yaml` is untouched. Held.
- Executor behaved within scope; the smallest diff.

*— claude-opus-5-5, 2026-12-07*
