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
| `realpath` | `realpathSync` and `.native` both resolve a temp dir to the same path (case-insensitive compare on win32); detail prints both. The dir is built under `realpathSync.native(tmpdir())`: a runner's `TEMP` is the 8.3 **short** spelling (`C:\Users\RUNNER~1\…`), which `realpathSync` keeps and `.native` expands, so a fixture under the raw `tmpdir()` compared one path with itself twice (`docs/fix/ci-test-green.md` D1). On win32 the PASS detail also says whether `tmpdir()` is canonical (D2: the divergence is a real Windows fact, recorded, not failed on) |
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

*— claude, 2026-11-29* (the harness does not expose an exact model version id)

**Load-bearing check first: it HOLDS.** In this worktree (no
`apps/mobile/node_modules`), `bunx tsc -p apps/mobile --noEmit` fails on
mobile-only packages — `Cannot find module '@react-navigation/native' … 'expo-crypto' …` —
and `expo` (`apps/mobile/package.json:14`) and `highlight.js` (`:33`) are declared
in no other `package.json`. A `--filter '!@tentacle/mobile'` install cannot
satisfy `typecheck`, so both jobs install the FULL workspace. No STOP.

**Repro re-run before the fix** (Bun 1.4.3, macOS arm64, `dist/` emptied):

```text
$ TARGET=bun-windows-x64 bun run compile
$ bun run scripts/build.ts
ENOENT: no such file or directory, open '…/dist/tentacle'
error: script "compile" exited with code 1
$ ls dist/          # …and this is what Bun actually wrote
tentacle.exe
```

### Slice A — `scripts/binary-outfile.ts` + `scripts/build.ts`

Pure `binaryOutfile(base, target, platform)`: `.exe` when `target` names
windows, else `.exe` on a win32 host with no target, else `base`. `build.ts`
keeps asking Bun for `dist/tentacle` (Bun appends `.exe` itself) and now reads
the file back through the helper — `built` at `scripts/build.ts:56`, used by the
version-marker read (`:78-79`), the build-marker read (`:93`) and the final log
line (`:112`), so both error messages name the file that exists.

*Drift (D1):* the Implementation said "the build, both marker checks and the
final log line use the real file". Only the read-backs and the log line do:
passing the `.exe` name into `buildBinary` would risk a second suffix and
changes no behaviour. Evidence below (both Windows targets verify, the native
build still writes `dist/tentacle`).

### Slice B — `scripts/windows-probe.ts`

Imports `node:*` + `bun:ffi` only. `PROBES` (the 12 of the table),
`runProbes(probes, platform, timeoutMs)`, `formatResult`, `exitCodeFor`,
`DEFAULT_TIMEOUT_MS = 15_000`; `runOne` races the probe against a per-probe
timeout and runs `ctx.defer` cleanups (LIFO, throwing ones swallowed) after
pass, throw and timeout. Waits are `waitFor(what, ready, ms)` — polling the very
condition the next line reads, with a THROWING deadline (AGENTS §9); no fixed
sleep anywhere. Child roles (`--child sleeper|holder|intermediate|grandchild`)
are bounded (≤ 20 s) so nothing is orphaned; the intermediate exits before the
parent writes `go`, and only then may the grandchild write its marker.

*Drift (D2):* the `rename-over-open` holder announces readiness by writing a
`ready` FILE, not by printing `ready` — same signal, no stdout framing to parse,
and it cannot be lost to a pipe buffer. *Drift (D3):* `realpath` compares win32
paths after normalising `\` → `/` as well as lowercasing; a separator-only
difference is not the behaviour under test.

### Slice C — `.github/workflows/test.yml` (new; `build.yml` untouched)

`test`: push→main / `pull_request` / `workflow_dispatch`; `permissions:
contents: read`; concurrency `test-${{ github.ref }}`, `cancel-in-progress` only
for `pull_request`; `env.BUN_VERSION: "1.4.3"`. Job `linux` (ubuntu-latest, 30
min): install → `bun run check`. Job `windows` (windows-latest, 30 min): install
(`id: install`) then the six later steps, one command per step, each
`if: ${{ !cancelled() && steps.install.outcome == 'success' }}` — typecheck,
`bun scripts/windows-probe.ts`, the two new test files, compile x64,
`./dist/tentacle.exe --version`, compile arm64. No opt-in variable, no
allow-failure escape, no `secrets.`, no `pull_request_target`.

No schema change: `packages/protocol/schema/protocol.json` is untouched and no
`protocol.d/` note is needed (a workflow and two scripts; nothing on the wire).

### Red before green (each on an assertion, not an import)

| Stub | Red |
|---|---|
| `binaryOutfile` returning `base` | `2 pass · 3 fail` (5 total) |
| `PROBES = []`, `runProbes` → `[]`, `formatResult` → id | `2 pass · 14 fail` (16) |
| `test.yml` = `jobs: {}` | `3 pass · 11 fail` (14) |

### Mutation checks (break → RED → restore; `cp` backups, never git)

| Mutation | Result |
|---|---|
| M1 `--filter '!@tentacle/mobile'` added to both installs | `11 pass · 3 fail` |
| M2 `TENTACLE_SLOW_TESTS: "1"` on the linux job | `13 pass · 1 fail` |
| M3 `kill0-dead` pointed at a LIVE pid | `14 pass · 2 fail` |
| M4 `net-pipe` server replies with other bytes | `14 pass · 2 fail` |
| M5 grandchild never writes its marker | `14 pass · 2 fail` |
| M6 `binaryOutfile` returns `base` for a Windows target | `2 pass · 3 fail` |

After every restore: `35 pass · 0 fail` across the three new test files. (M3–M5
fail twice: the real-probe test AND the spawned-script test.)

### Validation

1. **Compile, after the fix** — `TARGET=bun-windows-x64` → `version marker 0.9.0
   ok` / `build marker … ok` / `compiled tentacle 0.9.0+… → dist/tentacle.exe`;
   `TARGET=bun-windows-arm64` → same; plain `bun run compile` → `ad-hoc signed
   (codesign)` … `→ dist/tentacle`.
2. **`bun scripts/windows-probe.ts` on this Mac, exit 0** (one line each):

   ```text
   tentacle windows probe — darwin arm64 · bun 1.4.3 · home /Users/gmeghnag · tmp /var/folders/…
   PASS realpath — realpathSync and .native agree: /private/var/folders/…/tentacle-probe-realpath-…
   PASS net-pipe — node:net echoed net-21200 over /var/folders/…/tentacle-probe-pipe-…/s
   PASS bun-connect-pipe — Bun.connect echoed bun-21200 over /var/folders/…/tentacle-probe-pipe-…/s
   PASS signal-SIGINT — SIGINT listener installed and removed
   PASS signal-SIGTERM — SIGTERM listener installed and removed
   PASS signal-SIGHUP — SIGHUP listener installed and removed
   PASS signal-SIGBREAK — SIGBREAK listener installed and removed
   PASS kill0-live — process.kill(21202, 0) on a running child did not throw
   PASS kill0-dead — process.kill(21203, 0) on the exited child throws ESRCH
   PASS rename-over-open — rename over an open file succeeded, target reads new content
   PASS spawn-detached — grandchild wrote its marker after the intermediate exited: written by 21206
   SKIP ffi-kernel32 — win32 only
   ```

3. **`actionlint`: not installed here** (`command -v actionlint` → nothing). The
   workflow's shape is pinned by `ci-workflow.test.ts` instead.
4. **Linux container run of the full gate: NOT run.** It needs a full install and
   the whole suite, which this executor's budget forbids; the orchestrator's
   `bun run check` covers the suite locally, and the first real Linux answer comes
   from the first workflow run (Q6: if it is red there, that is a `fix` task —
   never weaken the job).
5. **Types/lint on the change:** a scratch tsconfig (three new scripts + their
   tests + `build.ts`, NOT the repo-wide typecheck) reports nothing from
   `scripts/`; `bunx biome check` on the six changed files → no fixes applied.

**Not verified until a push the owner OKs:** both jobs on real runners, and every
win32 branch of the probes (`ffi-kernel32`, the named-pipe path of `net-pipe` /
`bun-connect-pipe`, `rename-over-open` over a Windows open handle, `ESRCH` from a
Windows pid). Owner's PC: Bun 1.4.3, clone, `bun scripts/windows-probe.ts`.

### Fix round 1

*— claude-code 2.1.332 (a Claude Code CLI session; the exact model variant is
not exposed to the agent), 2026-11-29*

Both findings were MEDIUM; no HIGH was raised. No `git checkout/restore` was
used: every mutation ran against a `cp` backup in `.tentacle/tmp/windows-ci/`,
restored and `diff -q`-verified.

**1 (MEDIUM) — output streams as each probe settles.** `scripts/windows-probe.ts`:
`ProbeReporter` (`:65`) is the new optional 4th parameter of `runProbes`
(`:378`), called `start` before a probe runs and `result` the moment it settles
(`:386`, `:390`). The `import.meta.main` block prints the header BEFORE the first
probe (`:464`), each result line as it settles, and `start <id>` on stderr
(`:466`) so a probe that never returns is named by the last progress line — the
synchronous-hang half of the finding. stdout keeps exactly one line per probe
plus the header, so the existing shape test still holds; progress goes to stderr
and the CI log interleaves both.
No explicit flush is needed: measured first with a scratch script
(`.tentacle/tmp/windows-ci/flush-probe.ts`, spawned with piped stdout/stderr and
`SIGKILL`ing itself), both `console.log` and `process.stderr.write` lines reach
the reader (child exit 137, both lines present).

RED on the pre-fix script (`git show HEAD:scripts/windows-probe.ts` copied to
`.tentacle/tmp/windows-ci/buggy-probe.ts`, with the review's repro — a `SIGKILL`
of itself injected into `probeSpawnDetached`):
`{"code":137,"stdout":"","stderr":""}` → the new test fails on
`toStartWith("tentacle windows probe")`: the header and all 10 settled results
lost. GREEN: 19 pass / 0 fail in `scripts/test/windows-probe.test.ts`
(new tests at `:218`, `:228`, `:241`).

**2 (MEDIUM) — a disabled gate goes red.** `scripts/test/ci-workflow.test.ts`:
`Job.if` is typed; a new "nothing can switch it off" test (`:113`) asserts no
`if` on job `linux` nor on any of its steps; `windows?.if` (`:147`) and the
install step's `if` (`:160`) are asserted undefined; steps 2–7 compare the `if`
EXACTLY against `GATE_IF` (`:63`, `:169`) instead of two `toContain`s.

**3 (no finding, and one of my own corrected)** — the changelog fragment is
there: `changelog.d/windows-ci.fixed.md` exists in HEAD (Implementation file 5),
with wording better than the plan's (it names `ENOENT … dist/tentacle` and the
`--version`/build-marker checks). I first concluded it was missing from a
*truncated* `ls changelog.d/ | head`, overwrote it, then restored HEAD's exact
text: `git diff changelog.d/windows-ci.fixed.md` is empty, so this round changes
that file not at all.

**Mutation checks** (`.github/workflows/test.yml` and `scripts/windows-probe.ts`
mutated against their backups, each run then restored):

| Mutation (the pre-fix / disabled shape) | Result |
| --- | --- |
| results printed after `runProbes` returns | 1 fail (`SIGKILL` test) |
| no `start <id>` progress line on stderr | 1 fail (its stderr assertion) |
| `report.result` called only after the loop | 2 fail (interleave + crash) |
| `if: false` on job `linux` | 1 fail (`Received: false`) |
| `if: false` on the `Check` step | 1 fail (step named) |
| `if: false` on job `windows` | 1 fail |
| `if: false` on the `install` step | 1 fail |
| `${{ false && !cancelled() && steps.install.outcome == 'success' }}` | 1 fail (exact equality) |

**Gate:** run by the orchestrator after this round. Local, this round only: the
three touched test files 39 pass / 0 fail; `biome check` on the three changed
files clean; a scoped `tsc -p` over just those three files clean (the whole-repo
typecheck/lint/test were deliberately not run, per the round's brief).

## Review

*— claude-sonnet-5-5, 2026-11-29* (the spawn prompt asked for an Opus
signature; this session runs Sonnet 5.5, so it is signed as such. Same model as
the planner: shared blind spots are possible.)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM — `scripts/windows-probe.ts:441-443`: no output until every probe
   ends.** The header and results print after `runProbes` returns. A Bun panic
   or native crash in a late probe (pipe, ffi: the untried win32 paths) loses
   every line, with no clue which probe did it. A synchronous hang
   (`renameSync`, an ffi call) also defeats the timer and ends at the 30-minute
   job limit with nothing. Shown: a scratch copy with `SIGKILL` of itself inside
   `spawn-detached` → exit 137, empty output, 10 finished results lost. Needed:
   print the header first and each line as its probe settles (ideally also which
   probe is starting).
2. **MEDIUM — `scripts/test/ci-workflow.test.ts:105-110,160-165`: a disabled
   gate stays green.** The plan's failure mode "Workflow edited so it no longer
   runs the gate → red" is not met. These mutations all SURVIVED: `if: false` on
   job `linux`; `if: false` on its `Check` step; Windows step `if` changed to
   `${{ false && !cancelled() && … }}` (only `toContain` is checked). Needed: no
   `if` on the linux job or its steps, none on the windows job, and exact
   equality for the step `if`.

**Gate:** three touched test files 35 pass / 0 fail; `bun run lint` clean (2863
files); `bun run typecheck` clean. Full `bun run check` NOT run (outside this
review's brief).

**Mutations** (restored; tree clean afterwards): killed — `--filter`,
`TENTACLE_SLOW_TESTS`, outfile returns `base`, `kill0-dead` on a live pid, wrong
echo bytes, no marker, rename no-op, no cleanup. Survived — the three in
finding 2; `bun-version: latest`; `build.ts` unwired from `binaryOutfile` (only
the CI Windows compile step would catch it).

**Premises:** TRUE — `package.json:9,19`, `tsconfig.json:35`,
`apps/mobile/tsconfig.json:2`, `apps/mobile/package.json:33`,
`build.yml:29,52`, `pod-binary-build.ts:125`, `workflow-driver.ts:464-467`,
`workspace-io.test.ts:303`, `chart-args-roundtrip.test.ts:49`. Symptom: a Windows
target writes only `tentacle.exe` (scratch `Bun.build`; not re-run on `main`).

**Attacks with no finding:** helper spawn ENOENT (Bun prints the async errors,
still emits all lines, exit 1); opt-in variables, secrets, permissions, triggers;
§7 invariants (diff touches none).

**Executor:** followed the plan; the claims checked here held.

### Round 2

*— claude-sonnet-5-5, 2026-11-29* (diff `HEAD~1`, commit `a193acd7`)

**Verdict: PASS** — both findings closed, no new HIGH/MEDIUM.

- **1 closed** (`scripts/windows-probe.ts:461-468`): header first, each line as
  it settles, `start <id>` on stderr. Killed mutations: results reported after
  the loop, no result report, no start report, start after run, header after the
  probes, print at end (old shape), no stderr start line.
- **2 closed** (`scripts/test/ci-workflow.test.ts`): killed mutations — `if:
  false` on either job, the linux checkout or `Check` step, or the install step;
  `false && …` and `… && false` in a Windows step `if`.
- Round 1's other mutations are still killed; `bun-version: latest` and
  `build.ts` unwired still survive (noted in round 1, not findings).
- Three touched test files, `--rerun-each 3`: 117 pass / 0 fail (39 per run).
  `bun run typecheck` and `bun run lint` clean. Full `bun run check` not run.
  Mutations restored. Real Linux/Windows runners remain unverified.

