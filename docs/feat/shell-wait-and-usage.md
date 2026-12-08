# feat/shell-wait-and-usage — `shell_output` waits, `shell` refuses long sleeps, one-shot usage summary

> **Status:** implementation (APPROVED)
> **Branch:** `feat/shell-wait-and-usage`
> **Type:** feat · **Size:** M · **Blast:** cross-module (core `JobController` + exec + tools + cli one-shot output; no protocol, persistence or agent-loop change) · **Suited:** Opus plan + Opus exec; standard Review, fresh-context recommended (the tool descriptions steer every model)
> **Changelog:** `changelog.d/shell-wait-and-usage.added.md` (written by the executor)

## Context

*— claude-opus-5-5, 2026-11-29*

`docs/eval/deepseek-efficiency.md` (owner-approved 2026-11-18, B1+B2+B5) measured
the agent waiting by sleep-polling: 908 `sleep` waits = 30.7 h asleep, 1,510
`shell_output` polls, 221 commands killed at the 120 s timeout
(`deepseek-efficiency.md:287`). Three product guardrails, for every user:

- **B1** — `shell_output` gets a blocking `wait_s`: bounded, returns early when the
  job exits or new output arrives. Plus the `shell` description: today it steers
  any long-running command to the background (`packages/tools/src/builtins.ts:604`,
  and the kill note at `:633`), which is where the polling starts.
- **B2** — `shell` refuses a foreground `sleep` ≥ 30 s with a message pointing at
  background + `shell_output{wait_s}` (the `sleep 115; echo ok` idiom).
- **B5** — a usage summary on stderr at the end of a one-shot run (rounds,
  prompt/completion/cached tokens, wall time). The 28/11 Haiku bench showed
  tentacle at ~1.7× pi's input tokens on long tasks; B5 makes that measurable per run.

Out of scope: the Q6 re-run measurement (the orchestrator runs it after merge).
Constraint: `feat/job-rows-s1` later adds description/callId metadata to the same
job code (`packages/tools/src/background.ts`, `packages/exec/src/background.ts`,
`packages/core/src/jobs.ts`) — the diff there stays minimal and additive.

**Repro** (2026-11-29, on `fd2487c0`, `.tentacle/tmp/shell-wait-and-usage/repro.ts`):

```ts
import { BackgroundJobs } from "../../worktrees/shell-wait-and-usage/packages/exec/src/background.ts";
import { HostExecution } from "../../worktrees/shell-wait-and-usage/packages/exec/src/host-execution.ts";
import { shellOutputTool } from "../../worktrees/shell-wait-and-usage/packages/tools/src/background.ts";
import { shellTool } from "../../worktrees/shell-wait-and-usage/packages/tools/src/builtins.ts";

const env = new HostExecution();
const jobs = new BackgroundJobs(env);
const ctx = { sessionId: "s", signal: new AbortController().signal, env, jobs } as never;
console.log("B1 parsed:", JSON.stringify(shellOutputTool.inputSchema.safeParse({ job_id: "bg-1", wait_s: 5 }).data));
const job = jobs.start("sleep 1; echo done");
const t0 = Date.now();
const r = await shellOutputTool.execute({ job_id: job.id, wait_s: 5 } as never, ctx);
console.log(`B1 returned after ${Date.now() - t0} ms:`, JSON.stringify(r.content));
const t1 = Date.now();
const s = await shellTool.execute({ command: "sleep 2; echo ok" }, ctx);
console.log(`B2 'sleep 2; echo ok' ran ${Date.now() - t1} ms:`, JSON.stringify(s.content));
jobs.dispose();
```

```
B1 parsed: {"job_id":"bg-1"}
B1 returned after 0 ms: "[bg-1 · running]\n(no new output)"
B2 'sleep 2; echo ok' ran 2092 ms: "exit=0\nok"
```

`wait_s` is stripped and the read returns at once; a foreground sleep runs. B5: the
one-shot loop (`packages/cli/src/main.ts:2538-2555`) writes no summary — `[usage]`
occurs in `packages/cli/src` only in `usage-report.ts` (`tentacle logs --usage`).

## Implementation

*— claude-opus-5-5, 2026-11-29* · **APPROVED** (owner delegated the details 2026-11-29; no choice below touches an AGENTS §7 trust rule)

### Load-bearing assumption

**`shell_output` can wait on a job without consuming its output until it returns**,
so that an interrupted wait loses nothing and an output chunk that lands between
"check" and "sleep" is never missed. It holds if the tool can (a) subscribe to the
job's exit and output BEFORE its first read, and (b) read only once it wakes.
(a) exit: `JobController.onExit` exists (`packages/core/src/jobs.ts:70`) and fires
from `finish` (`packages/exec/src/background.ts:278-288`); output: no hook today —
both stream pumps append through one sink pair at `packages/exec/src/background.ts:175-176`,
so ONE additive optional `onOutput` notified there covers every chunk. (b) `read`
is the only cursor-moving call (`background.ts:193-199`, `readNew` at `:64-69`).
Exit vs drain: measured — at `onExit`, the output was complete in 20/20 runs of
`seq 1 50000; echo LAST >&2; echo END` (`.tentacle/tmp/shell-wait-and-usage/exit-drain.ts`:
`runs=20 output-incomplete-at-onExit=0`); a real-process test pins it (T-B1.9).

### Preconditions

- ONE live `JobController` implementation serves the tools: `BackgroundJobs`
  (`packages/exec/src/background.ts:148`), built at `packages/cli/src/wiring.ts:987`
  and handed to the tools via `ctx.jobs` (`packages/agent/src/agent.ts:1512`,
  `packages/core/src/tool.ts:177`). The other implementer, `remoteJobsView`
  (`packages/cli/src/local-runtime.ts:258`), is a client-side view the tools never
  get — an OPTIONAL interface member leaves it untouched.
- `shell_output` holds the write key `job:<id>` (`packages/tools/src/concurrency.ts`,
  `jobCursorConcurrency`): two waits on one job serialize; a wait runs in parallel
  with other calls of its round.
- `ToolContext.signal` exists (`packages/core/src/tool.ts:172`): the user's cancel
  reaches a blocking tool.
- The permission gate runs BEFORE input validation and execution:
  `authorizeCall` → `gate.authorize` (`packages/agent/src/agent.ts:3500`), then
  `ToolRegistry.execute` parses (`packages/tools/src/registry.ts:96`) and runs
  (`:105`). So a B2 refusal (in a refine or in `execute`) comes after an ask; a
  pre-gate refusal would need the agent loop (load-bearing) — not done (D4).
- One-shot runs the agent in-process, no Ink, no RPC (`packages/cli/src/main.ts:2519-2552`):
  B5 writes to `err` exactly like the existing traces; no §7 terminal or
  TUI-over-RPC rule is involved.
- Per-model-call usage reaches that loop as `{type:"usage", usage, round?, final?}`
  (`packages/agent/src/agent.ts:516-528`), yielded once per round (`:1808`) and once
  for the forced final report (`:2202-2207`); `Usage` = `promptTokens` (cache hits
  included), `completionTokens`, `cachedPromptTokens?` (absent = not reported,
  never 0 — `packages/core/src/model.ts:224-236`). Children: `subagent_usage`
  `{promptTokens, completionTokens}` (`agent.ts:545-550`, mapped at `:643`).
- The arithmetic already exists, pure and tested: `usageTotals(rows)`
  (`packages/cli/src/usage-report.ts:71-86`) — sums, `cachedRows` counts only rows
  that reported a cache split. The one-shot reuses it (single source of truth with
  `logs --usage`).
- No protocol, wire or on-disk change: tool input schemas are not `@tentacle/protocol`
  schemas, and the one-shot persists nothing new. No `protocol.d/` note.

### Design

#### Orchestrator decisions

- **D1 — wait mechanism: an optional `onOutput` subscription (recommended, taken)**
  over tool-side polling of `read()`. Polling needs no exec change but consumes the
  cursor before the wait ends (an interrupted wait loses that output for the model)
  and adds latency. The subscription is ~15 additive lines in exec + 6 in core.
- **D2 — `until: "output" | "exit"`, default `"output"`.** The approved spec
  (return on new output or exit) is the default; `until: "exit"` ignores output and
  returns only on exit/timeout — for a chatty job (a backgrounded build or suite)
  the default would return on every chunk and recreate the poll loop. One enum,
  same code path.
- **D3 — cap 600 s (the eval's figure), CLAMPED, not rejected.** A rejected
  `wait_s: 900` costs a round; a clamp says so in the result header. `wait_s`
  absent or 0 = today's immediate read, byte-identical.
- **D4 — B2 refuses (does not rewrite or cap)** a FOREGROUND command whose
  standalone `sleep` statements sum to ≥ 30 s; checked in `shell.execute` before
  `env.exec`. A rewrite would run a command the user did not approve. The
  refusal comes after the ask (Preconditions): the cost is one approved-then-refused
  call, accepted over touching the agent loop. It is UX, not security (a §7
  daemon-side check never is): `sh -c 'sleep 60'` or a loop gets through, and
  that is fine. A background `sleep 60` is allowed — the documented escape hatch
  for a deliberate wait (`shell{run_in_background}` + `shell_output{until:"exit"}`).
- **D5 — B5 is always on, one stderr line, stable `key=value`** so the Q6 mining
  can grep it; the arithmetic is `usageTotals`. Wall time starts at the one-shot
  branch entry (`main.ts:2511`), i.e. what the user waited (MCP connect included).
- **D6 — the `shell` description and kill note are rewritten**: a command that
  terminates on its own (tests, builds, `tsc`) runs in the FOREGROUND with a larger
  `timeout`; `run_in_background` is for processes that keep running; wait on a job
  with `shell_output{wait_s}`, never `sleep`.

#### B1 — `shell_output{ wait_s?, until? }`

- core (`jobs.ts`, after `onExit` at `:70`): optional
  `onOutput?(listener: (jobId: string) => void): () => void` — "output was
  appended to a job; read it with `read`". Nothing else in the interface changes.
- exec (`background.ts`): a private `outputListeners` set; the two sinks at
  `:175-176` become one local `append` that does `job.output.append(s)` then
  notifies (each listener in try/catch: a throwing observer must never stop a
  pump, as at `:182-188`); `onOutput` mirrors `onExit` (`:250-255`). No change to
  `Job`, `snapshot`, `start`'s signature or `read`.
- tools (`background.ts`): schema adds `wait_s: z.number().nonnegative().optional()`
  and `until: z.enum(["output","exit"]).optional()`, with descriptions. A helper
  `waitForJob(jobs, id, {until, timeoutMs, signal})` in the same file:
  1. subscribe `onExit` (and `onOutput` when `until === "output"`) — FIRST;
  2. `until: "output"`: `read(id)`; unknown → error; non-empty output or not
     running → unsubscribe and return it (no wait). `until: "exit"`: check status
     with `list()` (no cursor move); not running → read and return;
  3. otherwise await the first of: an output event for `id` / an exit event for
     `id` / the timer / `signal` abort; unsubscribe, clear the timer;
  4. aborted → `{content: "[<id> · wait interrupted]", isError: true}` WITHOUT a
     read (nothing consumed beyond step 2's empty read); else `read(id)` once.
  Header: `[<id> · <status> · waited <n>s]`, plus ` (wait_s capped at 600)` when
  clamped and ` · wait ended at the timeout` on timeout. `onOutput` missing on the
  controller with `until: "output"` → no wait (today's read) and the header says
  `wait unsupported here`, never a silent full-length block.
- tool description: add "Pass `wait_s` (≤ 600) to block until new output, the
  job's exit (`until: \"exit\"`: only the exit) or the timeout — instead of `sleep`."

#### B2 — sleep guard

New pure module `packages/tools/src/sleep-guard.ts`:
`foregroundSleepSeconds(command): number` = the sum of `sleep N[s|m|h|d]`
statements that stand alone, i.e. preceded by start / `;` / `&&` / `||` / newline
and followed by `;` / `&&` / `||` / newline / end (the mining regex of
`deepseek-efficiency.md:215`, extended with units and `||`). Not matched: `sleep N &`,
`alpine sleep 60`, `do sleep 5` (loop bodies: a readiness loop is legitimate),
`sleep $N`. `SLEEP_GUARD_S = 30`. In `shellTool.execute`'s foreground branch,
before `env.exec` (`builtins.ts:620`): if ≥ 30 → `isError: true`,
`refused: a foreground sleep of <n>s blocks the turn. To wait on a background job use shell_output({ job_id, wait_s }); a command that ends on its own runs in the foreground with a larger timeout.`

#### B5 — usage summary

New pure module `packages/cli/src/run-usage.ts`: `RunUsage` with `push(event: AgentEvent)`
(collects `usage` events as `UsageRow`s — `ts` from the injected clock — and sums
`subagent_usage`) and `line(wallMs): string` built on `usageTotals`:

```
[usage] rounds=12 prompt=345678 cached=300000 completion=4321 wall=134.2s
```

- `cached=—` when no round reported a split; ` cachedRounds=11/12` appended when
  only some did (never a sum presented as complete);
- ` subagentCalls=3 subagentPrompt=… subagentCompletion=…` only when > 0;
- no usage event at all → `[usage] rounds=0 (the provider reported no usage) wall=…s`.

`AnswerSplit` (`packages/cli/src/render.ts:140`) gets one public
`trailer(text): string` = its private `freshLine(text)` (`:245-254`), so the line
never glues to a mid-line trace. `main.ts` one-shot: `now()` at `:2511`, `usage.push(event)`
in the loop at `:2538`, and in `finally` (`:2551`, before `mcp.dispose()`)
`err(split.trailer(usage.line(now() - start)))` — every exit path: success,
model error (after the `[error]` line), SIGINT cancel.

### Files

1. `packages/core/src/jobs.ts` — optional `onOutput` (+ doc comment). Additive.
2. `packages/exec/src/background.ts` — listener set, `onOutput`, notify in the sink at `:175-176`.
3. `packages/tools/src/background.ts` — schema, `waitForJob`, `shell_output` execute + description.
4. `packages/tools/src/sleep-guard.ts` (new) and `packages/tools/src/builtins.ts` — guard + `shell` / `run_in_background` / `timeout` descriptions + kill note (`:597`, `:604`, `:633`).
5. `packages/cli/src/run-usage.ts` (new), `packages/cli/src/render.ts` (`trailer`), `packages/cli/src/main.ts` (one-shot wiring).
6. `changelog.d/shell-wait-and-usage.added.md` — one bullet covering B1/B2/B5.

Merge note for `feat/job-rows-s1`: in the three job files this branch adds one
interface member, one listener set + method, and rewrites only lines 175-176 of
`start()`; it never touches `Job`, `snapshot()`, `BackgroundJob` or `start`'s signature.

### Failure modes

| Case | Convergence |
|---|---|
| Output lands between the first read and the wait | subscribed before the read: the event wakes the wait (T-B1.4) |
| User cancel mid-wait | resolves at once, no read: the output stays for the next `shell_output` (T-B1.5) |
| Job exits mid-wait | exit wakes it; output drained at `onExit` (measured 20/20; T-B1.9 real process) |
| Job killed / unknown id / already exited | immediate answer, as today (T-B1.6/7) |
| Chatty job, default `until` | returns per chunk — by spec; `until:"exit"` is the answer, named in the description |
| `wait_s` huge / negative / non-number | clamped to 600 / schema error / schema error (T-B1.8) |
| Controller without `onOutput` | no wait, header says so (T-B1.10) |
| Listener throws inside exec | caught; pumps and other listeners continue (T-B1.11) |
| Wait leaks its subscriptions/timer | every exit path unsubscribes (T-B1.12: listener count back to 0) |
| A user's steer while a wait blocks | **wakes the wait at once** (`shell_output{wait_s}` returns `[id · wait interrupted: the user sent a message]`, no read; the job keeps running, the steer is injected at the next round) — docs/feat/steer-wakes-wait.md. Esc still cancels |
| B2 false positive (`sleep 30` meant) | one error result naming the alternative; background sleep is allowed |
| B2 false negative (`sh -c 'sleep 60'`, loops) | runs as today; UX guard, not security (D4) |
| B5: provider reports no usage / partial cache | explicit text (`rounds=0 …`, `cached=—`, `cachedRounds=k/n`), never a fabricated 0 |
| B5: run fails or is cancelled | summary still written, after the `[error]` line, from `finally` |
| B5: tool-result summarizer model calls (`result-pipeline.ts:260`) and background sub-agents still running after the turn | not counted (they yield no `usage` into this loop) — stated in the changelog bullet's wording ("the session's model rounds"); follow-up if Q6 needs them |
| B5: stdout contract | stdout still exactly the answer (T-B5.4) |

### Tests

Red first (§9): every test below is written and shown failing on the current code
on its ASSERTION (not an import error — create empty stubs first where a new module
is imported), then made green. Non-vacuity by mutation is listed per group.

**B1** — new `packages/tools/test/shell-wait.test.ts`, own small fake
`JobController` with `emitOutput(id, text)` / `exit(id, code)` (do not extend
`builtins.test.ts`'s `fakeJobs`, which job-rows-s1 may touch); waits synchronised
on events, never sleeps; timeout paths use `wait_s: 0.05`.
1. new output after the call starts → returns it, status running (test timeout 2 s with `wait_s: 30` proves the early return);
2. exit → returns status + exit code; 3. `until:"exit"` ignores output events, returns on exit with all output;
4. output emitted in a microtask right after the first empty read is not missed;
5. abort mid-wait → `wait interrupted`, and the next plain read still returns the output (cursor untouched);
6. already-exited job and output already buffered → immediate; 7. unknown job → error;
8. `wait_s: 10000` → header `capped at 600` (no real wait: exit emitted at once); `wait_s` absent → byte-identical to today's `[id · running]\n(no new output)`;
10. controller without `onOutput` → immediate, header `wait unsupported here`;
12. after each path, the fake's listener counts are 0.
`packages/exec/test/background.test.ts` (existing fake handle): 11. `onOutput` fires per stdout AND stderr chunk with the job id; unsubscribe stops it; a throwing listener does not stop the pump. Real process: 9. `BackgroundJobs(new HostExecution())` + `shell_output{until:"exit", wait_s: 10}` on `seq 1 50000; echo END` → contains `END`.
Mutations: move the subscribe after the first read (+ an `await`) → 4 fails; read before checking abort → 5 fails; drop the notify in exec → 1 and 11 fail.

**B2** — new `packages/tools/test/sleep-guard.test.ts`: refused `sleep 60`, `sleep 115; echo ok`, `cd x && sleep 30` (boundary), `sleep 20; sleep 20`, `sleep 1m`, `true || sleep 45`; allowed `sleep 29`, `sleep 60 &`, `docker run alpine sleep 60`, `for i in 1 2; do sleep 20; done`, `sleep $N`, `sleep 0.5`. Tool level: a refused command never reaches `env.exec` (fake env records calls); `run_in_background: true` + `sleep 60` starts a job. Mutation: threshold `> 30` → the boundary case fails.

**B5** — new `packages/cli/test/run-usage.test.ts` (pure, injected clock): sums; `final` round counted; `cached=—` / `cachedRounds=2/3` / full; sub-agent fields only when > 0; zero-usage line; `trailer` adds `\n` only mid-line. End-to-end in `packages/cli/test/output-streams.test.ts` (its mock server at `:81`): SSE turns carrying an OpenAI `usage` chunk (`prompt_tokens`, `completion_tokens`, `prompt_tokens_details.cached_tokens`, read at `packages/providers/src/openai-provider.ts:566-571`) → stderr ends with `[usage] rounds=2 prompt=… cached=… completion=… wall=` (regex on wall), and T-B5.4: stdout still exactly `The answer is 42.\n`. Mutation: drop the `finally` write → e2e fails; route the line to `out` → T-B5.4 fails. Any existing test pinning the one-shot's exact stderr is updated and listed in Execution.

Gate before done: `bun run check` (lint baseline clean).

## Execution

*— claude-opus-5-5, 2026-11-29* (resumed a stopped DeepSeek run: its B1/B2 production edits were in the working tree; kept, after review, with the two fixes below)

**Load-bearing check re-run:** `exit-drain.ts` → `runs=20 output-incomplete-at-onExit=0`. Holds.

**As built, in order**
1. core `packages/core/src/jobs.ts` — optional `onOutput` on `JobController` (as planned).
2. exec `packages/exec/src/background.ts` — `outputListeners` set; the two pump sinks are one `append` that writes to the buffer and then notifies (try/catch per listener); `onOutput` mirrors `onExit`.
3. tools `packages/tools/src/background.ts` — `wait_s` / `until` schema, `readResult` (today's formatting, extracted), `waitForJob` (subscribe → first read/`list()` → race event/timer/abort → one read). `wait_s` absent/0 → today's path, byte-identical.
4. tools `packages/tools/src/sleep-guard.ts` (new) + `builtins.ts` — guard in the foreground branch before `env.exec`; `shell` / `run_in_background` descriptions and the kill note rewritten (D6).
5. cli `packages/cli/src/run-usage.ts` (new), `render.ts` (`AnswerSplit.trailer` = `freshLine`), `main.ts` one-shot (`startedAt` after the prompt check, `runUsage.push` in the loop, the line written in `finally`).
6. `changelog.d/shell-wait-and-usage.added.md`.

**Drift from Implementation (and why)**
- **Bug found and fixed (tools):** the inherited `waitForJob` copied `jobs.onOutput` into a local and called it detached. On the real `BackgroundJobs` that loses `this` → `TypeError` on every default-mode wait. The fake controller (closures) hid it. It now calls `jobs.onOutput(...)` as a method. Caught by a test that was not in the plan, **T-B1.9b** (real process, default `until`: `sleep 0.2; echo hi; sleep 30` → returns `hi`, running).
- **Bug found and fixed (B2):** the inherited regex accepted a lone `&` and `|` as separators, so `sleep 60 &` was refused. The separators are now exactly `;` / `&&` / `||` / newline, as the plan says. Red first: `allowed: "sleep 60 &"` and `"sleep 60 & echo started"` failed, then passed.
- **B5 field name:** `subagentRounds` instead of the plan's `subagentCalls`. `subagent_usage` is emitted once per CHILD MODEL ROUND (`packages/agent/src/subagent.ts:697-704`), not once per call, so "calls" would mislabel it.
- **B5 after an error:** `AnswerSplit.error()` does not advance the stderr cursor, and its line always ends in `\n`. So on the failure path the summary is written as-is (not through `trailer`), which avoids a stray blank line.
- **Red-first caveat:** B1/B2 production code predated these tests (the stopped run wrote it first). Red was therefore shown by putting back the old behaviour: `wait_s` forced to 0 (the pre-change path) → 10/11 shell-wait tests fail on their assertions (T-B1.7 "unknown job" passes on both by nature). B5 was red against empty stubs: 6/6 failing on assertions.
- Test placement: T-B1.11 is in `packages/exec/test/background.test.ts`; T-B1.9/9b import exec by relative path (`../../exec/src/index.ts`; tools does not depend on exec — precedent: `packages/client/test/permission-share.test.ts`). B2's tool-level boundary (`cd x && sleep 30` refused, `sleep 29` runs) is in `sleep-guard.test.ts`, because the `>=` lives in `builtins.ts`.
- Extra failure-mode test (not in the plan): a one-shot against the closed port `127.0.0.1:1` → exit 1, stdout empty, stderr `[error] …\n[usage] rounds=0 (the provider reported no usage) wall=…s\n`.
- Existing test touched: `packages/cli/test/output-streams.test.ts`. Its mock SSE turns now carry an OpenAI `usage` chunk; the original one-shot test's assertions are unchanged (they still pass).

**Mutations (each reverted afterwards)**

| Mutation | Result |
|---|---|
| `wait_s` forced to 0 (old behaviour) | 10/11 shell-wait tests fail |
| output subscribe moved after the first read + `await` | T-B1.4 fails (only it) |
| `jobs.read(id)` before the abort check | T-B1.5 fails (+1, 3, 4, 9) |
| exec notify dropped (loop over `[]`) | T-B1.11 fails; T-B1.9b times out. T-B1.1 uses the fake, so it is unaffected (plan said "1 and 11") |
| B2 `>= 30` → `> 30` | the tool-level boundary test fails |
| B5 `finally` write dropped | B5 e2e fails |
| B5 line routed to `out` | B5 e2e and the original stdout test fail |

**Evidence:** `bun test` on the 6 touched files → `103 pass, 0 fail`. `bunx biome check` on the 13 changed files → clean. Per-package `tsc -p packages/{cli,tools}` shows no error in a changed line; the errors it does show (tui, auto-accept, protocol path resolution) appear only when one package's config runs alone. The whole-repo gate is left to the orchestrator's script.
**No protocol / persistence change**, so no `protocol.d/` note and `protocol.json` was not regenerated.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same model as the planner, different from the executor)

**Verdict: APPROVE** — no HIGH/MEDIUM finding.

- **Gate (narrow + static):** touched files `shell-wait`, `sleep-guard`, `run-usage`, `output-streams`, `exec/background` → 76 pass / 0 fail; `bun run lint` clean (2852 files); `bun run typecheck` clean (all four tsc). Full `bun run test` not re-run by this reviewer.
- **Mutations (all caught, then reverted; `git status` clean):** drop the exec notify → T-B1.1, T-B1.4, T-B1.9b, T-B1.11 fail; remove the post-wait abort check → T-B1.5 fails; skip the `onOutput` subscribe → T-B1.1/4 fail; threshold 31 → the `cd x && sleep 30` boundary + the tool-level test fail; drop the `finally` summary → both B5 e2e tests fail.
- **Attacks tried:** (1) subscription leak on every early return (unknown id, pre-aborted, already exited, `until:"exit"` finished) — each path calls `stop()`; holds. (2) exit/output landing between the check and the wait — subscribed first, `woke` resolves even if fired before the `await`; holds. (3) §7 invariants — no protocol/persistence/peer/terminal change; the B5 line goes to `err` in the no-Ink one-shot only; `remoteJobsView` untouched by the optional member; holds. (4) `subagent_usage` semantics — emitted once per child `usage` event (`subagent.ts:697-701`), so `subagentRounds` is the honest label (the plan said `subagentCalls`; the drift is the better name).
- **LOW (not blocking):** `sleep-guard.ts:34` treats a newline as a statement separator, so a MULTI-line readiness loop (`do\n  sleep 30\ndone`) is refused while the one-line form is allowed — inconsistent with the module comment's "loop bodies are left alone"; recoverable in one round (`sleep 29`), UX-only.
- **Executor behaviour:** implemented the plan as written; only drift found is the label above.
