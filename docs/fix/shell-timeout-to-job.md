# fix/shell-timeout-to-job — a foreground `shell` past the default limit becomes a background job

> **Status:** implementation (APPROVED)
> **Branch:** `fix/shell-timeout-to-job`
> **Type:** fix · **Size:** M · **Blast:** cross-module (shell tool, `JobController` contract, `BackgroundJobs`) · **Suited:** DeepSeek executes + Sonnet standard Review
> **Changelog:** `changelog.d/shell-timeout-to-job.changed.md`

## Context

*— claude-opus-5-5, 2026-12-15*

A foreground `shell` call is KILLED when the default 120 s pass
(`packages/tools/src/builtins.ts:570` `DEFAULT_SHELL_TIMEOUT_S = 120`, applied at
`:655`, the kill note at `:682-684`). Nobody decided that: it dates from the
initial commit. A build or a test suite that needs 3 minutes dies at 2, the model
retries with a bigger `timeout` (if it reads the note) and the whole run is paid
twice.

**Owner decision 2026-12-15 («Ok», unowned-decisions audit #3):** when the
DEFAULT limit passes, the still-running process is PROMOTED to a background job —
the same kind `run_in_background` creates (`packages/tools/src/background.ts`,
`shell_output` / `shell_kill`, job rows). The tool returns at once with the
partial output so far, the job id and how to follow it
(`shell_output({ job_id, wait_s })`). The process is adopted, never restarted;
the output captured before and the output still to come are both readable, no
gap, no duplication.

Kept as-is:
- an EXPLICIT `timeout` the model passed still kills (the model asked for a hard
  limit; the param description says so);
- a user interrupt / abort still kills;
- where background jobs are unavailable (`builtins.ts:632-633`), the old kill
  behaviour stays (which runtimes: Implementation → Preconditions P5).

**Repro** (2026-12-15, this branch = `main` at `beb882d48`; run from the worktree
root, script in `.tentacle/tmp/shell-timeout-to-job/repro.ts`). The default and an
explicit limit share one kill path (`builtins.ts:655`, `:679-683`), so a 1 s
explicit limit stands in for the 120 s default:

```ts
import { BackgroundJobs, HostExecution } from "@tentacle/exec";
import { shellTool } from "@tentacle/tools";

const env = new HostExecution();
const jobs = new BackgroundJobs(env);
const t0 = Date.now();
const r = await shellTool.execute(
  { command: "echo first; sleep 3; echo second", timeout: 1 },
  { sessionId: "s", turnId: "t", signal: new AbortController().signal, env, jobs } as never,
);
console.log(JSON.stringify(r), `after ${Date.now() - t0}ms; jobs=${jobs.list().length}`);
jobs.dispose();
```

```
{"content":"exit=124\nfirst\n[killed — timed out after 1s or was interrupted; a process that keeps running needs run_in_background: true, and waiting on it is shell_output({ job_id, wait_s }), not sleep]","isError":true} after 1004ms; jobs=0
```

The process is killed (`second` never runs) and no job exists, even though a
`JobController` was in the context. After the fix the same script WITHOUT
`timeout` and with a 1 s injected default must print a `started background job
bg-1 …` result containing `first`, `jobs=1`, and a later `shell_output` must
return `second` and `exited (exit=0)`.

## Implementation

*— claude-opus-5-5, 2026-12-15*

**APPROVED** (owner delegated the details; every choice below is the recommended
option under «Orchestrator decisions»; none weakens an AGENTS §7 trust rule).

### Load-bearing assumption

**A process started for the foreground can be handed to the job registry without
a restart, a gap or a duplicate.** This is NOT true of today's foreground path:
`HostExecution.exec` reads both pipes to EOF inside itself
(`packages/exec/src/host-execution.ts:509-511`, `new Response(proc.stdout).text()`)
and only returns at the end, so nothing outside can take the process over. It IS
true if the foreground run is started by the registry itself through
`env.spawnBackground` (`host-execution.ts:537-551`): `BackgroundJobs` already
drains both streams continuously into ONE `OutputBuffer` with an absolute read
cursor (`packages/exec/src/background.ts:46-71`, pumps at `:195-207`). A run that
lives in that buffer from the first byte can be "promoted" by a synchronous
`readNew()` (which hands out everything so far and moves the cursor to `total`,
`:66-71`) followed by inserting the job in the map: every later `read` returns
exactly the bytes after that point → no gap, no duplicate, the same pid.

Equivalence of the two spawn paths (so the foreground run behaves as today):
both go through `spawnShell` (`host-execution.ts:489` and `:540`); `exec` gets
`modelShell: true` from the tool (`builtins.ts:671`) and `spawnBackground`
forces `modelShell: true` (`:540`) → same shell; `spawnBackground` drops
`stdin`, and the shell tool never passes one (`builtins.ts:666-673`) → stdin
`"ignore"` both ways (`:573`); same `cwd`, same `childEnv` (`:571`), same kill
unit (`terminate`, `:492` vs `:549`). The only difference: a killed process
reports `null` from `spawnBackground` (`:548`) where `exec` maps it to 124
(`:516-518`) — the tool maps `null → 124` itself (Design D3).

### Preconditions

- **P1.** The default is the only thing that should promote: `timeoutMs =
  (input.timeout ?? DEFAULT_SHELL_TIMEOUT_S) * 1000` (`builtins.ts:655`) — the tool
  can tell "explicit" (`input.timeout !== undefined`) from "default".
- **P2.** `JobController` is an interface in `core` with optional members already
  (`onOutput?`, `tail?`, `packages/core/src/jobs.ts:93-140`); ~30 test fakes
  implement it (`rg "implements JobController"`), so a new member MUST be optional
  or every fake breaks.
- **P3.** A job's launch is recognised by clients from the result TEXT, not from
  the `run_in_background` flag: `launchedId` matches `SHELL_LAUNCH`
  (`packages/core/src/job-reads.ts:139-140`) for any `shell` row
  (`:153-154`), and the TUI's `backgroundStart` is `status === "ok" &&
  text.startsWith("started background job ")` (`packages/tui/src/shell-row.ts:30`,
  `:62`). A promoted result that opens with the same marker joins its job row and
  draws as a start note with NO client change.
- **P4.** Job rows come from `onStart` (`packages/daemon/src/hosted-session.ts:1731`,
  `packages/cli/src/hop-runtime.ts:143`) and exits reach the model from `onExit`
  (`packages/agent/src/agent.ts:1111`) — firing those at promotion makes a promoted
  job indistinguishable from a `run_in_background` one.
- **P5. Runtimes where jobs are unavailable (old kill stays):** `ctx.jobs` is set
  from `config.jobs` (`packages/agent/src/agent.ts:1926`). The session wiring
  always builds one (`packages/cli/src/wiring.ts:1068`, `new
  BackgroundJobs(env)`) — that covers the in-process worker, the host daemon
  (`serve`) and the pod daemon (`run`/`attach`, whose daemon runs the same wiring
  inside the pod with `HostExecution`, the only `ExecutionEnvironment`
  implementation: `host-execution.ts:433`). A **sub-agent** gets no `jobs`
  (`packages/agent/src/subagent.ts:617-650` passes `env` but never `jobs`), so in a
  sub-agent the tool keeps the kill. Also any `JobController` without the new
  optional method (test fakes, a future controller) and any env without
  `spawnBackground` (`packages/core/src/execution.ts:126`, optional) → kill.
- **P6.** Trust (§7): promotion runs nothing new — it is the command the user
  already approved (`permission: "ask"`, `builtins.ts:629`), in the same place
  (pod or host). No laptop effect, no broker, no protocol, no persistence change.

### Design

- **D1 — contract (`core/src/jobs.ts`).** Add an optional
  `startForeground?(command, options?, meta?): ForegroundRun` to `JobController`
  and export:
  ```ts
  export interface ForegroundRun {
    readonly pid?: number;
    /** Exit AND both streams closed (exec's own end condition); stdout/stderr whole and separate, like ExecResult; exitCode null = killed by signal. */
    readonly done: Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
    /** Register it as a background job NOW (onStart fires). Returns the job and the output so far (arrival order; the read cursor moves past it), or undefined once `done` has settled or it was killed. Synchronous. */
    promote(meta?: JobMeta): { job: BackgroundJob; output: string } | undefined;
    /** Kill the run's whole kill unit (abort path). */
    kill(): boolean;
  }
  ```
- **D2 — registry (`exec/src/background.ts`).** `startForeground` spawns via
  `env.spawnBackground` (throws like `start` when absent, `:179-181`) and builds a
  `Job` that is NOT in `this.jobs` yet (no id: minted at promotion, so a run that
  ends in the foreground consumes no `bg-N`). Its pumps append to BOTH the job's
  arrival-order `OutputBuffer` and, while hidden, two separate unbounded string
  accumulators (stdout, stderr) — so a run that completes in the foreground yields
  the exact `ExecResult`-shaped text it yields today (byte-identical result,
  incl. stdout-then-stderr order and no 512 KiB cap). `onOutput` listeners fire
  only once the job is registered. `done` resolves when `handle.exited` AND both
  pumps finished; a `completed` flag is set synchronously before it resolves.
  `promote(meta)`: if `completed` or killed → `undefined`; else mint `bg-N` and the
  name (`assignName`, as `:183-186`), stop the separate accumulators, `output =
  job.output.readNew()`, put the job and its kill handle in the maps, fire
  `onStart` with the snapshot, and — if the leader had ALREADY exited (a `cmd &`
  grandchild still holding the pipes) — fire `onExit` right after, so the exit is
  never lost. `finish()` (`:315-325`) fires exit listeners only for a registered
  job. `dispose()` also kills hidden runs (kept in a `Set`, removed on done or
  promotion). `Job` needs its `id`/`name` settable once at promotion (or build the
  `Job` at promotion around the existing buffer — executor's choice, same
  behaviour).
- **D3 — tool (`tools/src/builtins.ts`).** In `execute`, after the sleep guard:
  - `input.timeout !== undefined`, or `!ctx.jobs?.startForeground`, or
    `!ctx.env.spawnBackground` → today's `ctx.env.exec` path, unchanged (kill).
  - otherwise `run = ctx.jobs.startForeground(command, { cwd?, modelShell: true },
    meta)` (meta as `:640-644`, incl. `requestedName` from `input.name`); race
    `run.done` against a timer of the default and against `ctx.signal`:
    - **done first** → result exactly as today from `stdout`/`stderr`/`exitCode
      ?? KILLED_EXIT_CODE` (`:675-685`).
    - **abort first** (or already aborted) → `run.kill()`, await `run.done`,
      result = today's killed text (`exit=124 … [killed — …]`).
    - **timer first** → `p = run.promote(meta)`; `undefined` (it just finished) →
      await `done`, normal result. Else return, `isError: false`:
      ```
      started background job <ref>(pid N): `<command>`
      [still running after <default>s: moved to the background, not killed. Follow it with shell_output({ job_id: "<id>", wait_s }); stop it with shell_kill({ job_id: "<id>" }).]
      <partial output, trimmed, or "(no output yet)">
      ```
      (first line byte-compatible with `:651` so P3's parsers match).
  - Remove the abort listener and timer in every branch.
  - Seam for tests: `export function makeShellTool(opts?: { defaultTimeoutS?: number }): Tool<…>`;
    `export const shellTool = makeShellTool()` (registry and `builtinTools`,
    `:690-698`, unchanged).
- **D4 — texts.** Tool description (`:627`): «Run a shell command: stdout, stderr,
  exit code. If it is still running after <D> s it moves to the background (not
  killed) and you get a job id to follow with `shell_output`. Always give
  `description`.» `timeout` param (`:609`): «Hard limit in seconds: the command is
  KILLED when it passes. Omit it to let a long build or test run (past <D> s it
  moves to the background).» `name` param (`:621`): «… — a background job, or a
  command moved to the background.» Sleep-guard refusal (`:662`): replace «runs in
  the foreground with a larger timeout» with «runs in the foreground (past <D> s it
  moves to the background by itself)». The kill note (`:683`) now appears only for
  an explicit timeout, an abort, or a no-jobs runtime: keep its text; the
  `innerTimeoutWarning` (`timeout-guard.ts:56-62`) stays on the kill path, where its
  advice («set the tool's `timeout` to ≥ …») is still right.

#### Orchestrator decisions

1. **Promotion mechanism: registry-owned foreground run (D1/D2)** — recommended,
   chosen. Rejected: handing a live `BackgroundHandle` from the tool to an
   `adopt()` (a `ReadableStream` has one reader; transferring the lock + the bytes
   already read is exactly where a gap or a duplicate hides).
2. **Explicit `timeout` → today's `env.exec` path untouched** — chosen (smallest
   blast; the kill path stays byte-identical, owner rule).
3. **Result text reuses the `started background job` marker** — chosen (P3: job
   row join + TUI start-note with zero client change). Rejected: a new «moved to
   background» shell marker (needs `job-reads.ts`, `shell-row.ts`, mobile and the
   contract test).
4. **Completed-in-foreground result byte-identical** (separate unbounded
   accumulators while hidden) — chosen over switching foreground output to the
   arrival-order / 512 KiB-capped buffer, which would silently change every
   command's result.
5. **`bg-N` minted at promotion**, not at spawn — chosen (ids stay dense; a
   foreground command never appears in `list()`/rows).
6. **`name` honoured at promotion** — chosen (cheap, same `assignName`).

### Files

1. `packages/core/src/jobs.ts` — `ForegroundRun`, optional `startForeground?`
   (+ export from the core index if `JobController` types are re-exported there).
2. `packages/exec/src/background.ts` — `startForeground`, hidden-run bookkeeping,
   `finish`/`dispose`/output-listener gating.
3. `packages/tools/src/builtins.ts` — `makeShellTool`, the promote/abort/exec
   branches, D4 texts.
4. `changelog.d/shell-timeout-to-job.changed.md` — `- **A long shell command is
   no longer killed at 2 minutes.** Past the default limit it moves to the
   background and keeps running; an explicit \`timeout\` still kills.`

No protocol, daemon, client, TUI or mobile change (P3, P4).

### Failure modes

- **Finishes exactly at the deadline** (timer and `done` in the same tick):
  `promote` checks the synchronous `completed` flag → `undefined` → the tool
  awaits `done` and returns the normal result. Never both a job and a result.
- **Abort before the deadline** → killed, today's text; the hidden run leaves the
  `Set`, no job, no `onStart`/`onExit`.
- **Abort after promotion** (turn cancelled later) → the job keeps running, like
  any `run_in_background` job; it ends via `shell_kill`, its own exit, or session
  `dispose()` (`background.ts:263-271`). Same as today's background jobs.
- **Leader exited, grandchild holds the pipes** (`cmd &`) → today: blocks then
  killed at 120 s. Now: promoted at the deadline as an already-exited job; `onExit`
  fires right after `onStart`; `shell_kill` still reaches the group (handles kept
  after exit, `:236-238`).
- **Session disposed while a foreground run is hidden** → `dispose()` kills it;
  `done` resolves with `null` → `exit=124`.
- **No output before promotion** → body `(no output yet)`; first `shell_output`
  returns everything.
- **Huge output before promotion** → the partial body is the job buffer's
  retained tail (≤ 512 KiB, `:38`) and then the existing large-output spill
  (`wiring.ts` `spillLargeOutput`) applies as to any result.
- **Sub-agent / no `startForeground` / no `spawnBackground`** → old kill (P5),
  pinned by a test.
- **Pump error** (stream torn down) → pump stops (`:310-312`), `done` still
  resolves on exit; no hang.
- **Version skew**: none — no wire change; an older client sees the same
  `started background job` text it already parses.

### Tests

All in the narrow files; red first on `main` code, then green.

`packages/tools/test/shell-promote.test.ts` (new; real `HostExecution` +
`BackgroundJobs` as `shell-wait.test.ts:289-290`, `makeShellTool({
defaultTimeoutS: 1 })`, polling with a throwing `until`, never a fixed sleep as a
sync point):
1. **Promoted, keeps running, no gap/dup**: `printf 'a\n'; sleep 2; printf 'b\n'`
   → result starts `started background job bg-1`, `isError: false`, body contains
   `a`, `jobs.list()` has one running job with the call's `callId`; then
   `shell_output({ job_id: "bg-1", wait_s: 5, until: "exit" })` contains `b`, NOT
   `a`, and `exited (exit=0)`. (Red today: `exit=124`, no job.)
2. **Explicit timeout still kills**: same command with `timeout: 1` → `exit=124`,
   `[killed`, `jobs.list()` empty, and `b` never produced (write a marker file
   after the sleep; assert it does not exist after 3 s via `until` on the job
   absence + a final check).
3. **Abort still kills**: default path, abort the signal at ~200 ms → `exit=124`,
   no job, marker file absent.
4. **Fast command byte-identical**: `echo out; echo err >&2; exit 3` →
   `exit=3\nout\n\nerr` (the join's blank line between the streams, as `exec`
   yields it today), `isError: true`, no job. *(Corrected at Execution: the plan
   first wrote `out\nerr`; the real byte-identical text has the blank line —
   verified against the explicit-`timeout` path.)*
5. **No jobs → kill**: ctx without `jobs` (and a fake `JobController` without
   `startForeground`) → `exit=124`.
6. **Description texts**: tool description and `timeout` description mention the
   background move and «KILLED» respectively (guards D4 against drift).

`packages/exec/test/background.test.ts` (extend):
7. A hidden foreground run is not in `list()`, fires no `onStart`/`onOutput`/
   `onExit`; after `promote` exactly one `onStart`, later `onExit`; `read` after
   promote returns only post-promotion bytes.
8. `promote` after `done` → `undefined`; `dispose()` kills a hidden run.

**Mutation (§9), recorded in Execution:** (a) in `promote`, skip the
`readNew()` (return `""`) → test 1 must fail on «contains `a` in the result» /
«`shell_output` must NOT contain `a`»; (b) make the tool promote even with an
explicit `timeout` → test 2 fails; (c) drop the abort branch → test 3 fails.

Journey test: not required — single principal (the model's tool call), no
cross-client path; the client-side row join is covered by P3's existing
`tools/test/job-reads-contract.test.ts`, which must stay green.

## Execution

*— deepseek-v4.1-flash, 2026-12-15*

**Load-bearing check (first).** The Context repro on the branch head is still
red: `{"content":"exit=124\nfirst\n[killed …]","isError":true} after 1004ms;
jobs=0`. Then the assumption itself, empirically: `env.exec` and
`env.spawnBackground` on `printf 'a\n'; sleep 2; printf 'b\n'; exit 3` gave the
same stdout/stderr/exit code (`{"stdout":"a\nb\n"}` / `3` vs `value`), so the
registry-owned spawn is the foreground path's twin. Both scripts in
`.tentacle/tmp/shell-timeout-to-job/` (`repro.ts`, `assumption.ts`).

**As built, in plan order.**

1. `packages/core/src/jobs.ts` — `ForegroundRun` (pid?, `done`,
   `promote(meta?)`, `kill()`) exported, `startForeground?` added to
   `JobController` as an OPTIONAL member (P2: ~30 fakes untouched).
2. `packages/exec/src/background.ts` — `Job` gained a mutable `id`/`name`, a
   `registered` flag, `completed`, `exitNotified` and the hidden run's separate
   `accumulators`; `start` routes both pumps through one `appendTo`; new
   `startForeground` (no id, no observers, `hidden` map for `dispose`), `done`
   = leader exit + both pumps EOF, `promote` (mint `bg-N`+name, stop
   accumulators, `readNew()`, `onStart`, then the owed `onExit`),
   `notifyExit` gated on registration, `dispose` kills hidden runs too.
3. `packages/tools/src/builtins.ts` — `shellInputSchema(defaultTimeoutS)`,
   `shellResult` (today's text, shared by the exec and abort/killed paths),
   `shellJobMeta`, `makeShellTool(opts?)` + `export const shellTool =
   makeShellTool()`; three-way race (done / timer / abort); explicit `timeout`,
   no `jobs`, no `startForeground` or no `spawnBackground` → today's `env.exec`
   path unchanged; D4 texts.
4. `changelog.d/shell-timeout-to-job.changed.md`.

**Tests (red before green).** New `packages/tools/test/shell-promote.test.ts`
(6 tests: promote/no gap–no dup, explicit timeout kill + marker absent, abort
kill + marker absent, fast command byte-identical, no-jobs kill incl. a
`JobController` without `startForeground`, D4 texts); `packages/exec/test/
background.test.ts` +3 (hidden invisibility → one `onStart` → later `onExit` and
`read` post-promotion only; `promote` after `done`/`dispose`; leader exited
before the promotion still announces its exit). The property-level red is the
repro above; §9 mutation confirmed non-vacuity:

- (a) `promote` returns `""` instead of `readNew()` → test 1 fails («body
  `a`») and exec test 7 fails («output `a\n`») — 2 fail.
- (b) the tool promotes with an explicit `timeout` → test 2 fails
  (`Received: false` on the kill assertion).
- (c) the abort branch dropped → test 3 fails
  (`Received: "exit=0\na"`, expected `exit=124`).

**Drift from the Implementation.**

- Test 4's expected text was wrong in the plan: `shellResult`'s join puts a
  blank line between the streams, so the byte-identical result is
  `exit=3\nout\n\nerr` (checked against the explicit-`timeout` path). Plan
  corrected in place.
- `inputSchema` is built per tool instance (`shellInputSchema(defaultTimeoutS)`)
  rather than one module constant, so the test seam's 1 s default is described
  honestly in the `timeout` param. No production difference (`shellTool` uses
  the real default).
- `promote` also refuses when the registry was `dispose()`d (a session ending
  exactly at the deadline), beyond the plan's `completed`/killed guards.
- One existing copy pin (`tools/test/builtins.test.ts`, `name` description
  must contain `run_in_background`) was updated to the D4 wording
  («… a background job, or a command moved to the background.») — the pin
  asserted the old text.

**Verified.** `bun test packages/tools/test packages/exec/test` → 1379 pass,
7 skip (opt-in), 0 fail; the two narrow files re-run after the last edit → 34
pass. `bunx biome check --write` on the six touched files: clean.

**Not verified / not done here.** The full gate (`bun run check`) is the
orchestrator's, run after this report. No protocol/schema change → `protocol.json`
untouched. Live use: the behaviour is internal to the model's `shell` call; the
one real use (a >120 s build on the owner's device) is not reachable from this
worktree, so the task stays in `execution` if the orchestrator wants it recorded.

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; same model as the planner, different from the executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- **Gate:** `bun run test` 27486 pass / 24 skip / 0 fail (the diff adds no skip);
  `bun run lint` clean; `bun run typecheck` clean. Touched files: 78 pass.
- **Premises:** P1 (`input.timeout` explicit vs default), P2 (optional member),
  P5 (`ctx.jobs` from `config.jobs`, `agent.ts:1926`; `new BackgroundJobs(env)`
  with the same `env`, `wiring.ts:1068`), exec/spawnBackground parity
  (`host-execution.ts:488-551`): TRUE.
- **Mutations (each FAILS, reverted, tree clean):** promote skips `readNew` →
  tests 1, 7 fail; promote with explicit `timeout` → test 2 fails; drop
  `run.kill()` on abort → test 3 fails; drop `onExit` at promotion → test 7b fails.
- **Attacks tried:** (1) deadline/`done` same tick → `completed` set before
  `done` settles, `promote` returns undefined: holds. (2) abort with a process
  escaping the group → `done` waits for EOF, same as `exec` today (parity, not a
  regression). (3) hidden run notifies listeners / appears in `list()` → gated
  by `registered`: holds. (4) unhandled rejection of the unawaited `done` after
  promotion → `exited` catches, pumps swallow: none. (5) privacy grep of the
  diff (IPs, user paths, keys): none. (6) §7: no protocol, persistence, broker
  or pod-trust surface touched; P3 text marker reused.
- **Open:** live use not recorded (agent can't reach the owner's target).
- **Executor:** followed the plan; one recorded, justified drift (test 4 text).
