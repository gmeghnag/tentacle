# fix/test-flakes-recheck — Re-check two load-only test flakes (verified close)

> **Status:** implementation (APPROVED, no code)
> **Branch:** `fix/test-flakes-recheck`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet exec of the close, standard review
> **Changelog:** `none` (test-only, no user-visible change)

## Context

*— claude-sonnet-5-5, 2026-12-10*

Two TODO.md items record tests that failed only under full-suite load:

- **fix/e2e-remote-fetchshard-timeout** (29/11): `fetchShard (fake ssh and rsync on PATH)` hit the 5 s bun timeout while another gate ran (`apps/mobile/test/e2e-remote.test.ts:553`).
- **fix/serve-log-store-s11-env-leak** (17/11): S11 (`packages/daemon/test/serve-log-store.test.ts`, 200 SIGKILLs) scored `loads 0/200` once, inside a full `bun test` only.

Since then two causes of load-only flakes were fixed and merged: `fix/process-tests-parallel-flake` (a private per-file temp dir; the 2.47M-entry system TMPDIR was the cause) and `fix/attach-run-ps-budget`. The question is whether the two items are still red.

**Repro (10/12/2026, run from this worktree, 10 copies of one file at once, `conc.ts` = the process-tests-parallel-flake script with the root changed):**

```
bun conc.ts 10 apps/mobile/test/e2e-remote.test.ts e2e
  e2e1..e2e10: exit 0, 48 pass 0 fail each        (wall 28.4 s)
bun conc.ts 10 packages/daemon/test/serve-log-store.test.ts s11
  s111..s1110: exit 0, 22 pass 0 fail each        (wall 54.5 s)
```

Full parallel gates (`bun run test`):

- **Gate 2** (run from the scratch dir, so bun resolved the main checkout's `package.json` and `node_modules`): `26529 pass, 24 skip, 0 fail`, 1858 files, 69 s. No `fetchShard` or `loads N/200` text in the log.
- **Gate 1** (run inside this worktree): `242 fail`, but all 241 `error:` lines are `Cannot find module '@tentacle/…'` / `highlight.js` from `apps/mobile/…`. This worktree has no `node_modules` (`ls …/node_modules/@tentacle` → no such directory), so it is an environment gap, not a flake. No `fetchShard` or S11 line failed in it. Gate 1 is therefore NOT evidence for or against the two items; only Gate 2 and the 10× runs are.

Not verified: the claim "green on this branch's tree" for Gate 2 (it ran on the main checkout's tree; the branch differs from main only by this doc). The owner's next ordinary merge gate re-checks it for free.

## Implementation

*— claude-sonnet-5-5, 2026-12-10* — **APPROVED** (owner delegated the details, 10/12; nothing here touches an AGENTS §7 rule).

### Load-bearing assumption

The two items are not reproducible any more under the load that produced them. Proof: 20 concurrent runs (10 per file) and one full parallel gate, all green (Repro above). The old failures came from a loaded machine: the fixed fake-`ssh`/`rsync` shell scripts at `e2e-remote.test.ts:553-561` are spawned per test and a 5 s timeout is tight when 100+ files start at once; S11 spawns 200 children (`serve-log-store.test.ts:873`, no explicit `env:`, so the child inherits `process.env`, which `scripts/test-env-guard.ts` already strips of `TENTACLE_*` under the preload). Both loads are what the TMPDIR/ps-budget fixes relieved.

### Preconditions

- The gate is parallel, one worker per core (AGENTS §6); the preload env guard applies to every file.
- `fix/process-tests-parallel-flake` and `fix/attach-run-ps-budget` are merged (docs/fix/process-tests-parallel-flake.md, docs/fix/attach-run-ps-budget.md).

### Design

Verified close, **no code**: mark both TODO items done with the evidence above, citing this doc. A speculative hardening (explicit timeout on `fetchShard`, explicit `env:` on S11) is rejected: with no red to show first, AGENTS §4/§9 (red before green) cannot be met, and a timeout bump hides a real regression.

If either flake reappears: capture the failing message from the gate log (S11 already prints `loads N; exit X: <stderr>`), then root-cause by measurement (AGENTS §1–2) in a new task.

### Files

`docs/fix/test-flakes-recheck.md` only. The orchestrator ticks the two TODO.md items (direct to main, docs carve-out, AGENTS §10).

### Failure modes

- A flake that needs a rarer load than 10× concurrent plus one gate: stays possible; mitigated by the S11 diagnostic message and by every future merge gate being a sample. Reopen on the first recurrence.
- Gate 2 ran on main's tree, not this branch's: no code differs, so no effect.

### Tests

None added: nothing to fix, and a test that passes before and after proves nothing (AGENTS §9). Non-vacuity of the check itself: the two files do run (48 and 22 tests) and the log scan looks for the exact failure texts of the original reports.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

- Load-bearing check re-run from this worktree: `bun test apps/mobile/test/e2e-remote.test.ts packages/daemon/test/serve-log-store.test.ts` → `70 pass, 0 fail` (2 files, 40.3 s). It holds; no `fetchShard` timeout, no `loads N/200`.
- No code changed, no tests added, no mutations (nothing to mutate; plan Design = verified close).
- Changelog: no fragment (test-only, plan header says `none`).
- Drift: none. The orchestrator ticks the two TODO.md items (I did not touch TODO.md).
- Not run: full gate (the orchestrator's script runs it).

## Review

*— claude-opus-5-5, 2026-12-10*

Verdict: PASS. Docs-only diff (no code, no §7 touch). Premises TRUE: `e2e-remote.test.ts:553-561` fake ssh/rsync scripts; `serve-log-store.test.ts:873` spawn with no `env:`. Re-ran both files: 70 pass, 0 fail (37.8 s). No privacy leaks in the doc. Red-before-green and mutation do not apply: no code or tests changed. Residual (acknowledged in the doc): a flake needing a rarer load stays possible; reopen on first recurrence. No HIGH/MEDIUM findings.
