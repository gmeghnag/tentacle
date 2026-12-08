# feat/steer-wakes-wait — a queued user message wakes a blocking `shell_output` wait

> **Status:** implementation (APPROVED)
> **Branch:** `feat/steer-wakes-wait`
> **Type:** feat · **Size:** M · **Blast:** load-bearing (the agent loop's tool context + `Session`'s steering queue; no protocol, persistence or daemon change) · **Suited:** Opus executes; fresh-context Review mandatory (red-team the steering window and "a steer is not a cancel")
> **Changelog:** `changelog.d/steer-wakes-wait.changed.md` (written by the executor)

## Context

*— claude-opus-5-5, 2026-12-08*

Owner 2026-12-08 («fallo partire»), `TODO.md` «Open follow-ups» item
**feat/steer-wakes-wait**; debt recorded in `docs/feat/shell-wait-and-usage.md:237`
(«wake waits on an enqueue — needs an agent-loop signal»).

**Problem.** When the model blocks in `shell_output{wait_s}` (cap 600 s,
`packages/tools/src/background.ts:27`), a user message sent meanwhile goes into
the steering queue (`session/enqueue` → `HostedSession.enqueue`,
`packages/daemon/src/hosted-session.ts:5868` → `Session.enqueue`,
`packages/agent/src/session.ts:345`) and is drained only at the next round
boundary (`packages/agent/src/agent.ts:1810-1814`). The wait wakes only on job
output/exit, the timeout or the turn's abort (`background.ts:117-141`,
`:166-172`), so the steer waits up to 10 minutes. The user's only lever today
is Esc — a cancel, which throws the turn away.

**Goal.** A queued user message WAKES the wait at once: the tool returns
`[<id> · wait interrupted: the user sent a message]` (not an error; the job
keeps running; the read cursor is untouched so the output stays for the next
read), the loop injects the steer at that boundary and the model answers.
A steer is not a cancel: Esc/stop keeps its meaning. TUI, phone, `serve` and
pod all deliver it, because the wake lives agent-side behind the one
`Session.enqueue` every path already calls.

**Repro** (2026-12-08, this branch = `main` at `25bd0cd9`, from
`.tentacle/tmp/steer-wakes-wait/`, `wait_s: 3` instead of 600 for speed):

```ts
// repro.ts — a Session over a fake JobController whose job never writes.
import type { BackgroundJob, ChatMessage, ChatRequest, ExecutionEnvironment,
  JobController, ModelProvider, StreamEvent } from "@tentacle/core";
import { Agent, Session } from "@tentacle/agent";
import { ToolRegistry, shellOutputTool } from "@tentacle/tools";

const job: BackgroundJob = { id: "bg-1", command: "x", startedAt: 0, status: "running", exitCode: null };
const jobs = {
  start() { throw new Error("unused"); },
  read: (id: string) => (id === "bg-1" ? { job, output: "" } : undefined),
  list: () => [job], kill: () => false,
  onExit: () => () => {}, onOutput: () => () => {},
} as unknown as JobController;
let t0 = 0;
class Rec implements ModelProvider {
  readonly id = "rec"; turn = 0;
  readonly seen: { at: number; msgs: ChatMessage[] }[] = [];
  async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push({ at: Date.now() - t0, msgs: req.messages.map((m) => ({ ...m })) });
    if (this.turn++ === 0) {
      yield { type: "tool_call", toolCall: { id: "c1", name: "shell_output",
        arguments: JSON.stringify({ job_id: "bg-1", wait_s: 3, until: "exit" }) } };
      yield { type: "done" }; return;
    }
    yield { type: "text", delta: "ok" }; yield { type: "done" };
  }
}
const env: ExecutionEnvironment = { id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""), writeFile: () => Promise.resolve() };
const model = new Rec();
const session = new Session(new Agent({ model, tools: new ToolRegistry().register(shellOutputTool), env, jobs }));
t0 = Date.now(); let steerAt = 0;
for await (const ev of session.send("go")) {
  if (ev.type === "tool_start") {
    setTimeout(() => { steerAt = Date.now() - t0; session.enqueue("stop waiting, answer me"); }, 200);
  }
}
const r2 = model.seen[1];
console.log(`steer queued at ${steerAt} ms; next model round at ${r2?.at} ms; delay ${(r2?.at ?? 0) - steerAt} ms`);
console.log(r2?.msgs.slice(-2).map((m) => `${m.role}: ${String(m.content).slice(0, 60)}`));
```

Output (`bun repro.ts`):

```
steer queued at 206 ms; next model round at 3007 ms; delay 2801 ms
[ "tool: [bg-1 · running · waited 3.0s · wait ended at the timeout]\n(", "user: stop waiting, answer me" ]
```

The steer waits for the whole `wait_s`. After the fix the delay must be
≲ a few ms and the tool line must read `[bg-1 · wait interrupted: the user sent a message]`.

## Implementation

*— claude-opus-5-5, 2026-12-08*

### Load-bearing assumption

**Every user steer, from every client and runtime, enters the running turn
through `Session.enqueue`, synchronously, and the loop takes it only through
`Session.drainSteering`.** So a listener fired inside `Session.enqueue` is ONE
wake for every path, and "a steer is pending" is exactly "`steering` is
non-empty".

- RPC: `Connection.enqueue` → `hosted.enqueue(...)` (`packages/daemon/src/connection.ts:1034`),
  which, for the running turn, calls `this.session.enqueue(text, voice, id)`
  (`hosted-session.ts:5868`) in one synchronous stretch (no await between
  `:5845` and `:5875`).
- The restart path re-seeds the same queue the same way (`hosted-session.ts:1722`).
- TUI, phone, `serve`, pod (`serve --stdio`) and the in-process worker all reach
  `HostedSession` over the same `RemoteClient` ↔ `Connection` stack (AGENTS §7
  «TUI always over RPC — one session path»); the only other `Session`
  constructions are the context probe (`session-host.ts:999`) and the session
  itself (`session-host.ts:2186`).
- The loop's drains all go through the `drain` closure over `drainSteering`
  (`agent.ts:1587-1594`; used at `:1726`, `:1811`, `:2139`, `:2245`, `:2356`),
  and `Session.drainSteering` empties `steering` with one splice (`session.ts:380-390`).
- `Session.unqueue` removes a still-queued steer (`session.ts:357-366`);
  `send` resets the queue to its seed at turn start (`session.ts:224-226`).

### Preconditions

- **The tool context is built once per turn** in `runTurn` (`agent.ts:1601-1613`)
  and spread into each call's ctx (`agent.ts:2732-2739`, `:2868-2875`). A
  turn-stable object placed there reaches every call of the turn, sequential or
  concurrent.
- **`waitForJob` already has the exact wake shape we need**: subscribe first,
  then check, then `Promise.race` on one `woke` promise (`background.ts:76-84`,
  `:117-141`, `:166-172`); every exit path runs `stop()` which unsubscribes
  (`:88-96`). An interrupted wait performs no `read`, so the cursor is untouched
  (`:97-100`, doc comment `:57-63`; pinned by `packages/tools/test/shell-wait.test.ts` test 5).
- **A sub-agent drives its own `runMessages` with its own inbox drain**
  (`packages/agent/src/subagent.ts:685-695`) and therefore builds its own tool
  context: the parent's wake never reaches a child's tool. A user steer while a
  FOREGROUND child runs already detaches it at once (`hosted-session.ts:5875`,
  `detachForeground`) — that wait is already "woken".
- **Don't serialize the RPC peer** (AGENTS §7): the change adds no await, lock
  or queue to `Connection`; `Session.enqueue` stays synchronous.
- **Persistence untouched**: no new state is stored; the wake is transient and
  derived from the queue the daemon already persists (`persisted-session.ts:52-55`).
- **No protocol change**: no new method, field or update kind.

### Design

**One seam, push-side, next to the queue it describes.**

1. `@tentacle/core` (`packages/core/src/tool.ts`, beside `jobs` at `:177`):
   ```ts
   /** A user message queued for the running turn (docs/feat/steer-wakes-wait.md). */
   export interface SteerWake {
     /** A steer is queued and not yet drained into the loop. */
     pending(): boolean;
     /** Called once per steer queued from now on; returns the unsubscribe. */
     onSteer(listener: () => void): () => void;
   }
   ```
   `ToolContext` gains `readonly steer?: SteerWake` — absent outside a
   `Session` (one-shot runs, sub-agents, tests): then nothing wakes, as today.
   Placed right after `jobs` (not at the interface's tail, where the browser
   task's `browserSecrets` lives) to keep merge hunks apart.
2. `Session` (`packages/agent/src/session.ts`): a private
   `steerListeners = new Set<() => void>()` and one turn-independent
   `SteerWake` object: `pending: () => this.steering.length > 0`,
   `onSteer` adds/removes from the set. `enqueue` pushes first (as today), THEN
   calls each listener in a `try/catch` (a throwing listener must never make
   `enqueue` throw after `HostedSession` recorded the id). `drainSteering`,
   `unqueue` and `send`'s reset are unchanged — `pending()` reads the queue, so
   there is no second state to keep in step. `send` and `resume` pass
   `steer: this.steerWake` in their `RunOptions`.
3. `Agent` (`packages/agent/src/agent.ts`): `RunOptions` (`:170`) gains
   `readonly steer?: SteerWake`; `runTurn` adds
   `...(opts.steer ? { steer: opts.steer } : {})` to `toolContext` (`:1601`).
   Nothing else in the loop changes: the woken tool returns, the round ends
   normally, and the existing drain at `:1811` injects the steer before the
   next model round.
4. `waitForJob` (`packages/tools/src/background.ts`): `WaitOptions` gains
   `readonly steer?: SteerWake`; the tool passes `ctx.steer` through like
   `ctx.signal` (`:217`). In step 1 (subscribe first) add
   `steer.onSteer(() => { steered = true; wake(); })` to `unsubs`. Precedence
   (D3): cancel > immediate answer > pending steer > block.
   - The cancel check stays FIRST (`:139`, unchanged).
   - Step 2 (`:143-164`) is unchanged: buffered output, an ended job or an
     unknown id still answer at once — they never block, so they need no wake
     and no output is hidden behind a steer.
   - Only on the path that WOULD block (just before step 3, `:166`):
     `if (opts.steer?.pending()) return steeredResult()` — a steer queued during
     the model's round (after the boundary drain, before this call started)
     must not wait for the round after.
   - After the race (`:170`): `aborted` → `interrupted()` (unchanged); else
     `steered` → `steeredResult()`; else `settle(...)` (unchanged).

   `steeredResult()` = `stop()` + `{ content: \`[${id} · wait interrupted: the user sent a message]\`, isError: false }`
   — no `read`, so the cursor is untouched; the job is not touched.
   `wait_s` absent/0 is the unchanged immediate read (never consults `steer`).

**Why not an `AbortSignal`.** A per-turn `AbortController` aborted on enqueue
must be renewed on every drain/unqueue/reset (three places to keep in step with
the queue, and a stale-signal race at each). `pending()` + `onSteer` reads the
queue itself and mirrors the `jobs.onExit`/`onOutput` subscriptions the same
function already uses.

**Other waits on this wake (named, decided).**
- `shell_output{wait_s}` — **in** (this task).
- `agent_task` foreground — already woken by a steer (`detachForeground`,
  `hosted-session.ts:5875`); no change.
- Foreground `shell` (up to its own `timeout`) — **out**: waking it means
  killing the command, and a steer is not a cancel. The `sleep` guard already
  steers long sleeps to `shell_output{wait_s}` (`builtins.ts:656-661`).
- A background sub-agent's own `shell_output` wait, woken by `agent_control`
  / `session/subagent_message` into its inbox (`subagent.ts:685`) — **out**,
  follow-up: the child's inbox would implement the same `SteerWake` and be
  passed in its `runMessages` opts (cheap, but it touches the sub-agent
  runtime; not asked for).

#### Orchestrator decisions

*(delegated by the owner 2026-12-08; none weakens an AGENTS §7 trust rule)*

- **D1 — seam:** `SteerWake { pending, onSteer }` on `ToolContext`, owned by
  `Session` (recommended), over an `AbortSignal` renewed at each drain (more
  state, more races) or a daemon-side hook (would fork per runtime and miss the
  in-process `Session` tests).
- **D2 — result:** `isError: false`, text `[<id> · wait interrupted: the user sent a message]`,
  no read, job untouched. Cancel keeps `[<id> · wait interrupted]`, `isError: true`
  (byte-identical to today).
- **D3 — precedence:** cancel > immediate answer (output/exit/unknown) > pending
  steer > block. Output that is already there is returned, not hidden behind
  the steer.
- **D4 — an unqueued steer:** if the user takes the steer back (`unqueue`)
  after it woke a wait, the wait has already returned; the model sees the
  "user sent a message" line with no message at the boundary and simply
  re-waits. Accepted (one extra round, no loss); not worth a "retract" path.
- **D5 — scope:** `shell_output` only; children and foreground `shell` as
  above. No protocol, daemon, client, TUI or phone change.
- **D6 — changelog:** user-visible → `changelog.d/steer-wakes-wait.changed.md`:
  «**A message sent while the agent waits on a background job is answered at
  once.** `shell_output` waits (up to 10 min) now end as soon as you write;
  the job keeps running and its output is still read later. Esc still cancels.»

### Files

In dependency order; the browser-ask-switch task (permission asks, ask UI,
maybe `hosted-session.ts`) touches none of these source files:

1. `packages/core/src/tool.ts` — `SteerWake` + `ToolContext.steer` (after `jobs`). Export rides the existing `export *`.
2. `packages/agent/src/session.ts` — listener set, `steerWake`, fire in `enqueue`, pass in `send`/`resume`.
3. `packages/agent/src/agent.ts` — `RunOptions.steer`, one spread into `toolContext`.
4. `packages/tools/src/background.ts` — `WaitOptions.steer`, subscribe, pending check, `steeredResult`; update the `shell_output` description only if needed (not required).
5. Tests: `packages/tools/test/shell-wait.test.ts`, `packages/agent/test/steering.test.ts`.
6. `docs/feat/shell-wait-and-usage.md:237` — the debt row now points here (one cell).
7. `changelog.d/steer-wakes-wait.changed.md`.

NOT touched: `packages/daemon/**`, `packages/client/**`, `packages/protocol/**`, TUI, mobile, any permission/browser file.

### Failure modes

| Case | Convergence |
|---|---|
| Steer queued during the model's round (after the drain, before the call) | `pending()` at the would-block point → immediate steered result; drained at the next boundary |
| Steer and job output land together | whichever the race sees; a steered result does no read, so the output is in the next read — nothing lost |
| Two `shell_output` waits in one round (concurrent) | both subscribed; one enqueue wakes both (one listener each); both say the same line |
| Cancel (Esc / `session/cancel` / send-now interrupt) mid-wait | unchanged `[id · wait interrupted]`, `isError: true`; turn ends `cancelled` (`agent.ts:1795-1798`). Cancel is checked before steer |
| Cancel and steer at the same instant | `aborted` checked first after the race → cancel wins |
| No steer during the wait | no listener fires; byte-identical to today (output/exit/timeout) |
| Steer taken back (`unqueue`) before the wait blocks | `pending()` false → the wait blocks as normal |
| Steer taken back after it woke the wait | D4: model sees the line, no message; re-waits |
| A listener throws | caught in `enqueue`; the steer stays queued; other listeners still run |
| Wait leaks its steer subscription | every exit path runs `stop()` (it iterates `unsubs`); test pins listener count back to 0 |
| Enqueue while no turn runs | `HostedSession` rejects before `Session.enqueue` (`hosted-session.ts:5864-5866`); a local `Session` queues for the next `send`, which resets the queue — no listeners exist then |
| Send-now successor steers (`hosted-session.ts:5851-5860`) | never reach `Session.enqueue` → no wake; the current turn is being interrupted anyway |
| Restart resume re-seeds steers (`hosted-session.ts:1722`) | queue non-empty → a resumed `shell_output` call returns steered at once and the steers drain at the next boundary |
| Sub-agent tool waits | no `steer` in their context → unchanged (named follow-up) |
| Version skew (old client / old pod daemon) | no wire change; an old pod daemon simply keeps the old wait — no error |

### Tests

Red first on `main`'s code for each (§9); the executor shows each red on the
property's assertion, then green, and confirms non-vacuity by mutation
(remove the `onSteer` subscription → T2/T5 fail; swap the cancel/steer order →
T4 fails).

`packages/tools/test/shell-wait.test.ts` (its own `fakeJobs` + a ~15-line fake
`SteerWake` with `fire()`; sync on `until(...)`, never a sleep):

- **T1** steer mid-wait (`wait_s: 60`): `fire()` after the subscriptions are
  taken → resolves in < 1 s with exactly
  `{ content: "[bg-1 · wait interrupted: the user sent a message]", isError: false }`;
  `jobs.kill` never called; the job still `running`.
- **T2** output after the wake is still readable: `emitOutput("kept")` after the
  steered result, then a plain read → `[bg-1 · running]\nkept`; and `reads`
  shows no read was done by the steered wait.
- **T3** steer already pending at the would-block point → immediate steered
  result; but already-buffered output with a pending steer → the output (D3).
- **T4** cancel still cancels: abort + fire together → `[bg-1 · wait interrupted]`,
  `isError: true`.
- **T5** no wake without a steer: a wait with a `SteerWake` that never fires ends
  at the timeout (`wait_s: 0.05`) with the usual note; listener count is 0
  after every exit path (steered, cancelled, timeout, output).

`packages/agent/test/steering.test.ts` (its `RecordingProvider` + the repro's
fake controller, real `Session` + `shellOutputTool`):

- **T6** end-to-end: round 1 calls `shell_output{wait_s: 60}`; on `tool_start`
  the test `session.enqueue("answer me")` → round 2's request is recorded
  within 1 s of the enqueue, and its last two messages are the tool result
  `[bg-1 · wait interrupted: the user sent a message]` then `user: answer me`;
  a `steer` event was emitted; the turn ends normally (`end_turn`), the job
  was never killed.
- **T7** a cancel during the wait still ends the turn `cancelled` (no round 2).
- **T8** `unqueue` before the call blocks → no wake (the wait ends at its
  `wait_s: 0.05` timeout).

Gate before done: `bun run check` (typecheck → lint → test), baseline 5
opt-in skips, lint clean.

## Execution

*— claude-opus-4-5, 2026-12-08*

**Load-bearing check (re-run first, passed).** Every user steer enters the turn
through `Session.enqueue` synchronously — `HostedSession.enqueue`
(`packages/daemon/src/hosted-session.ts:5868`) calls `this.session.enqueue(...)`
in one stretch, and `Session.enqueue` (`packages/agent/src/session.ts`) only
pushes to `steering`/`voiceMarks`/`steeringIds` — and the loop takes it only
through the `drainSteering` closure (`agent.ts:1587-1594`, used at `:1726`,
`:1811`, `:2134`, `:2243`, `:2354`). No other production writer to `steering`
exists (the `send` reset from `opts.steering` is a seed, read by `pending()`
too). So `pending()` + a push listener is one wake for every runtime.

**Repro (before → after).** `.tentacle/tmp/steer-wakes-wait/repro.ts` (the doc's
script verbatim, `wait_s: 3`):

```
before: steer queued at 205 ms; next model round at 3007 ms; delay 2802 ms
        [ "tool: [bg-1 · running · waited 3.0s · wait ended at the timeout]\n(", "user: stop waiting, answer me" ]
after:  steer queued at 205 ms; next model round at 206 ms; delay 1 ms
        [ "tool: [bg-1 · wait interrupted: the user sent a message]", "user: stop waiting, answer me" ]
```

**As built (dependency order, as planned; no drift from the Implementation).**

1. `packages/core/src/tool.ts:170-176` — `SteerWake { pending, onSteer }`, and
   `ToolContext.steer?` right after `jobs` (`:185-191`).
2. `packages/agent/src/session.ts:117-131` — `steerListeners` +
   one turn-independent `steerWake` (`pending` reads `steering`; `onSteer`
   adds/removes); `enqueue` (`:364-379`) pushes first then fires each listener in
   `try/catch`; `send` (`:267`) and `resume` (`:349`) pass `steer`.
   `drainSteering`/`unqueue`/the `send` reset are untouched.
3. `packages/agent/src/agent.ts:179-184` — `RunOptions.steer`; `:1614` spreads
   `steer` into `toolContext`. The loop itself is unchanged.
4. `packages/tools/src/background.ts` — `WaitOptions.steer` (`:54-55`),
   `steered`/`onSteer` (`:84-92`), subscription in step 1 (`:153`),
   `steeredResult()` (`:111-114`, no read), the would-block `pending()` check
   (`:185-189`) and `steered` after the race, after `aborted` (`:198-200`);
   the tool passes `ctx.steer` through (`:245`).
5. `docs/feat/shell-wait-and-usage.md:237` — the debt row now states the wake;
   `changelog.d/steer-wakes-wait.changed.md` written.

Test additions beyond the plan's T1–T8: **T9** (`packages/agent/test/steering.test.ts`)
drives a probe tool that subscribes through `ctx.steer` and has a *throwing*
listener first — it pins the push side (`Session.enqueue` fires the listeners and
swallows a broken one), which T6 does not (its steer lands before the wait
blocks and is caught by `pending()`).

**Red before green (§9).** On unmodified production code: tools T1–T5 failed
(T1/T2/T4/T5 `until: timed out` — no subscription; T3 asserted the block) and
T6 `until: timed out` after 1502 ms; T7/T8 were green both ways (invariants they
pin). After the change: `bun test packages/tools/test/shell-wait.test.ts
packages/agent/test/steering.test.ts` → 27 pass, 0 fail. T9 was added after the
code was in place and mutation-checked below (MUT 4/5).

**Mutation checks (production file backed up to scratch, patched, tested,
restored — restored state re-run green).**

| Mutation | Result |
|---|---|
| MUT 1 `background.ts`: drop `opts.steer.onSteer(onSteer)` | T1, T2, T4, T5 fail (13 pass / 4 fail) |
| MUT 2 `background.ts`: check `steered` before `aborted` | T4 fails (16/1) |
| MUT 3 `background.ts`: drop the would-block `pending()` check | T3 fails (16/1) |
| MUT 4 `session.ts`: `enqueue` does not fire listeners | T9 fails (9/1) |
| MUT 5 `session.ts`: no `try/catch` around listeners | T9 fails (9/1; `enqueue` throws) |
| MUT 6 `agent.ts`: no `steer` in `toolContext` | T6, T9 fail (8/2) |

Note MUT 1 leaves T6 green: its steer is queued at `tool_start`, before the wait
blocks, so `pending()` catches it — hence T9 for the push side.

**Failure modes covered by tests:** T1 (steer mid-wait, job untouched, no kill),
T2 (no read by a steered wait; output kept), T3 (pending → no block; buffered
output wins, D3), T4 (cancel > steer), T5 (no steer → timeout; listener count 0
on the timeout and output paths; T2/T4 also assert 0 after steered/cancelled),
T6 (end-to-end latency < 1 s, the two messages, `steer` event, `end_turn`, no
kill), T7 (cancel → `cancelled`, no round 2), T8 (`unqueue` before the block →
no wake, timeout), T9 (push side + a throwing listener). Not tested directly:
two concurrent waits in one round (the design says both say the same line; each
would have its own subscription — unchanged behaviour otherwise); the restart
re-seed path (it goes through `enqueue`, so it lands in `pending()`).

**Gate.** Not run here (the orchestrator runs `bun run check`). Narrow runs:
the two test files 27/27 green; `bunx biome check` on all six changed source/test
files: clean. No protocol, daemon, client, TUI or persistence change, so no
`protocol.d/` note and `protocol.json` is untouched.


## Review

**Verdict: APPROVE-WITH-NITS** — no HIGH/MEDIUM. Fresh context, but the SAME model family as the planner (claude-opus-5-5); shared blind spots possible.

**Gate:** `bun run test` 25741 pass · 24 skip (opt-in only; diff adds no skip) · 0 fail; `bun run lint` clean (3342 files); `bun run typecheck` clean. Touched files: 27/27 pass.

**Premises:** `hosted-session.ts:5868` (sync `session.enqueue`, after the NoTurnRunning throw) TRUE; `:1722` restart re-seed TRUE; every loop round drains first (`agent.ts:1819`) TRUE; `Session.send`/`resume` are the only `runMessages` callers with a drain, both now pass `steer` TRUE; privacy: no IP/user/host/key path in the diff.

**Mutations (each reverted, `git status` clean after):** M1 drop `onSteer` subscribe → T1,T2,T4,T5 fail · M2 steer checked before abort → T4 fails · M3 drop `pending()` check → T3,T6 fail · M5 drop listener try/catch → T9 fails · M6 agent drops `steer` from ctx → T6,T9 fail.

**Findings (low):**
1. T6 (`steering.test.ts`) enqueues on `tool_start`, i.e. before `execute` runs, so it exercises the `pending()` path, not the push wake (still green under M1). The push wake is covered by T1 (unit) and T9 (real `Session`, probe tool). Nit: rename or add a `steer.count()`-synced variant.

**Attacks tried:** cancel+steer same instant (cancel wins, M2 proves it); output+steer together (steered does no read, output kept — T2); steer that never drains → infinite instant re-wake (no: every round drains at `agent.ts:1819`); send-now successor steers (never reach `Session.enqueue`, turn is being interrupted anyway); listener leak across turns (every exit runs `stop()`; T5 counts 0); unqueue after wake (D4, accepted). No §7 invariant touched: no await/lock in `Connection`, no persistence/protocol change.

**Executor:** diff matches the plan file-for-file; no drift found.

*— claude-opus-5-5, 2026-12-08*
