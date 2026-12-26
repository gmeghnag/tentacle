# fix/final-report-golden — Golden for the final report's capabilities

> **Status:** review
> **Branch:** `fix/final-report-golden`
> **Size:** S · **Blast:** contained · **Suited:** any model; standard Review
> **Changelog:** none (test-only)

## Context

*— claude-sonnet-5-5, 2026-12-26*

`docs/feat/tentacle-devkit.md` «Review — S2a round 3» left one behaviour unpinned: the forced final report (round `"final"` of `projectHistory`, `packages/agent/src/agent.ts`) projects the history with the capabilities read at that moment (`this.capabilities()`), not the last round's snapshot (`caps`). No existing golden or the differential fuzz (it has no skills catalog) sees the difference. This task adds ONE golden, recorded on today's code; no product change.

**Repro:** none (no defect; a missing pin). Non-vacuity shown under Execution.

## Implementation

*— claude-sonnet-5-5, 2026-12-26*

### Load-bearing assumption
The final report calls `this.requestHistory(messages, this.capabilities(), turnFrom)` (`agent.ts`, `projectHistory: (round) => { if (round === "final") …`), while ordinary rounds use the round's `caps`. A toggle during the last tool is visible only to the former.

### Design / Files
- `packages/agent/test/loop-golden.test.ts`: scenario `final-report-fresh-capabilities`. Two skills (`k8s`, `damajs`) in the composed system prompt and in `skillListing`; `maxIterations: 1`; the `echo` tool, while running, calls `agent.setCapabilities({ …NO_CAPABILITIES, disabledSkills: ["k8s"] })`; the model then answers the forced final report.
- `packages/agent/test/fixtures/loop-golden/final-report-fresh-capabilities.json`: the recorded trace.

### Pinned behaviour
Request 1 (the round, built before the toggle): system message lists `k8s` and `damajs`. Request 2 (the final report): system message lists only `damajs`, i.e. projected with the capabilities in force at the report.

### Failure modes / Tests
Only this property; the stored history is untouched (the messages snapshot in the golden shows the original system message).

## Execution

*— claude-sonnet-5-5, 2026-12-26*

1. Added the scenario; recorded with `LOOP_GOLDEN_WRITE=1` on unmodified `agent.ts`. Fixture check: request 1's system contains `k8s`, request 2's does not.
2. `bun test packages/agent/test/loop-golden.test.ts`: 51 pass.
3. Mutation: `this.capabilities()` → `caps` in the `"final"` branch → exactly this golden fails (50 pass / 1 fail); reverted (`git checkout`).
4. Worktree had no `node_modules`: ran `bun install --frozen-lockfile --filter '!@tentacle/mobile'` (no tracked change).
5. Gate (this worktree installed with the CI filter, so `apps/mobile` has no dependencies): `bun run lint` clean (4115 files, after `biome --write` on the fixture); `tsc -p apps/relay` and `apps/apps-host` clean; root `tsc` and `bun run test` fail ONLY in `apps/mobile` files / env typings (36 TS errors, 294 test fails — missing `@noble/hashes`, `highlight.js`, `@tentacle/*` resolution from `apps/mobile`; none in `loop-golden`). The golden file: 51/51 pass. Full green with the mobile deps installed is unverified here; verify with a full `bun install` + `bun run check`.

## Review

*— pending*
