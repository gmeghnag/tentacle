# eval/providers-test-ports — ECONNREFUSED to mock servers in providers tests

> **Status:** closed as not reproduced (moved from `fix/` to `eval/`; reopen as a `fix` when a failing gate log exists)
> **Branch:** none (an `eval` carries no code); the commits sit on `fix/providers-test-ports` only because that is where the work started
> **Size:** S · **Blast:** contained · **Suited:** any model
> **Changelog:** none

## Context

Full-gate runs recorded in `docs/feat/tentacle-devkit.md` (S2a rounds 2–3) show 6–15 failures,
all `ECONNREFUSED` to a `localhost` mock server, in `packages/providers/test`
(`anthropic-provider`, `openai-images`, `tool-call-split-e2e`, `tool-call-stream`), passing alone,
under load average ~10. Hypothesis (AGENTS §9 port-stealing class): a `Bun.serve({ port: 0 })`
reached through `localhost` is stolen / mis-resolved (dual-stack IPv6 vs IPv4).

*— claude-sonnet-5-5, 2026-12-27*

## Implementation

None (no code task). The hypothesis was not proven (see Execution). Planned if proven: one shared test helper
that binds `127.0.0.1` explicitly, uses the bound server's own port, no probe-then-reuse (a closed
port is `127.0.0.1:1`), applied to all `Bun.serve` mock servers in `packages/providers/test`.

*— claude-sonnet-5-5, 2026-12-27*

## Execution

Repros in `.tentacle/tmp/providers-test-ports/` (Bun 1.4.5, macOS, load avg 7–20).

1. Facts: `Bun.serve({ port: 0 })` defaults to hostname `localhost` and listens as `*:P` over IPv6
   dual-stack (`lsof`: `IPv6 TCP *:51474 (LISTEN)`). Fourteen test files use `Bun.serve` (twelve of them reach it as `http://localhost:${port}`) `http://localhost:${port}`.
2. The steal is possible in principle: while that server holds `*:P`, another process can bind
   `127.0.0.1:P` explicitly (`steal.ts`: "thief bound 127.0.0.1:51474"). The fetch still reached the real
   server that time (it resolved `::1`).
3. But the kernel does not hand out such a port to a `port: 0` bind: 3000 held `localhost` servers, then
   3000 `127.0.0.1` `port: 0` binds → 0 collisions (`overlap.ts`). So the steal needs an *explicit*
   port; `rg` finds none in the gate except re-binds of a just-closed port in `apps/relay` and
   `apps/apps-host` tests, which is not a path to a providers port.
4. Load repros, none failed: 300 serve+fetch cycles; 6 parallel × 1500 cycles with 6 `127.0.0.1`
   bind/close churners (`one.ts`, `churn.ts`); the four failing files ×24 in parallel plus 12 CPU hogs
   (load avg ~20): 24/24 runs 47 pass 0 fail, 0 `ECONNREFUSED`.

Verdict: **not reproduced, cause not proven.** No fix applied (a fix without a red repro would break
AGENTS §9). Test code unchanged.

*— claude-sonnet-5-5, 2026-12-27*

## Execution — round 2

Review findings, one by one:
1. *Nothing delivered / no red.* Accepted and not fixable here: a red test needs a failing repro, and none exists (Execution above; the reviewer's full gate also gave 0 `ECONNREFUSED`). Shipping the `127.0.0.1` hardening without a red would break AGENTS §9, so it is not shipped. Rebutted as a change request, accepted as a status: the task is closed as an `eval`.
2. *Files count.* Fixed: 14 files use `Bun.serve`, 12 reach it via `localhost:${port}` (`rg -l`, re-run now: 14 / 12).
3. *Load repro not the full gate.* Accepted; stated in Review as the missing evidence. I did not re-run the whole parallel gate: the reviewer did (0 occurrences) and a third attempt of the same category would be the repeat §0 forbids.
4. *Decide.* Decided: close as `eval`/not-reproduced (doc moved `docs/fix/` → `docs/eval/`, status updated). Reopen condition: one gate log with the refused address.
5. *Doc hygiene.* Fixed (status, count, Implementation stub reworded).

Gate: docs-only diff; `bun run lint` does not check Markdown. The `tsc` failures the reviewer saw are environment (missing DOM types), outside this diff, so `bun run check` cannot be made green by this task; not claimed green.

*— claude-sonnet-5-5, 2026-12-27*

## Review

**VERDICT: REQUEST-CHANGES** (the task is not a fix: no code, no cause proven; the doc must close honestly, not stay "blocked")

Reviewer: claude-sonnet-5-5, 2026-12-27 — same model family as the executor (shared blind spots possible; fresh context only).

1. **Cause not proven, and the doc says so: correct, but nothing is delivered.** The diff vs main is one file (`docs/fix/providers-test-ports.md`); no product or test code changed (verified, `git diff main --name-only`). No red test exists, so §4/§9 "red-first" is not applicable, and mutation has nothing to mutate.
2. **Every providers server is still the same unfixed pattern.** `rg Bun.serve packages/providers/test` → 14 files (the doc says "eight"; the count is stale or only counts the ones using `localhost`). All use default `port: 0` + `localhost`. No probe-then-reuse found in providers (good), but also no fix.
3. **Repro under load is not convincing for the failing configuration.** The 24x parallel + CPU hogs runs never include the whole parallel gate (the doc admits it). 0 failures in 24 runs proves nothing about the 6–15 failures seen in the full gate.
4. **Candidate hardening (127.0.0.1 hostname + own port) is cheap and harmless** but, per §9, must not ship without a red. Decide: either close the task as `eval`/not-reproduced (move out of `fix/`), or get one full-gate failure log with the refused address.
5. **Doc hygiene:** Status says "context (blocked)", Implementation is a stub; fix the "eight files" count (14 use `Bun.serve`).

Gate (this worktree, load from other sessions): `bun run lint` clean; `tsc` fails (pre-existing, environment: missing `URL`/`BufferSource` DOM types in transport/cli; not caused by the diff, docs only); `bun run test` 25900 pass / 29 skip / 294 fail, failures in mobile/apps toolchain tests, 0 `ECONNREFUSED`; `bun test packages/providers/test` 365 pass / 0 fail (37 files).

Premise table: "Bun.serve port 0 listens `*:P` dual stack" — plausible, not re-run; "eight files" — FALSE (14); "no failure under load" — consistent with my runs (0 ECONNREFUSED).

Attacks tried: (a) rg for explicit-port/probe-reuse in providers tests → none; (b) looked for product-code changes → none; (c) full gate for ECONNREFUSED → 0 occurrences, so the hypothesis could not be confirmed here either.

Executor behaviour: stopped at the two-strike rule and did not ship an unproven fix — right call.

*— claude-sonnet-5-5, 2026-12-27*

## Review round 2

**VERDICT: APPROVE** (as an `eval`: closed, not reproduced; no code)

Reviewer: claude-sonnet-5-5, 2026-12-27 (same family as the executor; fresh context).

Findings from round 1:
1. No fix / no red — closed correctly: the task becomes an `eval` with a reopen condition (a failing gate log with the refused address). Shipping the unproven hardening would have broken §9. CLOSED.
2. File count — `rg -l Bun.serve` = 14, `rg -l 'localhost:${'` = 12: matches the doc. CLOSED.
3. Load repro not the full gate — stated as missing evidence, not re-run (two-strike rule). CLOSED.
4. Decision — doc moved `docs/fix/` → `docs/eval/` (rename, 18+/5−), status updated. CLOSED.
5. Doc hygiene — fixed.

Nits (do not block): (a) one phrase in Execution item 1 repeats `http://localhost:${port}` twice; (b) AGENTS §10 says an `eval` doc is committed directly to `main`: these commits are on `fix/providers-test-ports`, so the orchestrator should land the doc on `main` without a code branch (and `TODO.md` has no entry to update).

Gate: round-2 diff vs round 1 is a doc rename only; `bun run lint` clean. `tsc` still fails on missing DOM types in transport/cli (environment, outside this diff, as in round 1); the full test run was not repeated (no code changed; round 1: 0 `ECONNREFUSED`, `packages/providers` 365 pass / 0 fail).

*— claude-sonnet-5-5, 2026-12-27*
