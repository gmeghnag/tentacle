# fix/test-real-home — The test guard gives the scratch home on every route

> **Status:** implementation (APPROVED, owner delegated the details 2026-12-18)
> **Branch:** `fix/test-real-home`
> **Type:** fix · **Size:** S · **Blast:** contained (test tooling only) · **Suited:** DeepSeek executes, standard in-context Review
> **Changelog:** none (test-only)

## Context

*— claude-sonnet-5-5, 2026-12-18*

The guard (`scripts/test-env-guard.ts:112-113`, applied by `scripts/test-preload.ts:14`) only assigns
`process.env.HOME` / `USERPROFILE`. A test once rewrote a real browser host file because production code
asks `os.homedir()` (e.g. `packages/cli/src/main.ts:1290,1329,1351,1699,1724,1942,1969`, `worker.ts:231,509`,
`serve.ts:831,1030`, `engine-select.ts:266`, `k8s/src/kube-auth.ts:335`, `tui/src/os-open.ts:83`) and that
answer is the developer's real home.

**The need still exists on `main` (checked 2026-12-18, Bun 1.4.5, macOS).** Nothing in the guard touches
`os.homedir`, `os.userInfo` or `Bun.spawn`; `rg "userInfo\("` over `packages apps scripts` finds no use.

**Repro** (read-only: it only compares strings; "scratch" = a `/tmp/tentacle-test-home-*` dir, "other" = anything
else = the real home). Files in `.tentacle/tmp/test-real-home/`: `h.test.ts` prints `process.env.HOME`,
`os.homedir()`, `os.userInfo().homedir`, a default-env `Bun.spawnSync(["sh","-c","printf %s ~"])` and a
default-env child `bun -e` (`os.homedir()` / `os.userInfo().homedir`).

```
bun test h.test.ts            → env.HOME: scratch | homedir: other | userInfo: other | child sh ~: other | child bun homedir: other | child bun userInfo: other
bun test --parallel h.test.ts → (identical)
```

Four measured facts (each from a command above or a probe in the same dir):

1. `process.env.X = …` in the preload does **not** reach a `Bun.spawn`/`Bun.spawnSync` child that passes no
   `env` (child sees an empty probe var and the real HOME; also not `TMPDIR`). So `KUBECONFIG`,
   `DOCKER_HOST`, the `TENTACLE_*` stripping… are all also invisible to such children. `node:child_process`
   does take the mutated `process.env` (probe var and scratch HOME seen).
2. Starting the process with `HOME` already set (a driver `Bun.spawnSync(["bun","test",…],{env:{HOME}})`)
   makes **every** route scratch — `os.homedir()`, `userInfo()`, `sh ~`, child bun — serial and `--parallel`
   (the home is then the pre-set dir, not the per-file scratch).
3. `mock.module("node:os", …)` in a preload makes named import, namespace, default and dynamic `import()` /
   `import("os")` answer the fake; `require("node:os")` is NOT covered (still real) but assigning on the
   `require` object and `.default` works (`req.homedir = …` → `require` and `default` follow, ESM does not).
   The factory must copy the originals first (`{...realOs}`), else the live namespace recurses (stack overflow).
4. `userInfo()` honours the env HOME at process start only.

## Implementation

*— claude-sonnet-5-5, 2026-12-18*

### Load-bearing assumption

A Bun `[test] preload` can (a) replace `homedir`/`userInfo` for ESM *and* CJS consumers and (b) give default-env
children the guarded env, without restarting the process. Proven above (facts 1–3), serial; the executor re-runs
it under `--parallel` (each worker loads the preload, `test-preload.ts:3-6`).

### Preconditions

- Preload runs per file under `--parallel`, once serially (`scripts/test-preload.ts:3-6`); `bunfig.toml` is the only wiring.
- The live-docker opt-in keeps the real `HOME` (`test-env-guard.ts:106-113`, `if (!liveDocker)`): the new patching
  must be skipped under the same condition, or that opt-in breaks.
- No test mocks `node:os` today (`rg 'mock.module\("(node:)?os"'` → none), and no source calls `userInfo`.

### Design — options compared

| Option | bare `bun test <file>` / `bun test` | `bun run test` workers | children | verdict |
|---|---|---|---|---|
| A. Gate script starts Bun with `HOME` set | NOT covered | covered | covered | `HOME=… bun` is not portable to Windows, and bare `bun test` is the documented iteration form → insufficient alone |
| B. Preload refuses/restarts when `homedir()` ≠ scratch | refuse = breaks the iteration form; restart impossible in a `--parallel` worker | — | — | rejected |
| C. Preload patches `node:os` only | covered | covered | **not** (facts 1, 4) | insufficient alone |
| **D (chosen). C + default-env spawn wrapper in the preload** | covered | covered | covered | chosen |

**D:** new `scripts/test-home-guard.ts`, `applyHomeGuard(scratch, deps)`, called by `test-preload.ts` right after
`applyTestEnvGuard` and **skipped when the live-docker opt-in is on** (`TENTACLE_DOCKER_TESTS=1` — same condition
as the HOME assignment; `applyTestEnvGuard` already knows it, so return/export `liveDocker` rather than re-deriving):

1. copy the originals, then `mock.module("node:os", …)` with `homedir: () => scratch` and
   `userInfo: (o) => ({ ...orig.userInfo(o), homedir: scratch })` (named, namespace, default, dynamic import); also assign both on the
   `require("node:os")` object and its `.default` (CJS consumers, fact 3). Unpatched members stay real.
2. wrap `Bun.spawn` and `Bun.spawnSync` so that `options.env === undefined` (or no options) becomes `{ ...process.env }`; an explicit
   `env` (including `{}`) passes through untouched. Probe `Bun.$` the same way and wrap/doc it if it also ignores the mutated env.
3. `userInfo().username/uid/shell` stay real (only the path is the risk). The remaining hole is code that
   reads `userInfo().homedir` from a **child's own** `getpwuid` (not env): children get HOME via (2), and `bun -e` reads it from env (fact 2/4).
   Add a source scan test: no `userInfo(` under `packages/*/src`, `apps/*/src` (today zero) so a later use is caught.

What really needs the real home, checked: git identity and the Bun install cache are real-home reads by children of tests (candidates below —
they become scratch-home children, as `node:child_process` ones already are); Swift builds and desktop helpers are opt-in/native
(`TENTACLE_DESKTOP_HELPER` keeps its own variable, not HOME); live-docker opt-in keeps everything real (skip above).

**Platforms.** macOS: measured. Linux CI (`.github/workflows/test.yml`): not measured here; the mechanism is the same Bun API, and the new
test asserts the property (not a mechanism), so CI is the check. Windows: `os.homedir()` reads `USERPROFILE`; the guard already sets it
(`test-env-guard.ts:113`), the mock covers in-process calls, the spawn wrapper covers children; **not measured** — the executor
should say so, and the Windows job (`test.yml:79`) runs only two named files, which do not run this guard test.

### Files

- `scripts/test-home-guard.ts` (new): `applyHomeGuard`, with injectable `osModule` / `spawnHost` / `mockModule` seams for unit tests.
- `scripts/test-env-guard.ts`: export whether the live-docker opt-in is on (or the HOME decision) — minimal change.
- `scripts/test-preload.ts`: call it.
- `packages/cli/test/test-env-guard.test.ts` (extend) or `scripts/test/test-home-guard.test.ts` (new): the tests below.
- Docs line in `test-env-guard.ts` header comment. No changelog fragment.

### Failure modes

- Opt-in live docker: real home kept — pinned by a test (guard with `TENTACLE_DOCKER_TESTS=1` leaves `homedir` alone).
- Explicit `env: {…}` / `env: {}` in a spawn: must be honoured, not replaced (test both).
- `Bun.spawn` called with only a cmd array / with `undefined` options: gets the guarded env.
- A test that itself mocks `node:os` later wins for its file (mock.module is last-writer); none exist now.
- `mock.restore()` in a test must not undo the preload patch — executor checks; if it does, patch by assignment too.
- HOME-like env with trailing slash or relative `scratch`: `homedir()` returns exactly `scratch` as given.
- Tests that start failing because they silently used the real home (below): fix the test, never the guard.

### Tests (red first, then green; boundary = what product code sees)

`scripts/test/test-home-guard.test.ts` (runs under the preloaded guard), reading only the guard's own scratch (`process.env.HOME`):
1. `homedir()` via named import, namespace, default, `require`, dynamic `import()` all `=== process.env.HOME`, and `userInfo().homedir` too — RED today.
2. A default-env `Bun.spawnSync(["sh","-c","printf %s ~"])`, `Bun.spawn`, `node:child_process.spawnSync`, and a child `bun -e` printing `os.homedir()` and `userInfo().homedir` all give `process.env.HOME` — RED today (except node's).
3. Explicit-env child keeps its env; `env: {}` stays empty.
4. Preset path: a driver that starts `bun test` on a one-test fixture with `HOME` preset also passes (`--parallel` and serial), run from the test via `process.execPath` with an explicit env — no write to any home.
5. Unit on `applyHomeGuard` with fake seams: live-docker opt-in ⇒ no patch; patch installs exactly `homedir`/`userInfo`.
6. Scan: no `userInfo(` in product `src` trees.
7. Path-only check of the incident: `manifestPath(homedir())` (`packages/cli/src/browser-install.ts:157`) starts with the scratch. Never calls `installBrowser`.
Non-vacuity: temporarily remove the `mock.module` call, then the spawn wrapper (from a `cp` backup) — tests 1 and 2 must go red each.

**Tests that may reach the real home today (static reading, no run).** Code paths: `main.ts` browser/engine/config calls above; candidates that spawn children with
default env or call `git`/`bun`: `packages/cli/test/packages-cmd.test.ts`, `workflow-gitignored.test.ts`, `packages/core/test/workflow-draft.test.ts`,
`packages/agent/test/harness-worktree.test.ts`, `scripts/test/release.test.ts`, `scripts/test/no-personal-details.test.ts`,
`packages/transport/test/pq-noble-guard.test.ts`, `apps/mobile/test/e2e-remote.test.ts`; `cli/test/main.test.ts:1280,2999` use `homedir()` (consistent either way).
The executor produces the true list by ONE `bun run test` with the fixed guard and records each failure + its fix (a test-side
`HOME`/git identity/`env`) in Execution. Core journey: not applicable (single principal).

## Execution

*— deepseek-v4.1-flash, 2026-12-18*

**Load-bearing check re-run first (scratch dir, read-only probe `h.test.ts`).** Reproduced on this
branch: `env.HOME` = the per-file scratch, but `os.homedir()`, `os.userInfo().homedir`, both
named/dynamic/default/require routes, `sh -c 'printf %s ~'` and a default-env child `bun -e` all
answered **the real home**. Facts re-measured (`m2.test.ts`): `mock.module("node:os")` covers named,
namespace and dynamic ESM import but NOT `import os from`/`require`; assigning `homedir`/`userInfo`
on the `require("node:os")` exports object fixes `require` **and** the default import; `Bun.$`
already reads the mutated `process.env` (no wrapper needed); `mock.restore()` does not undo the
preload's module mock (so a test's own `node:os` mock would REPLACE it — pinned by a scan test).

**As built (dependency order).**

1. `scripts/test-home-guard.ts` (new): `applyHomeGuard(scratch, deps)` — `mock.module("node:os")`
   over a copy of the originals (only `homedir` → `scratch` and `userInfo().homedir` → `scratch`;
   `username`/`uid`/`shell` stay real, every other member untouched), the same two members assigned
   on the `require("node:os")` exports object and its `.default`, and `Bun.spawn`/`Bun.spawnSync`
   wrapped to give options with no `env` `{ ...process.env }` at call time (an explicit `env`,
   including `{}`, passes through). Seams `osModule`/`mockModule`/`requireOs`/`spawnHost` and the
   required `liveDocker` switch.
2. `scripts/test-env-guard.ts:87,160`: `applyTestEnvGuard` now returns `{ liveDocker }` (the decision
   it already took); header comment names the remaining routes and where they are closed.
3. `scripts/test-preload.ts:14-15`: `applyTestEnvGuard` then `applyHomeGuard(scratch, { liveDocker })`.

**Drift from the Implementation (all small, all justified).**
- `applyHomeGuard` takes `liveDocker` as a REQUIRED dep and returns early; the preload passes
  `applyTestEnvGuard`'s return. (Impl. allowed either location; this keeps the decision testable and
  the preload a 2-line call.)
- `Bun.$` is documented, not wrapped: measured, it already honours the mutated `process.env`.
- A second scan test was added (no test mocks `node:os`) — the Impl. treated that only as a
  precondition; it is the one way the patch can be replaced.
- **No changelog fragment** (test-only tooling: plan's `Changelog: none`, AGENTS §10,
  docs/feat/changelog-fragments.md:223).

**Tests — red first.** `scripts/test/test-home-guard.test.ts` (16 tests) + fixture
`scripts/test/fixtures/home-guard/home.fixture.ts`.
- RED before the guard (property assertions, not import errors — the file imported no new module at
  that point): `5 pass / 5 fail` — in-process default+require routes, `userInfo().homedir`,
  `Bun.spawnSync`/`Bun.spawn`, child `bun`, `manifestPath(homedir())` (received the real home);
  `node:child_process` already passed, as predicted.
- GREEN after: `16 pass / 0 fail`.
- Non-vacuity by mutation (from a `cp` backup, restored each time): removing the `mock.module` call →
  **6 fail** (both in-process route tests, `manifestPath`, both preset-child runs, the seam unit);
  removing the spawn wrapper → **5 fail** (both child tests, both preset-child runs, the seam unit).
- Failure modes covered: optional-live-docker ⇒ no patch (seam unit); explicit `env` and `env: {}`
  pass through; no-options and `options:{}}` get the guarded env; a fresh process started WITH `HOME`
  preset (serial and `--parallel`) answers the preload's own scratch on all four routes; scratch
  returned exactly as given; `userInfo().username` stays real; no `userInfo(` in product `src`; no
  test mocks `node:os`.

**Real-home candidates the Impl. listed, run here (all green with the guard on):**
`packages/cli/test/{packages-cmd,workflow-gitignored,main}.test.ts`, `apps/mobile/test/e2e-remote.test.ts`,
`packages/core/test/workflow-draft.test.ts`, `packages/agent/test/harness-worktree.test.ts`,
`packages/transport/test/pq-noble-guard.test.ts`, `scripts/test/{no-personal-details,release,env-guard}.test.ts`
(≈360 tests, 0 fail; `main.test.ts` 141 pass). The rest is the gate's list.

**Unverified.** Windows (`os.homedir()` reads `USERPROFILE`, the mock covers in-process calls and the
wrapper covers children — not measured here; the Windows CI job runs two named files, not this one).
Linux CI: same Bun API, unmeasured; the tests assert the property, so CI is the check.

**Gate.** Not run by the executor (the script runs it); `bunx biome check` on the five touched files
is clean and a `tsconfig.check.json` partial typecheck of them reports no errors of theirs.

### Fix round 1

*— deepseek-v4.1-flash, 2026-12-18*

Both Review findings fixed; red shown on the property first (`bun test ./scripts/test/test-home-guard.test.ts`):
the new tests failed with `Received: "<real home>"` — the Worker snapshot (`env`, `homedir`, `userInfo`,
CJS `require`, `sh`, `Bun.spawn`) and `Bun.spawnSync({cmd})` / `Bun.spawn({cmd})` — then 23 pass.

1. **HIGH — Workers** (`scripts/test-home-guard.ts:179-218`, `scripts/test-home-guard-worker.ts` new). A `Worker` is
   a fresh realm: measured here, its DEFAULT env comes from the OS (a mutated `process.env.HOME` is not its env) and
   the parent's `node:os` mock does not reach it — `process.env.HOME`, `os.homedir()`, `userInfo().homedir`, a CJS
   `require("node:os")` and a child `sh ~` all answered the developer's home (only `Bun.spawn(…,{env:{...process.env}})`
   fixed them, which is not what product code writes). `Worker` is now wrapped with a `construct` proxy (measured:
   `instanceof` still holds for both the proxy and the base) that gives a worker with no `env` the guarded env AND
   prepends `test-home-guard-worker.ts` to its preloads; that module re-applies the same patch (os mock, CJS exports,
   spawn wrapper, Worker wrap) in the worker. Its scratch is `TENTACLE_TEST_HOME`, written into the guarded worker env
   by the `Worker` wrapper (so no process-wide env mutation), else the worker's `HOME`/`USERPROFILE`. An explicit worker `env` is
   honoured and still gets the preload (its preloads run after ours); a worker started BY a worker is guarded the same
   way (`import.meta.path` is the nested preload). Contract kept: the live-docker opt-in patches nothing; a worker env
   with no home at all is left as the caller configured it (same rule an explicit spawn `env` has).
2. **MEDIUM — object-form spawn** (`scripts/test-home-guard.ts:121-131`). `Bun.spawn({cmd})` / `Bun.spawnSync({cmd})`
   carry their env on the command and Bun ignores the second argument, so the options-only wrapper never saw it. The
   wrapper now detects the object form and puts `env: { ...process.env }` on the command when it has none; an explicit
   object `env` (even `{}`) is untouched. (Measured: the dead second-argument `env` on an object-form call is not the
   child's env, so such a call still gets the guarded one — the safe direction.)

**Mutations (reverted).** No `wrapWorker` call → 3 fail (the two Worker tests + the seam unit test). `isObjectForm`
always false → 2 fail (the object-form child test + its seam unit test). No `TENTACLE_TEST_HOME` marker in the guarded
worker env → 2 fail (the mutated-`HOME` Worker test + the seam unit test) — the other Worker tests stay green because
their env's `HOME` is already the scratch, so the marker needed its own test.

**Tests added**: `scripts/test/fixtures/home-guard/worker.fixture.ts` (one snapshot of every route, plus a nested
worker started with an explicit env) with three Worker tests (default options, `type: "module"`, and `HOME` mutated
by the test — the marker, not that variable), two object-form child tests (guarded; explicit env honoured) and two
seam unit tests (worker env/preload merge; object-form env placement).

**Ran** (narrow, per §4): the guard test 23 pass serially AND `--parallel` (re-run after the last change); its
consumers `packages/cli/test/{apps-exit,worker-version-marker}.test.ts` + `packages/tools/test/pdf-{extract,images}.test.ts`
60 pass; the object-form callers named by the Review — `apps/mobile/test/{desktop-live-layout,desktop-view-layout,
text-seam-render}.test.ts` and `packages/cli/test/serve-discovery.test.ts` — 27 pass; the last two batches re-run
together after the final change: 49 pass, 0 fail. `bunx biome check` on the four touched files: clean. Partial `tsc`
of them: no error of theirs (four pre-existing errors in unrelated imported files). Full gate not run by the executor.

### Fix round 2 — the pin's form

Review round 2's HIGH (the branch's red gate at `scripts/test/posix-only.test.ts:360`) is fixed, and the whole file
now uses the shared helper instead of hand-written platform conditionals.

**Root cause**: the file had `const posix = process.platform !== "win32"` and NINE `test.skipIf(!posix)` rows plus
one `if (posix)` inside `expectSnapshot`. The pin counts a flag used as a condition (`if (posix)`) but not its
negation (`skipIf(!posix)` — a blind spot, also used by `packages/exec/test/place-file.test.ts`), so round 1's new
`if` was the only ONE the pin saw: `+ ["scripts/test/test-home-guard.test.ts", 1]` vs `PINNED_GATES`.

**Fix** (`scripts/test/test-home-guard.test.ts`): all nine `test.skipIf(!posix)` → `posixOnly("bin")` (the child
under test is `sh`, the helper's own case) except the child-bun row → `posixOnly("os")` (its home is the OS's
`HOME`/`USERPROFILE` mapping); the two POSIX child assertions (`sh`, `bunSpawn`) moved out of `expectSnapshot` into
their own marked test, which asserts them for the default Worker AND its nested Worker; `const posix` gone.
`scripts/test/posix-only.test.ts`: PINS gains `["scripts/test/test-home-guard.test.ts", 8]` (bin) and `[…, 1]`
(os), each with its reason — the sanctioned record, not `PINNED_GATES` (nothing here is the inverse of a marker:
kernel/`sh` behaviour really is skipped on win32).

**Red before green**: `bun test ./scripts/test/posix-only.test.ts` on the branch before the fix — 6 pass, 1 fail
(`no test writes a win32 skip of its own…`: received `["scripts/test/test-home-guard.test.ts", 1]`). After: 7 pass,
0 fail. `bun test ./scripts/test/test-home-guard.test.ts ./scripts/test/posix-only.test.ts`: 31 pass, 0 fail.

**Mutation (reverted, tree clean before this text)**: `wrapWorker` returns without wrapping → the new marked test
fails at its first `sh ~` assertion (the developer's real home, not the scratch). Round 1's `if` restored would be
red again by the same pin (the red above).

**The other gate fail**: `packages/mcp/test/status.test.ts` "pings run in parallel" (an 80 ms bound) — 12 pass, 0
fail run alone here, file untouched by this task: a parallel-runner timing flake, not this branch.

`bunx biome check` on the two touched files: clean. `bunx tsc --noEmit -p tsconfig.json`: no output (clean). Full
gate run by the orchestrator, not here.

*— deepseek-v4.1-flash, 2026-12-18*

## Review

**Verdict: REQUEST-CHANGES.** Two routes still reach the real home.

1. **HIGH — `new Worker` is not guarded** (`scripts/test-home-guard.ts:81-113`). Probe under the preload, serial and
   `--parallel`: inside a Worker, `process.env.HOME`, `os.homedir()`, `userInfo().homedir` and a child `sh ~` are all NOT the
   scratch. The suite starts the real `worker.ts` (`packages/cli/test/apps-exit.test.ts:139`,
   `worker-version-marker.test.ts:48`), whose `homedir()` calls (`packages/cli/src/worker.ts:231,509`, cited in Context) then
   answer the developer's home. Fix: guard Workers too (env and `node:os` inside the worker), with a red test.
2. **MEDIUM — object-form spawn bypasses the wrapper** (`scripts/test-home-guard.ts:112-113`). `Bun.spawn({cmd})` /
   `Bun.spawnSync({cmd})` ignores the added second argument: the child sees the real home (probe). Used at
   `apps/mobile/test/{desktop-live-layout.test.ts:24,desktop-view-layout.test.ts:31,text-seam-render.test.ts:42}` and
   `packages/cli/test/serve-discovery.test.ts:96`. Fix: put `env` on the object when it has none; test both forms.

**Gate:** `bun run test` 28733 pass, 28 skip, 0 fail; lint clean; typecheck clean. No mobile product change: no simulator gate.

**Mutations (reverted, tree clean before this section):** no `mockModule` → 7 fail; no spawn wrapper → 5 fail.

**Premises:** guard only assigned `HOME`/`USERPROFILE`: TRUE. `worker.ts:231,509` use `homedir()`: TRUE. "Every route" after
the fix: FALSE (1, 2). The repro was not re-run on `main`; red is shown by the mutations.

**Attacks:** Worker → leaks (1); object-form spawn → leaks (2); `Bun.$` → guarded; bare `"os"` import → guarded;
array-form spawn → guarded.

**Executor:** careful, mutations reproduce; followed a plan that missed both routes.

*— claude-sonnet-5-5, 2026-12-18* (the brief asked for an `claude-opus-5-5` signature; the model that ran is this one, the same
as the plan's author: shared blind spots are possible)

### Fix round 2

*— deepseek-v4.1-flash, 2026-12-18*

The orchestrator's gate failed on `bun run typecheck`: `scripts/test/fixtures/home-guard/worker.fixture.ts(38,7):
error TS2353 … 'env' does not exist in type 'WorkerOptions'`. Round 1's fixture passed `env` to `new Worker`, which
Bun honours (`bun-types` declares it) but the DOM lib does not — and the ROOT tsc program loads `lib.dom` (a
dependency's `/// <reference lib="dom">`), so the global `Worker` there is the DOM one and the excess-property check
rejects `env`. Red reproduced in a scoped program with the real root options plus `"lib": ["ES2023","DOM"]` (same
error, same line/column); the same scoped program is clean after the fix.

Fix: one named cast in the fixture — `EnvWorker`, the global `Worker` narrowed to `(script, {env})`, used for the one
nested-worker call; no product code touched. `bunx tsc` with (a) the root options and (b) root options + DOM lib: clean;
`bunx biome check` on the file: clean; `bun test scripts/test/test-home-guard.test.ts`: 23 pass, 0 fail (runtime
unchanged — a type-only change). Full gate not run by the executor.

### Round 2

**Verdict: REQUEST-CHANGES.** Both round 1 findings are fixed; the branch now fails the suite.

1. **HIGH — red gate** (`scripts/test/test-home-guard.test.ts:108`). The `if (posix)` added in `expectSnapshot` is a
   hand-written win32 gate: `scripts/test/posix-only.test.ts:360` ("no test writes a win32 skip of its own") fails.
   Without that `if`, the file is 7 pass, 0 fail (mutation, reverted). Fix: put the two child assertions in a form
   the pin allows (a marked test or the shared helper), or pin the file in `PINNED_GATES` with its reason.

**Fixes verified** (diff `46f3695a3..HEAD`; `HEAD~1` alone is only the type cast). Mutations, all reverted: no
`wrapWorker` → 4 fail; `isObjectForm` false → 2 fail; no scratch marker → 2 fail. My own probe: Worker and both
object-form spawns now answer the scratch.

**Gate:** `bun run test` 28738 pass, 28 skip, 2 fail: finding 1, and `packages/mcp/test/status.test.ts` ("pings run in
parallel", an 80 ms timing bound; 12 pass when run alone, file untouched here). Typecheck exit 0; lint clean.

*— claude-sonnet-5-5, 2026-12-18*

### Round 3

**Verdict: PASS.** Round 2's HIGH is fixed. The nine `skipIf` rows and the `if (posix)` now use `posixOnly`, pinned in
`posix-only.test.ts` (8 bin, 1 os); the two Worker child assertions moved to their own marked test, nested Worker
included, so no assertion was lost.

**Mutations (reverted):** a hand-written `if (posix)` put back → the pin at `posix-only.test.ts` fails; no `wrapWorker`
→ 5 guard tests fail, the new marked one among them.

**Gate:** `bun run test` 28741 pass, 28 skip, 0 fail; typecheck exit 0; lint clean. Windows remains unmeasured.

*— claude-sonnet-5-5, 2026-12-18*
