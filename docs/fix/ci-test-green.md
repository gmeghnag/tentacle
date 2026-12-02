# fix/ci-test-green — GitHub `test` workflow green again

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated 02/12)
> **Branch:** `fix/ci-test-green`
> **Size:** S · **Blast:** contained · **Suited:** any (test/script-only; standard in-context Review)
> **Changelog:** none (CI/test only)

## Context

*— claude-sonnet-5-5, 2026-12-02*

The `test` workflow (`.github/workflows/test.yml`) has been red on main since ≥ 30/11 (last 5 runs, e.g. run 46836484967 on v0.12.0), while local `bun run check` is green (24077 pass / 0 fail). Owner 02/12 09:30 «ok test green»: make CI green **without weakening any test**.

Failures reported for that run:

1. **windows → «Probe and build-outfile tests»** (`test.yml:82-85`): probe `realpath` FAILS. `realpathSync(dir)` returns the 8.3 short path `C:\Users\RUNNER~1\AppData\Local\Temp\…`, `realpathSync.native(dir)` returns `C:\Users\runneradmin\…`. Fails two tests: «PROBES … every probe that applies to this platform PASSes for real» and «`bun scripts/windows-probe.ts` … exits 0 here» (both in `scripts/test/windows-probe.test.ts`). The step before it (`bun scripts/windows-probe.ts`, `test.yml:74-77`) runs the same probe, so it is red for the same reason.
2. **linux → «Check»**: `T5/D4 the other places' rows > a bad word is the usage line, and nothing moves` (`packages/tui/test/detach-app.test.tsx:323`) and `D3: /quit reaches the runtime through the REAL startTui > a typed /quit calls closeOnQuit …` (`packages/tui/test/start-tui-quit-close.test.tsx:112`) fail on `toBeGreaterThan` — a fixed sleep followed by a "something was painted" assertion, on a slower runner.

Other jobs of `test`: only `linux` and `windows` exist. The windows job also has *Install* and *Typecheck* steps and a *binary-outfile* test file (`scripts/test/binary-outfile.test.ts`) that run in the same step as the probe tests; the log I could read for this plan names only the two probe tests, so I expect those green already (Execution must confirm from the post-merge run, not assume).

**Evidence limits (honest):** `gh run view --log-failed` was not runnable from the planner's sandbox, so the CI log text above is the task brief's quote, not re-read by me. The Windows test PC (memory `windows-test-pc`) was not used by the planner. Both are in Tests/Execution as the executor's red step.

**Repro:**
- Linux: `bun test packages/tui/test/detach-app.test.tsx packages/tui/test/start-tui-quit-close.test.tsx` is green locally (fast machine) — the executor makes it red by slowing the machine (e.g. `taskpolicy`-free approach: run the two files while 8 busy-loops saturate the cores: `for i in 1 2 3 4 5 6 7 8; do (while :; do :; done) & done`, kill after) and pastes the failing output in Execution.
- Windows: on the test PC, `set TEMP=C:\Users\RUNNER~1\AppData\Local\Temp` style short-name TEMP (create the 8.3 alias with a long-named user dir; `dir /x` shows it) then `bun scripts/windows-probe.ts` → `FAIL realpath`; paste in Execution.

## Implementation

*— claude-sonnet-5-5, 2026-12-02*

### Load-bearing assumption

(a) For the probe: `scripts/windows-probe.ts:205-214` compares `realpathSync(dir)` with `realpathSync.native(dir)` where `dir` comes from `tempDir` (`scripts/windows-probe.ts:108-111`, `mkdtempSync(join(tmpdir(), …))`) — i.e. whatever spelling `os.tmpdir()` yields. On a GitHub Windows runner `TEMP` is the short `RUNNER~1` spelling, so the *input* is non-canonical. Node's JS `realpathSync` does not expand 8.3 short names; `.native` (GetFinalPathNameByHandle) does. So the failure is the fixture (a non-canonical base), not a disagreement on a canonical path. (b) For the TUI tests: the failing assertions are the only two non-polled "painted already" checks after a fixed `delay` (`start-tui-quit-close.test.tsx:~125` `delay(120)` then `frames.length > 0`; `detach-app.test.tsx:337` `rows(lastFrame()).length > 0` taken after `unmount()`).

### Preconditions

- The product mixes both flavours: `realpathSync.native` at `packages/cli/src/engine-runtime.ts:167`, plain `realpathSync` at `packages/cli/src/config-run.ts:121`, `packages/cli/src/hooks-trust.ts:244`, `packages/agent/src/tool-output.ts:177` (and async `realpath` in `packages/agent/src/harness/permissions.ts:146-164`, `session-store.ts:170-179`). So on a short-name TEMP the same directory has two spellings in the product — a *real* latent inconsistency, but a different task (see Decisions).
- Polling helpers exist: `until` / `untilAsync` in `packages/client/test/support/fakes.ts:107-140` (throwing timeout, AGENTS §9).
- No AGENTS §7 trust rule is touched: test files + one script, no product code, no protocol/persistence change.

### Design

**Orchestrator decisions (recommended option picked; owner delegated):**

- **D1 (probe) — canonicalise the fixture, keep the assertion.** `tempDir` in `scripts/windows-probe.ts` builds its base from `realpathSync.native(tmpdir())` (long, canonical spelling; on POSIX it is a no-op beyond macOS `/var`→`/private/var`, which is what the probe already prints at `docs/feat/windows-ci.md:374`). The `realpath` probe still demands `realpathSync(dir)` ≡ `realpathSync.native(dir)` — unchanged strictness; it now tests "agree on a canonical path", which is the question the probe was written to answer (`docs/feat/windows-ci.md:162`). Rejected: loosening the comparison (weakens), or skipping on short TEMP (hides a finding).
- **D2 (the finding) — the short-name divergence is recorded, not fixed here.** The probe's failure is a true Windows fact the product has not been designed for. Fixing it means choosing one canonicaliser across call sites above (some feed trust/permission comparisons: `hooks-trust.ts`, `permissions.ts`) — cross-module, near trust identity, so NOT smuggled into a CI fix. Follow-up proposed for TODO (owner approves per `todo-ask-first`): *fix/windows-short-name-paths*. To keep the fact pinned meanwhile, add to the probe's detail line on win32 whether `realpathSync(tmpdir())` differs from `.native(tmpdir())` (informational, printed in the PASS detail, never fails).
- **D3 (TUI) — poll the asserted condition.** Replace the fixed-sleep + immediate assertion with `await until(() => …)`; keep every existing assertion and mutation note.
  - `start-tui-quit-close.test.tsx`: after `startTui(...)`, `await until(() => terminal.stdout.frames.length > 0, 5_000)` instead of `delay(120)` then assert; also `type()` stays (it is a keystroke settle, followed by `untilExit`'s throwing race).
  - `detach-app.test.tsx:323-338`: read `rows(r.app.lastFrame())` **before** `unmount()` via `until(() => rows(r.app.lastFrame()).length > 0)`, then unmount. Likewise replace the preceding `delay(40)` + `type(...,60)` + `frame(...)` check with `until(() => frame(r.app).includes("Usage: /detach · /detach cancel"))` so the usage-line assertion itself cannot race. The same fixed-sleep shape appears in sibling tests of the file (`delay(40)` / `delay(120)`); fix only those asserted conditions that read a frame right after a sleep in the two failing tests plus any in the same file the slowed run turns red (red-driven, not a sweep).
- **Import of `until`**: relative import from `../../client/test/support/fakes.ts` (test-only cross-package path). If `tsc`/biome object, add `packages/tui/test/support/until.ts` re-implementing the 6-line poll instead — executor's call, same behaviour.

### Files

1. `scripts/windows-probe.ts` — `tempDir` base via `.native`; informational short-name note in the `realpath` detail.
2. `packages/tui/test/detach-app.test.tsx` — polled assertions in the `T5/D4` bad-word test (+ any other test the slowed run turns red).
3. `packages/tui/test/start-tui-quit-close.test.tsx` — polled "painted" assertion.
4. (If needed) `packages/tui/test/support/until.ts`.
5. `docs/feat/windows-ci.md` — one line under the `realpath` row (D1: the fixture is canonicalised; short-name TEMP is why) — doc rides this branch.

### Failure modes

- Poll never satisfied (genuine bug): `until` THROWS with the predicate text after its timeout — red, not a hang.
- D1 hides a short-name bug in the product: mitigated by the informational note + the follow-up proposal; the probe's job (document native Windows behaviour) is kept, the *test fixture* just stops being the culprit.
- D1 on POSIX: `.native(tmpdir())` on macOS resolves `/var`→`/private/var`; `realpathSync` of a dir below it agrees — no regression (already the printed PASS detail).
- Slow runner makes the `until` timeout too tight: use 5 s (same as `untilExit`), far above the observed gap.
- Windows `windows-latest` can still fail for a reason not in the quoted log (e.g. binary-outfile): no allow-failure is added; Execution lists the post-merge result honestly.

### Tests

- **Red-before-green, TUI**: with the cores saturated (see Repro) the two named tests fail on current code with `toBeGreaterThan` (pasted in Execution); after D3 they pass under the same load, ×N reruns. Non-vacuity by mutation: make `startTui` paint nothing (e.g. temporarily skip the first render) → the new `until` must throw its timeout error, not pass.
- **Red-before-green, probe**: on the Windows test PC with a short-name TEMP, `bun scripts/windows-probe.ts` → `FAIL realpath` before, `PASS realpath` after; plus `bun test scripts/test/windows-probe.test.ts scripts/test/binary-outfile.test.ts` green. Non-vacuity: temporarily make the probe compare against a different dir → must FAIL. If the PC is unreachable, the executor says so and the claim stays "expected, unverified until the post-merge Windows run".
- Local gate: `bun run check`, lint baseline 0/0 (§6); changed files `biome check --write`.

## Execution

*— (executor fills)*

Expected green after the orchestrator runs the workflow on the merged result: **linux / Check** and **windows / Probe native Windows behaviour** and **windows / Probe and build-outfile tests** (plus Install, Typecheck, which were not reported red). Not verifiable from a laptop; the Windows result is only proven by that run.

## Review

*— (reviewer fills)*
