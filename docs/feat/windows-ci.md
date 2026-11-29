# feat/windows-ci — Test CI on Linux, a Windows smoke job, a Bun-on-Windows probe

> **Status:** implementation (APPROVED, 2026-11-29)
> **Branch:** `feat/windows-ci`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** any model executes; standard Review
> **Changelog:** `changelog.d/windows-ci.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-11-29*

Slice W1 of `docs/eval/windows-support.md` (row `:352`, CI plan `:278-293`).
The repo runs no tests in CI on any OS: `.github/workflows/build.yml` is the
only workflow, and it compiles and runs `--version` (`build.yml:51-68`). Native
Windows also rests on Bun behaviour nobody has run (eval `:365-372`).

Deliverables: a Linux job running `bun run check` (CI-0), a Windows job (CI-1),
and a probe the owner can run by hand on a Windows PC.

Constraints: a workflow runs only after a push, and a push needs the owner's OK,
so local validation stops at the workflow's *shape*. Files stay disjoint from
`feat/windows-wsl2`, which runs in parallel.

**Repro** (2026-11-29, this worktree at `196af960`, macOS, Bun 1.4.3):

1. `ls .github/workflows` → `build.yml` (no test workflow).
2. A Windows compile writes a different file name from the one asked for:

```text
$ bun build --compile --target=bun-windows-x64 <scratch>/hello.ts --outfile <scratch>/out/tentacle
 [112ms] compile  <scratch>/out/tentacle.exe bun-windows-x64-v1.4.3
```

Same through the JS API that `buildBinary` uses. Script
(`.tentacle/tmp/windows-ci/api.ts`):

```ts
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const outfile = resolve(import.meta.dir, "out-api/tentacle");
const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "hello.ts")],
  // @ts-expect-error - `compile` is supported by the Bun bundler
  compile: { outfile, target: "bun-windows-x64" },
});
console.log("success", result.success);
console.log("exists(outfile)", existsSync(outfile), "exists(outfile.exe)", existsSync(`${outfile}.exe`));
```

```text
success true
exists(outfile) false exists(outfile.exe) true
```

`scripts/build.ts:34` fixes the name to `dist/tentacle` and reads it back at
`:72`, so `bun run compile` for a Windows target must fail there (inferred from
these two facts; the executor runs it to see the error).

3. `bun run typecheck` without the mobile dependencies fails. This worktree has
no `apps/mobile/node_modules`; the output ends in (excerpt):

```text
apps/mobile/src/highlight.ts(25,17): error TS2307: Cannot find module 'highlight.js/lib/languages/sql' or its corresponding type declarations.
```

## Implementation

*— claude-sonnet-5-5, 2026-11-29* — **APPROVED** (owner delegated the details)

### Load-bearing assumption

**The documented gate needs the FULL install, mobile included.**
`typecheck` runs `tsc -p apps/mobile` (`package.json:12`); that config extends
`expo/tsconfig.base` (`apps/mobile/tsconfig.json:2`) and mobile code imports
mobile-only packages (`highlight.js`, `apps/mobile/package.json:33`). Root
`tsc` also covers `scripts/**` (`tsconfig.json:35`), which imports mobile
sources (`scripts/mockup-kit/sources.ts:12-45`), and so do some package tests
(`packages/client/test/chart-args-roundtrip.test.ts:49`). So neither job may
copy `build.yml:52`'s `--filter '!@tentacle/mobile'`.

Evidence is Repro 3 plus the cited lines. A clean filtered install and a clean
full install were NOT run by the planner.

### Preconditions

- The gate is `check` = typecheck, lint, test (`package.json:19`).
- Opt-in live tests stay off when their variables are unset
  (`scripts/test-env-guard.ts:41-46`); the guard is preloaded by `bunfig.toml`
  and removes any other `TENTACLE_*` (`:52-54`).
- Bun minimum is `>=1.4.3` (`package.json:9`); `build.yml:29` pins `1.4.3`.
- `Bun.YAML.parse` exists on that version (already used at
  `packages/agent/src/workflow-driver.ts:464-467`; run on `build.yml` here, the
  key `on` stays the string `"on"`).
- Both arches cross-compile (eval fact 1, `:30-35`). `buildBinary` passes
  `outfile` straight to Bun (`packages/cli/src/pod-binary-build.ts:125`).
- Linux-only skips already exist beyond the three opt-ins
  (`packages/cli/test/workspace-io.test.ts:303` is darwin-only;
  `main.test.ts:2874,2896` need a case-insensitive FS). They are expected on the
  runner; no skip count is pinned.

### Orchestrator decisions

| # | Question | Decision |
|---|---|---|
| 1 | Install flags (eval `:286` says filtered) | Full `bun install --frozen-lockfile` on both jobs (see assumption). Drift from the eval. |
| 2 | Triggers (eval Q4) | Both jobs on push to `main`, `pull_request` and `workflow_dispatch`; accept the 2× Windows minutes. Narrow later if cost matters. |
| 3 | "Platform-layer tests" (eval `:287`) | That layer arrives in W2. W1 runs only the probe and outfile tests on Windows. |
| 4 | `bun run compile` on Windows | Fix the output name in `scripts/build.ts` through a pure helper. |
| 5 | Smoke name (eval `:288`) | Run `./dist/tentacle.exe` as built. Release asset names are W11. |
| 6 | A probe FAILs on Windows | The job goes red: that is the finding. No `continue-on-error`, no expected-fail list. The slice that depends on the API decides. |
| 7 | Probe on macOS/Linux | Portable probes run for real (named pipe → unix socket); `ffi-kernel32` prints `SKIP`. |
| 8 | Artifact upload, arm64 execution | Neither. arm64 is build-only. |

None of these touches an AGENTS §7 trust rule.

### Design

**`.github/workflows/test.yml`** (name `test`; `build.yml` untouched).

- Top level: `permissions: contents: read`; `env.BUN_VERSION: "1.4.3"`;
  concurrency group `test-${{ github.ref }}`, `cancel-in-progress` only for
  `pull_request`. Use `pull_request`, never `pull_request_target`; no secrets.
- Job `linux` (`ubuntu-latest`, `timeout-minutes: 30`): checkout@v4 →
  oven-sh/setup-bun@v2 → `bun install --frozen-lockfile` → `bun run check`.
  No opt-in variable anywhere in the file.
- Job `windows` (`windows-latest`, `timeout-minutes: 30`): checkout → setup-bun
  → the steps below, **one command per step** (a multi-line PowerShell step can
  hide a failing exit code). The install step has `id: install`; every later
  step has `if: ${{ !cancelled() && steps.install.outcome == 'success' }}`, so
  one push reports every failure.
  1. `bun install --frozen-lockfile`
  2. `bun run typecheck`
  3. `bun scripts/windows-probe.ts`
  4. `bun test scripts/test/windows-probe.test.ts scripts/test/binary-outfile.test.ts`
  5. `bun run compile` with `env.TARGET: bun-windows-x64`
  6. `./dist/tentacle.exe --version`
  7. `bun run compile` with `env.TARGET: bun-windows-arm64`

**`scripts/binary-outfile.ts`** (pure):
`binaryOutfile(base, target, platform)` returns `base + ".exe"` when `target`
contains `windows`, or when `target` is unset/empty and `platform === "win32"`;
otherwise `base`. `scripts/build.ts:34` calls it, so the build, both marker
checks and the final log line use the real file.

**`scripts/windows-probe.ts`** — imports only `node:*` / Bun builtins, so
`bun scripts/windows-probe.ts` works on a fresh clone with no install.

- Exports `PROBES` (`{ id, platforms?, run(ctx) }`), `runProbes(probes,
  platform, timeoutMs)`, `formatResult`, `exitCodeFor`. `run` returns a detail
  string or throws. `ctx.defer(fn)` registers cleanup, which runs after pass,
  throw and timeout.
- Output: one header line (`platform`, `arch`, Bun version, home, tmp), then
  exactly one line per probe: `PASS <id> — <detail>`, `FAIL <id> — <reason>` or
  `SKIP <id> — win32 only`. Newlines inside a detail are collapsed.
- Under `import.meta.main`: dispatch a `--child <role>` invocation, otherwise run
  all probes, print, and `process.exit(exitCodeFor(results))` (1 on any FAIL),
  so a leaked handle cannot keep the process alive.

| id | PASS means |
|---|---|
| `realpath` | `realpathSync` and `.native` both resolve a temp dir to the same path (case-insensitive compare on win32); detail prints both |
| `net-pipe` | `node:net` listens on `\\.\pipe\tentacle-probe-<pid>` (else a unix socket in a temp dir) and a client's bytes echo back |
| `bun-connect-pipe` | `Bun.connect({ unix })` to that kind of server echoes bytes |
| `signal-SIGINT`, `-SIGTERM`, `-SIGHUP`, `-SIGBREAK` | `process.on` then `off` does not throw (installation only, not delivery) |
| `kill0-live` | `process.kill(pid, 0)` on a running child does not throw |
| `kill0-dead` | after the child's `exited` resolves, it throws `ESRCH` |
| `rename-over-open` | while a second process holds the target open, `renameSync(tmp, target)` succeeds and the target reads the new content |
| `spawn-detached` | an intermediate process spawns a `detached` + `unref` grandchild and exits; AFTER that exit the grandchild still writes its marker file |
| `ffi-kernel32` | win32 only: `dlopen("kernel32.dll")`, `GetCurrentProcessId()` equals `process.pid` |

Synchronisation is by signals and polling with a throwing timeout, never a fixed
sleep (AGENTS §9): the holder prints `ready`; the grandchild waits for a `go`
file written after the intermediate exited. Every child also ends itself after
a bounded time, so none is orphaned. Default per-probe timeout: 15 s.

### Files

1. `scripts/binary-outfile.ts` (new) and `scripts/build.ts` (one call site).
2. `scripts/windows-probe.ts` (new).
3. `.github/workflows/test.yml` (new).
4. `scripts/test/binary-outfile.test.ts`, `scripts/test/windows-probe.test.ts`,
   `scripts/test/ci-workflow.test.ts` (new).
5. `changelog.d/windows-ci.fixed.md` — `- **Building for Windows from source.**
   \`bun run compile\` with a Windows target no longer fails looking for the
   binary without its \`.exe\` name.` Adjust the wording to the error actually
   observed; if the compile did not fail, drop the fragment and set
   `Changelog: none`.

No change to `build.yml`, `AGENTS.md`, README or any `packages/*` file.

### Failure modes

| Case | How it converges |
|---|---|
| A probe hangs (pipe never connects, child silent) | Timeout → `FAIL <id> — timed out`, cleanup runs, next probe runs |
| A probe throws, or an async socket `error` fires | Rejects the probe → one FAIL line, never an uncaught crash |
| A child outlives a failed probe | `defer` kills it; the child's own deadline is the backstop |
| Probes run in parallel (Windows job + owner, or the parallel gate) | Pipe and socket names carry the pid; temp dirs are unique |
| Long macOS temp path overflows `sun_path` | Keep the socket name short inside `mkdtemp` |
| Windows step fails | Later steps still run (step `if`); the job stays red |
| Install fails | Later steps are skipped; the job is red |
| Hung test on a runner | `timeout-minutes` |
| Workflow edited so it no longer runs the gate | `ci-workflow.test.ts` goes red locally |
| `bun run check` is red on Linux on the first real run | Unknown until run (the suite is developed on macOS). Fix in this task only if small and test-only; otherwise report it and open a `fix` task. Never weaken the job to get green |

### Tests

Red first, on an assertion (not an import or ENOENT error): start from stubs —
`binaryOutfile` returning `base`, `PROBES = []` with empty `runProbes`, and a
`test.yml` with `jobs: {}`.

- `binary-outfile.test.ts`: windows x64 and arm64 targets get `.exe` on a
  darwin host; no or empty target on win32 gets `.exe`; no target on
  darwin/linux does not; a linux target on a win32 host does not.
- `windows-probe.test.ts`:
  - runner, with fake probes: pass → PASS; throw → FAIL with the message; never
    resolving → FAIL on timeout (small timeout) with cleanup run; platform
    mismatch → SKIP and `run` not called; a later probe runs after a failure;
    multi-line reason → one line; exit code 0 without FAIL, 1 with one.
  - `PROBES` ids equal the table above.
  - real probes: for each probe that applies to `process.platform`, the result
    is PASS (per-test timeout 30 s). Register win32-only cases with a plain
    `if`, **never** `test.skipIf`, so the gate gains no skip.
  - the script's imports are only `node:*` or `bun:*`.
  - spawning `bun scripts/windows-probe.ts` prints one status line per probe and
    exits 0 on this host.
- `ci-workflow.test.ts` (parse with `Bun.YAML.parse`, cast as in
  `workflow-driver.ts:464-467`):
  - triggers are exactly push `main`, `pull_request`, `workflow_dispatch`;
    permissions are `contents: read`;
  - `linux` runs on `ubuntu-latest` and its `run` list is exactly
    `["bun install --frozen-lockfile", "bun run check"]`;
  - `package.json` `check` equals
    `bun run typecheck && bun run lint && bun run test`;
  - `windows` runs on `windows-latest`, and its ordered `(run, env.TARGET)` list
    equals the seven steps above, with the step `if` on steps 2–7;
  - every test or script path named in a `run` exists;
  - `BUN_VERSION` equals the minimum in `engines.bun` and `build.yml`'s;
  - the parsed document contains none of `TENTACLE_K8S_SERVER`,
    `TENTACLE_DOCKER_TESTS`, `TENTACLE_SLOW_TESTS`, and no `continue-on-error`,
    `pull_request_target` or `secrets.`.

Mutation checks (break, see red, revert): add `--filter` to an install; add
`TENTACLE_SLOW_TESTS: "1"` to the Linux job; point `kill0-dead` at a live pid;
make the `net-pipe` server reply with other bytes; make the grandchild never
write its marker; return `base` for a Windows target.

### Validation (executor)

1. `TARGET=bun-windows-x64 bun run compile` before the fix (error pasted) and
   after (exit 0, `dist/tentacle.exe`); same for arm64; plain `bun run compile`
   still produces `dist/tentacle`.
2. `bun scripts/windows-probe.ts` on this Mac, output pasted.
3. `actionlint` if installed.
4. If a Linux container engine is available: clean checkout, full frozen
   install and `bun run check` in a `1.4.3` Bun image as a non-root user (some
   confinement tests skip as root). If not run, say so.
5. `bun run check` green here.

### Notes / debt

- **Unverified until a push the owner OKs:** both jobs on real runners —
  Windows `tsc`, native Windows compile, `--version`, every probe on win32, and
  the Linux suite. Verify with the first PR or `workflow_dispatch` run.
- By hand on the owner's PC: install Bun 1.4.3, clone, run
  `bun scripts/windows-probe.ts`; paste the output here.
- AGENTS §6 says CI installs with the mobile filter; that stays true of
  `build.yml` only. Update the sentence in a later docs change.
- CI-2 (full suite on Windows) grows with later slices.

## Execution

## Review
