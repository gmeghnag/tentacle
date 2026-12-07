# fix/e2e-group-row-flows — Three mobile e2e flows still expect the pre-groups transcript

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `fix/e2e-group-row-flows`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** none (e2e flows only, no app or user-visible change)

## Context

*— claude-sonnet-5-5, 2026-12-07*

Build 11 is blocked by three mobile e2e flows that fail on main every time (full gate and a single rerun each, 07/12 night, iOS 26 sim 0B43D716): `08b-permission-deny`, `08c-permission-reply`, `29-tool-rows`. `docs/feat/mobile-text-size.md:169-171` records the 08b/08c failure as pre-existing and reproduced at `e09156a2^`, so the tool-groups change caused it, not text size.

**Observed (maestro logs, run 1796611242162, 07/12):**
- 08b/08c: `Element not found: Id matching regex: group-group:.*` — the flow taps a group row after the turn ends.
- 29-tool-rows: `Assertion is false: id: tool-mocked-.*-error is not visible` (`ios26/29-tool-rows/maestro.log:3`) — while `thinking-footer` is up, the flow asserts no error step is on screen.

**Diagnosis (static, evidence for the executor to confirm by repro).** All three come from one rule: a failed or denied call is never folded into a group, it is drawn alone.
- `apps/mobile/src/tool-steps.ts:465-471` — `groupInputOf` sets `solo: true` for `status === "error" | "denied"` (comment cites `tui-group-step-preview`).
- Core's group rule treats solo as a run boundary; the same invariant is already pinned by flow 53 (`53-tool-group.yaml`: "The failed call is never folded: its own step stays" → `assertVisible tool-mocked-.*-error` while closed) and by `docs/feat/tool-group.md:400,433`.
- 08b: the lone `fs_edit` is refused → status `error` → solo → no group row exists; its step `tool-<id>-error` is already on screen. 08c: refused with words → `denied` → solo → same, `tool-<id>-denied`.
- 29: round 1's failing shell and round 2's unknown MCP tool are `error` → solo → their steps stay on screen under the footer. Only the ok steps fold (the `-ok` assertion is still right).

So the **flows are stale; the app is correct**: the row the user needs (the failed/denied step) is shown, and it is shown *more* directly (no extra tap). Making the failed step hide inside a group would contradict flow 53 and tool-group.md.

**Repro (executor, before any edit):** from the repo root, `scripts/e2e-gate.sh <sim> --only 08b-permission-deny`, then `--only 08c-permission-reply`, `--only 29-tool-rows`; paste each failing line here. Not run by the planner (no simulator access in the planning session).

## Implementation

*— claude-sonnet-5-5, 2026-12-07*

**APPROVED** (owner delegated the details; no AGENTS §7 trust rule is touched: flows only).

### Load-bearing assumption

A failed/denied call is drawn as its own step, outside any group row — `apps/mobile/src/tool-steps.ts:465-471`. If the repro shows instead that the step is NOT visible (offscreen or not rendered), the app regressed and this plan stops and is rewritten.

### Preconditions

- 53-tool-group is the reference for the current UI and must stay green (`53-tool-group.yaml`, closed-state `assertVisible tool-mocked-.*-error`).
- Row testIDs: group `group-${groupKey}` (`TranscriptRow.tsx:811`), `groupKey = group:<first key>` (`tool-steps.ts:558`); step ids `tool-<callId>-<status>` as used by the flows today.
- Flows `08b-denied-file.js` / `08c-reply.js` (daemon file and model-request checks) are unaffected: they assert the real effects, not the rows.

### Design

Update each flow to the intended UI, keeping the behaviour it exists for:

- **08b** (`08b-permission-deny.yaml`): delete the `tapOn group-group:.*` step and its stale comment; keep `assertVisible tool-${callId}-error` (the row says the call errored). Add `assertNotVisible id: "group-group:.*"` to pin that a refused call is drawn alone, so the flow can't pass on a folded row. The deny itself (`perm-reject_once`) and the daemon-file proof stay.
- **08c** (`08c-permission-reply.yaml`): same: drop the group tap, keep `assertVisible tool-${callId}-denied`, add the `assertNotVisible group-group:.*`; the reply path and `08c-reply.js` stay.
- **29** (`29-tool-rows.yaml`): at the footer moment, keep `assertNotVisible tool-mocked-.*-ok` (finished ok steps folded away) and replace `assertNotVisible tool-mocked-.*-error` by `assertVisible tool-mocked-.*-error` (a failed step is never folded); fix the comment. The rest (closed group tap, ok step open + output, error step open + output) is unchanged; only adjust if the repro shows a second red.

Rejected: changing the app so a lone failed call folds (contradicts 53 and tool-group.md); deleting the assertions (would weaken the flows).

#### Orchestrator decisions

1. Flows updated, app untouched — recommended, picked (the app follows the documented rule).
2. Add the `assertNotVisible group-group:.*` to 08b/08c — picked: it makes the flows pin the new rule, not merely stop failing.

### Files

- `apps/mobile/e2e/flows/08b-permission-deny.yaml`
- `apps/mobile/e2e/flows/08c-permission-reply.yaml`
- `apps/mobile/e2e/flows/29-tool-rows.yaml`

### Failure modes

- The step is offscreen in 29 at the footer moment (the assertVisible is false): then scroll to it or assert after `turn-idle`; the executor decides on the repro, not by loosening to nothing.
- 29 has two groups (round 1's ok shell, round 2's read): the unanchored `tapOn group-group:.*` opens the first; if the second red is there, anchor with `index`.
- Ids are regexes and the mock mints call ids run-wide: keep the `.*` forms; 08b/08c use `${output.callId}` as before.
- Flaky simulator: a flow failing once is not evidence; the two-run rule is a single rerun, as in the 07/12 gate.

### Tests

The flows are the tests. Red: the three flows fail alone on current `main` (log lines above). Green: the three pass alone after the edit, and `53-tool-group` still passes (`--only 53-tool-group`). Non-vacuity: temporarily make `groupInputOf` fold failed calls (drop the `error`/`denied` clauses) and confirm 08b/08c's `assertNotVisible group-group:.*` and 29's `assertVisible -error` fail, then revert. Finally a full gate run for the three plus 08 and 53 neighbours.

## Execution

*— claude-sonnet-5-5, 2026-12-07*

- Setup: the worktree had no `node_modules`; ran `bun install --frozen-lockfile` (no lockfile change) so the gate could start.
- **Red (unedited flows, this branch = main + docs):** `--only 08b-permission-deny` → `GATE FAIL`, `Element not found: Id matching regex: group-group:.*, Index: -1`; `--only 08c-permission-reply` → `GATE FAIL`, same line; `--only 29-tool-rows` → `GATE FAIL`, `Assertion is false: id: tool-mocked-.*-error is not visible`. Load-bearing assumption holds: the failed/denied step is not folded, the flows fail only on the missing group row / the stale not-visible assertion.
- **Edits (flows only, as in Design):** 08b/08c drop the group tap and add `assertNotVisible group-group:.*` before the `-error` / `-denied` assertion; 29 turns the footer-moment `assertNotVisible -error` into `assertVisible -error` and fixes the comment. No second red appeared in 29.
- **Green:** `--only` 08b, 08c, 29-tool-rows, 53-tool-group → each `GATE PASS — 1 passed`.
- **Mutation:** dropped the `error`/`denied` clauses in `groupInputOf` (`tool-steps.ts:465-471`): 08b → `GATE FAIL`, 29 → `GATE FAIL`. Reverted (`git status`: only the three flows changed). 08c not mutation-run separately (it shares the 08b assertion; skipped to save a build slot).
- Changelog: none (e2e only, per the doc). Drift: none.
- Not run: the full gate and neighbour 08 (the orchestrator's script does it).

## Review

*— (reviewer)*

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate: full `scripts/e2e-gate.sh` run reached 30-artifact-escape before the 1 h background limit killed it: 38 flows ✓, 0 ✗, including 08b, 08c, 29-tool-rows. 53-tool-group not reached in my run (executor's `--only` pass is unverified by me). `bun run lint` clean; no TS touched, typecheck not rerun.
- Red on base: not re-run by me; the Execution's red lines match the Context's maestro logs.
- Mutation: not re-run (executor's `groupInputOf` mutation recorded; 08c not mutated, same assertion as 08b).
- Attacks: privacy scan of the diff (no IP/user/host/path: clean); `assertNotVisible group-group:.*` in 08b/08c could hide a group from an earlier step: earlier steps in the flows only tap sheets, no tool group; scope is only flows (app untouched).

*— claude-opus-5-5, 2026-12-07*
