# fix/ci-test-green — GitHub `test` workflow green again

> **Status:** Execution round 1 + **fix round 1** done (Review round 1's HIGH and
> MEDIUM both fixed, plus the 2 further tests that shared the MEDIUM's cause);
> **Round 2 still proposed, needs approval** (the failing set was 31 tests, not
> the 2 this plan listed)
> **Branch:** `fix/ci-test-green`
> **Size:** S · **Blast:** contained · **Suited:** any (test/script-only; standard in-context Review)
> **Changelog:** `changelog.d/ci-test-green.fixed.md` (as built; the plan said none — executor brief mandates one)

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

> **Correction (fix round 1, Review round 1 MEDIUM):** (b) below was WRONG — the
> two TUI failures were never contention. `CI` blanks the last frame: Ink's
> `unmount()` ends by writing `lastOutput + "\n"` and `debug` mode never sets
> `lastOutput`, so a frame read after an unmount is the literal `"\n"`; and
> while mounted, a non-debug Ink under `CI` writes no dynamic frame at all. See
> Execution (b) for the corrected cause and Fix round 1 for the fixes.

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
6. *(as built)* `packages/agent/test/harness-worktree.test.ts` — a machine-specific
   absolute fixture path, 9 red tests on the runner; see Execution 4.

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

*— deepseek-v4.1-flash (executor), 2026-12-02*

### Load-bearing check, re-run first (it changed the picture)

`gh run view 46836484967 --log-failed` **was** reachable from the executor
sandbox, so the plan's quoted evidence was replaced by the real log (kept for
grepping at `.tentacle/tmp/ci-test-green/run.log`). It says **24043 pass /
31 fail**, naming 31 distinct tests — not the 2 the Context lists.

**(a) Windows probe — assumption CONFIRMED, verbatim from the run:**

```text
FAIL realpath — realpathSync C:\Users\RUNNER~1\AppData\Local\Temp\tentacle-probe-realpath-qLaQIR
             !== realpathSync.native C:\Users\runneradmin\AppData\Local\Temp\tentacle-probe-realpath-qLaQIR
```

`TEMP` is the short spelling; JS `realpathSync` keeps it, `.native` expands it —
the fixture, not the two APIs, was the difference.

**(b) TUI — assumption CONFIRMED, on the assertion of the property:**

```text
detach-app.test.tsx:333      expect(rows(r.app.lastFrame()).length).toBeGreaterThan(0)  → Received: 0
start-tui-quit-close.tsx:127 expect(terminal.stdout.frames.length).toBeGreaterThan(0)  → Received: 0
```

**Red-before-green, honestly:** CPU saturation did **not** reproduce it locally —
10 then 40 busy loops on 14 cores, 3 runs, all green; copies of both files with
the sleeps set to 0 were green too. The plan's Repro (saturate the cores) is
**not a reliable red producer on this machine** — recorded, not attempted a third
time (AGENTS §0).

**Corrected (fix round 1) — not contention, `CI` itself.** With `CI=true` and no
load at all, both assertions fail deterministically here, and on `main`'s copy of
`detach-app.test.tsx` (frame read AFTER `unmount()`) the reviewer measured
`Expected: > 0  Received: 0` in 139 ms. Ink under `CI`: while mounted, `onRender`
writes nothing dynamic (`ink.js` `onRender`, the `isInCi` branch stores
`lastOutput` and returns); `unmount()` writes `lastOutput + "\n"`, and the
`debug: true` branch `ink-testing-library` renders in never sets `lastOutput` — so
the last write of a run is `"\n"`. Reading the frame before `unmount()` (item 3)
is the fix; the paint is still asserted.

### What changed (as built, in order)

1. **D1 — `scripts/windows-probe.ts`.** `tempDir` builds under
   `realpathSync.native(tmpdir())` (canonical base, comment cites D1). New
   `tmpdirSpelling()` after `probeRealpath` appends the D2 note to the PASS
   detail on win32 only (`· tmpdir … is canonical` / `· tmpdir … is a SHORT NAME
   (8.3); .native gives …`); it never fails. `bun scripts/windows-probe.ts` →
   exit 0, `PASS realpath — realpathSync and .native agree: /private/var/…` (no
   suffix off win32). POSIX no-regression, measured before the change:
   `/var/folders/…` → both APIs `/private/var/folders/…`, equal; equal again for
   a dir built under either base. `bun test scripts/test/windows-probe.test.ts
   scripts/test/binary-outfile.test.ts` → 24 pass / 0 fail.
2. **D3 — `packages/tui/test/start-tui-quit-close.test.tsx`.** `delay(120)` +
   `frames.length > 0` → `await until(() => terminal.stdout.frames.length > 0,
   3_000)`, the assertion kept after it. `until` imported from
   `../../client/test/support/fakes.ts` (the plan's preferred import; precedent
   `apps/mobile/test/session-open-empty.test.ts:15`).
3. **D3 — `packages/tui/test/detach-app.test.tsx`** (`a bad word`). `delay(40)` →
   `until(idle composer painted)`; then a 20 ms keystroke settle, `type(…, 0)`,
   then `until(usage line)`; the rows are read **before** `unmount()`, and
   `toBeGreaterThan(0)` is kept. (The read-before-unmount is the real fix — a
   `CI` run's `lastFrame()` is the `"\n"` its `unmount` wrote; the poll is what
   makes the *usage line* itself race-free. See the correction above.) Drift, proven: the mount poll alone is not
   enough to type safely — "the frame is painted" ≠ "Ink's `useInput` has
   subscribed"; with no settle the typed line was dropped and the test hit Bun's
   5 s test timeout (`[5000.07ms]`), so the poll is followed by the same 20 ms
   settle `type()` always did.
4. **Drift — `packages/agent/test/harness-worktree.test.ts:13`** (4th file,
   outside the plan's Files list). `ROOT` was the machine-specific absolute path
   `/Users/gmeghnag/tentacle/…`, so on the runner `beforeEach` died with
   `EACCES: permission denied, mkdir '/Users'` and **all 9** tests of the file
   went red. Now `join(tmpdir(), "tentacle-subagent-harness-runners")` → 9 pass.
   The plan's own shape of bug (a fixture, not a behaviour) and one line, so made
   here rather than deferred.

Deviations, all recorded: (i) 3 000 ms poll timeouts instead of 5 000 — Bun's
default per-test timeout is 5 000 ms (`bunfig.toml` sets none), so a 5 s `until`
could never report its own timeout; (ii) the 20 ms keystroke settle (3);
(iii) the 4th file (4); (iv) `changelog.d/ci-test-green.fixed.md` written although
the metadata says "Changelog: none" — the executor brief mandates one fragment.

### Mutation checks (non-vacuity, §9) — all four RED, then reverted

```text
MUT 1  start-tui-quit-close: FakeStdout records no frames
  error: until: timed out after 3000 ms waiting for () => terminal.stdout.frames.length > 0
  (fail) … a typed `/quit` calls `closeOnQuit` …  [3002.23ms]
MUT 2  detach-app: frame() returns ""
  error: until: timed out after 3000 ms waiting for () => frame(r.app).includes("Type a task or /command")
MUT 3  detach-app: rows() sees no rows
  error: expect(received).toBeGreaterThan(expected)  Expected: > 0  Received: 0
MUT 4  windows-probe: the native side compares tmpdir() instead of dir
  FAIL realpath — realpathSync /private/var/…/tentacle-probe-realpath-ylk9MC !== realpathSync.native /private/var/…
```

(Mutations 1–3 are "the paint never happened" mutations on the harness: an
App-renders-null mutation fails earlier assertions and proves nothing extra about
the poll.) Tree restored; `git status --short` shows only the 4 intended files.

### Narrow runs

`bun test packages/tui/test/detach-app.test.tsx
packages/tui/test/start-tui-quit-close.test.tsx` → 10 pass, ×3 runs;
`+ packages/agent/test/harness-worktree.test.ts
scripts/test/windows-probe.test.ts` → 38 pass / 0 fail.
`bunx biome check <the 4 files>` → clean. Full gate: the orchestrator's.

### NOT done here — 21 red tests that need a plan, not a guess

31 fails, 10 fixed by round 1. **Re-triaged under `CI=true` in fix round 1**
(see its table): 9 of the 21 reproduce on a laptop with `CI` set, 7 of those for
`CI`'s own frame behaviour (2 already fixed there), and 12 are runner-specific.
Round 1's copy, for the ones still open:

| file / test | log evidence |
|---|---|
| `apps/relay/test/server-backpressure.test.ts` (3) | `timed out waiting for a client-share close` (10 087 ms); `bytes 2785804 < 1048576` red — buffering over CAP on the runner, not obviously a sleep |
| `packages/cli/test/ps-cmd.test.ts` (3) | `expect(text).toContain("1 · pid 95199")` — no presence pid/tty on a CI runner |
| `row-diff` / `synchronized-output` renderer tests (4) | frame-level, 700–1350 ms each, all under 4× parallel |
| `SessionPickerApp` (1), markdown light-table colours (2) | `Received: "\u001b[38;2;140;140;140m…"` vs expected basic SGR — a colour-level difference in CI |
| `/quit` mid-turn (daemon-hosted + hook) (2) | `Expected to contain: "Stopping the turn so it is saved"` |
| `voice status`, `socketDialer`, `readBinaryVersion`, `resolvePodBinary` (got `"0.5.0"`), group release (5) | one-liners, each needs its own read |

Proposed **Round 2** (`M`, same branch, still test/script-only): the six
deterministic one-liners first (~7 tests, likely env assumptions), then the
colour-level pair, then the contention clusters (relay, renderer) — with the
throwing-timeout poll **only where a poll is the right fix**; the relay CAP one
may be a genuine bound violation and must not be papered over.

Expected green after the orchestrator runs the workflow on the merged result: **linux / Check** and **windows / Probe native Windows behaviour** and **windows / Probe and build-outfile tests** (plus Install, Typecheck, which were not reported red). Not verifiable from a laptop; the Windows result is only proven by that run.

### Fix round 1

*— claude-code_2-1-332_agent (Claude), 2026-12-02*

**HIGH (Review 1) — FIXED.** `start-tui-quit-close.test.tsx:139` now polls Ink's
INPUT subscription — `terminal.stdin.listenerCount("readable") > 0` — not a frame
count. Under `CI` a non-debug Ink writes no dynamic frame while mounted (`ink.js`
`onRender`: the `isInCi` branch stores `lastOutput` and returns), so the old
predicate could never be satisfied on a runner. The `readable` listener is added
by `components/App.js` `handleSetRawMode` when `useInput` turns raw mode on: the
exact condition typing needs, and the same in CI and out. The paint assertion is
KEPT (not dropped) and read after the exit, where it is observable both ways —
`:147` requires the run's frames to contain the composer with the typed text
(`❯ /quit`); under `CI` that frame is written by `unmount`, elsewhere while
mounted. Run both ways: `CI=true` 1 pass, plain 1 pass.

**MEDIUM (Review 2) — FIXED, both halves.**
(a) The wrong cause is corrected where it was recorded: Implementation's
load-bearing assumption, Execution (b) and the changelog fragment now say `CI`
blanks the last frame (`unmount()` writes `lastOutput + "\n"`, and `debug` mode —
what `ink-testing-library` renders in — never sets `lastOutput`), not a slow
runner.
(b) The reviewer's unverified point, re-triaged: with `CI=true` and no load, the
whole remaining set was re-run. 9 of the 21 reproduce locally, 7 of them for
`CI`'s own frame behaviour; **2 share the MEDIUM's exact cause and are fixed the
same way**: `app-quit-clear-layer.test.tsx:47` adds `painted()` (the run's frames,
stripped — positive assertions only) and `:299`/`:345` read the mid-turn notice
through it instead of `lastFrame()`, which under `CI` is the `"\n"` the test's own
unmount left. 15 pass / 0 fail both ways.

| red set | reproduces under `CI` here? | cause |
|---|---|---|
| `start-tui-quit-close` (1), `app-quit-clear-layer` (2) | yes | `CI` blanks the frame — **fixed here** |
| `markdown-tables` LOW 4 (2) | yes, `CI` alone (`GITHUB_ACTIONS` alone: green) | colour level: light borders paint `38;2;140;140;140` but the head row loses its bold; dark `\x1b[31m` → `\x1b[0m` |
| `sync-output` T1/T2 (2), `line-diff-render` T1/T6 (4) | yes | frame COUNT under `CI` (want ≥3 / ≥10, get 0–3): the `isInCi` no-write path — these harnesses drive real Ink, not `ink-testing-library` |
| `session-picker-ui` (1) | yes | `expect(received).toBe(expected)` on the frame — not yet read |
| `ps-cmd` (3), `connect-voice` (1), `server-backpressure` (3), `pod-binary-build` (1), `version-marker` (1), `process-group` (1), `socketDialer` (1) | **no** — all 97 pass with `CI=true GITHUB_ACTIONS=true` | runner-specific (no presence tty, relay timing, release-build version), not a `CI` env difference |

**Mutations (non-vacuity, §9) — RED, then reverted (tree restored from a copy,
no `git checkout`):**

```text
MUT A1  start-tui-quit-close: readiness poll back on a frame count
  error: until: timed out after 3000 ms waiting for () => terminal.stdout.frames.length > 0
  (fail) … a typed `/quit` calls `closeOnQuit` …  [3001.50ms]
MUT A2  start-tui-quit-close: FakeStdout records no frames (readiness still passes)
  error: expect(received).toContain(expected)  Expected to contain: "❯ /quit"  Received: ""
MUT B   app-quit-clear-layer: painted() reads only the last frame (== lastFrame())
  error: Expected to contain: "Stopping the turn so it is saved"  Received: "\n"
  (fail) both mid-turn tests
```

**Narrow runs:** `CI=true bun test` on the two files → 16 pass / 0 fail; without
`CI` → 16 pass / 0 fail; `bunx biome check` on both → clean. Full gate: the
orchestrator's.

**Not verified:** the Windows probe (no Windows host here); the 7 remaining
`CI`-reproducing reds are Round 2 (unread or a different cause).

## Review

*— claude-opus-5-5, 2026-12-02*

**Verdict: REQUEST-CHANGES.**

1. **HIGH — `packages/tui/test/start-tui-quit-close.test.tsx:131`: still red on
   CI.** `CI=true bun test packages/tui/test/detach-app.test.tsx
   packages/tui/test/start-tui-quit-close.test.tsx` → 9 pass / 1 fail, `until:
   timed out after 3000 ms waiting for () => terminal.stdout.frames.length > 0`.
   Cause: under `is-in-ci`, non-debug Ink 5.0.1 writes no dynamic frame while
   mounted (`ink.js:111-117`). GitHub sets `CI=true`, so **linux / Check stays
   red**; no timeout can fix it. The fix must make "mounted" observable under
   `CI=true` without dropping the assertion, and be run both ways.
2. **MEDIUM — `packages/tui/test/detach-app.test.tsx:340-343` (also the
   changelog fragment, Implementation (b), Execution (b)): wrong root cause.**
   `main`'s copy of the file, run with `CI=true`, fails deterministically
   (`Expected: > 0 Received: 0`, 139 ms): not a slow runner. In CI, `unmount()`
   writes `lastOutput + "\n"` (`ink.js:190-191`), and debug mode never sets
   `lastOutput`, so the last frame is blank. Moving the read before `unmount()`
   does fix it; the recorded explanation would send Round 2 after contention.
   Re-triage the 21 remaining reds under `CI=true` first (unverified: some may
   share this cause).

**Premises:** probe (a) TRUE (CI log quote in Execution; not re-fetched).
TUI (b) "fixed sleep on a slower runner" **FALSE** (1, 2).

**Gate:** touched test files 43 pass / 0 fail without `CI`; with `CI=true` the
two TUI files 9/1, the other three 33/0. `bun run lint` clean (3097 files),
`bun run typecheck` clean. Full `bun run check` not run (outside this brief).

**Attacks tried:** `CI=true` on branch (1) and on `main`'s detach copy (2);
mutation `DETACH_USAGE="MUTATED"` → the new `until` throws, reverted, `git
status` clean; D1 strictness (comparison unchanged, no finding); §7 (no product
code in the diff, none touched).

**Unverified:** D1 on Windows (no red/green on the test PC; only the post-merge
run proves it; no test pins D1 off Windows).

**Executor:** honest that saturation never reproduced the red, but then took the
CI log as confirming the hypothesis instead of switching to the environment
difference.

### Round 2

*— claude-opus-5-5, 2026-12-02*

**Verdict: PASS** (for the diff `HEAD~1`; the `linux` job is not yet green).

- Round 1 HIGH: fixed. MEDIUM: cause corrected in the doc and changelog.
- Touched TUI files (3): 25 pass / 0 fail with `CI=true` and without;
  `start-tui-quit-close` `--rerun-each 20`: 20/0 both ways. `bun run lint` and
  `bun run typecheck` clean. Full gate not run.
- Mutations, source side, both ways: `closeOnQuit` not forwarded (`run.tsx:248`)
  → the `startTui` test fails; mid-turn notice replaced (`useQuitClear.ts:258`)
  → both `painted()` tests fail. 13 pass / 3 fail; reverted, tree clean.
- Nit: `detach-app.test.tsx:328-342` comments still point at contention /
  the runner's paint race; the real cause is `CI`'s unmount.
- Open, as Execution states: reds outside this diff remain (Round 2 of the
  fix, needs approval); the Windows probe is unverified on Windows.
