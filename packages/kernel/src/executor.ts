/**
 * The round executor (docs/feat/tentacle-devkit.md S2b): ONE executor for
 * tentacle and the devkit, moved from `@tentacle/agent`'s `agent.ts`
 * (`runToolCalls`, `runGroup`, the call phases) with tentacle's concerns as
 * hooks — `authorize` (tentacle: its `PermissionGate` over the ONE broker),
 * `transform` (tentacle: the result pipeline + spill), `laneOf` (tentacle: the
 * `agent_task` lane), `intercept` (tentacle: `context_reset`).
 *
 * Scheduling is `round-plan.ts` (`planRound`): a call alone is authorized,
 * run, and its result pushed and committed before the next one starts; a group
 * of several runs in two phases (`runGroup`). Every call of the round is
 * answered in the history, whatever happens (Part B,
 * docs/feat/history-validity-invariant.md).
 *
 * The await structure is the moved code's, one for one: every awaited hook is
 * awaited once, on the promise the caller returns (tentacle binds its methods
 * through non-async arrows), so no microtask is added to a call's path.
 */
import { EventQueue } from "./event-queue.ts";
import type { KernelMessage, ToolCall } from "./model.ts";
import {
  type CallState,
  type ExecutionMode,
  type ScheduledTool,
  type SpawnKind,
  classOf,
  dependencies,
  nextRunnable,
  planRound,
  spawnDependencies,
} from "./round-plan.ts";
import { type KernelTool, type KernelToolResult, runTool } from "./tool.ts";

/** Result recorded for a tool call skipped because the user cancelled mid-round,
 * so the assistant's `toolCalls` stay answered in the history. */
export const CANCELLED_TOOL_NOTE = "Cancelled by the user before this tool ran.";

/**
 * A call the turn's unexpected stop (a throw, or a consumer that stopped at a
 * yield) reached before it started: certainly not run (`authorize` never
 * runs a tool). Error-phrased, like every synthesized answer — never read as a
 * success (docs/feat/history-validity-invariant.md, Part B).
 */
export const TURN_STOPPED_NOT_RUN_NOTE =
  "Not run: the turn stopped unexpectedly before this call started. Ask again if it is still needed.";
/** A call that had started when the turn stopped unexpectedly: it may have run. */
export const TURN_STOPPED_INTERRUPTED_NOTE =
  "Interrupted: the turn stopped unexpectedly after this tool started; its result was not recorded. It may have completed — check before retrying.";

/** What the executor reads of a result (tentacle's `ToolResult` has more). */
export interface ExecutorResult {
  readonly content: string;
  readonly isError?: boolean;
}

/** A tool run's outcome: `durationMs` is set iff the tool (or the skill read) actually ran. */
export interface ToolRun<R> {
  readonly result: R;
  readonly durationMs?: number;
}

/** An authorized call, ready to run (`authorize`). */
export interface RunPrepared {
  readonly kind: "run";
  readonly call: ToolCall;
  /** The argument string it runs with: the model's, or the rewritten input. */
  readonly args: string;
  /** The effective input (for the result transforms and the scheduler's keys). */
  readonly input: unknown;
  /** Set iff the authorizer rewrote the input (a `tool_call` hook: the H4 banner). */
  readonly hookName?: string;
}

/** A call's phase-1 outcome: answered without running, or ready to run. */
export type Prepared<R> =
  | { readonly kind: "done"; readonly result: R; readonly input: unknown }
  | RunPrepared;

/** Resolves once it is safe to start the call (never rejects). */
export type BeforeStart = (signal: AbortSignal) => Promise<void>;

/** What `authorize` is told: the call's group head, or the hold before a call alone. */
export interface AuthorizeOptions {
  /** The head of the call's group (absent = a call alone, its own group). */
  readonly groupStart?: string;
  /** Awaited after an allow, then the abort is checked again (a resumed round's call alone). */
  readonly beforeStart?: BeforeStart | undefined;
}

/** The events the executor itself yields (tentacle's `AgentEvent` has each with the same shape). */
export type ExecutorEvent<R> =
  | {
      readonly type: "tool_start";
      readonly id: string;
      readonly name: string;
      readonly arguments: string;
    }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly name: string;
      readonly result: R;
      readonly durationMs?: number;
    }
  | { readonly type: "tool_phase"; readonly id: string; readonly phase: "queued" | "running" }
  | { readonly type: "history_commit" };

/** What a round reports to the loop: an intercepted call reset the context. */
export type RoundOutcome = "context_reset" | undefined;

/** How a lane's calls may overlap: `{ mode, maxParallel }`, absent = sequential, 1. */
export interface ExecutionOptions {
  readonly mode?: ExecutionMode;
  readonly maxParallel?: number;
}

/**
 * One round's input. `M` the message type, `E` the caller's extra events
 * (progress, an intercepted call's), `T` the tool, `C` the per-call context
 * handed to `authorize` / `run`, `R` the result.
 */
export interface RoundInput<
  M extends KernelMessage,
  E,
  T extends ScheduledTool,
  C,
  R extends ExecutorResult,
> {
  readonly calls: readonly ToolCall[];
  /** The history: each result is pushed here (the round's owner is its last assistant). */
  readonly messages: M[];
  /** The turn's signal, as the caller got it (absent = none). */
  readonly signal?: AbortSignal | undefined;
  /** The signal every call runs under (the turn's, or a never-aborted one). */
  readonly toolSignal: AbortSignal;
  readonly toolExecution?: ExecutionOptions | undefined;
  /** The `agents` lane (`laneOf` puts a call in it); absent = sequential, 1. */
  readonly agentExecution?: ExecutionOptions | undefined;
  /** The tool a call names (its scheduling facts); absent = every call exclusive. */
  readonly tool?: (name: string) => T | undefined;
  /** A call's spawn kind: in the `agents` lane iff admissible. Default: none. */
  readonly laneOf?: (tool: T | undefined, input: unknown) => SpawnKind | undefined;
  /** A call's context; `emit` interleaves its live progress into the round's stream. */
  readonly context: (call: ToolCall, emit: (event: E) => void) => C;
  /**
   * Phase 1 of a call: authorize it. REQUIRED (docs/feat/tentacle-devkit.md
   * S3a: an optional authorizer failed open): tentacle passes its gate, the
   * devkit `authorizeAll` or its `approve` authorizer.
   */
  readonly authorize: (call: ToolCall, ctx: C, opts: AuthorizeOptions) => Promise<Prepared<R>>;
  /** Run the tool (never rejects: a failure is an error result). */
  readonly run: (call: ToolCall, args: string, ctx: C) => Promise<R>;
  /** Wraps a run (tentacle: its trace span), `phase` = `tool:<name>`. */
  readonly span?: (phase: string, work: () => Promise<ToolRun<R>>) => Promise<ToolRun<R>>;
  /** The monotonic clock for `durationMs` (default `performance.now`). */
  readonly now?: (() => number) | undefined;
  /** Marks a result whose input the authorizer rewrote (the banner is the kernel's). */
  readonly modified?: (result: R, hookName: string) => R;
  /** A result through the caller's transforms (after the duration was taken). */
  readonly transform?: (
    call: ToolCall,
    result: R,
    signal: AbortSignal | undefined,
    input: unknown,
  ) => Promise<R>;
  /** Synchronous, after `transform`: reconcile the raw and the transformed result. */
  readonly reconcile?: (raw: R, transformed: R) => R;
  /** The history message answering a call. Default: `{ role: "tool", … }`. */
  readonly toolMessage?: (callId: string, result: R, durationMs?: number) => M;
  /**
   * A call alone the caller runs itself (tentacle: `context_reset`), or
   * `undefined`. Its generator returns whether the context was reset (the
   * round is then over: `"context_reset"`).
   */
  readonly intercept?: (
    call: ToolCall,
  ) => AsyncGenerator<E | ExecutorEvent<R>, boolean> | undefined;
  /** Synchronous, for each call that is not intercepted, before anything else of it. */
  readonly onCall?: (call: ToolCall) => void;
  /** A group's durable record before its calls run concurrently (false = not landed). */
  readonly beforeRun?:
    | ((ids: readonly string[], signal: AbortSignal) => Promise<boolean>)
    | undefined;
  /** A resumed round's hold before a call starts. */
  readonly beforeResumedCall?: BeforeStart | undefined;
}

/** What a group's phase 2 runs under: its lane's cap and dependency rule. */
interface GroupRule<T> {
  readonly cap: number;
  dependencies(
    calls: readonly { readonly tool: T | undefined; readonly input: unknown }[],
  ): number[][];
}

/** An item of a group's queue: a call's live progress, or a call's settled run. */
type GroupItem<E, R> =
  | { readonly kind: "event"; readonly event: E }
  | { readonly kind: "done"; readonly index: number; readonly run: ToolRun<R> };

/**
 * The allow-all authorizer: every call runs with the model's arguments. Named
 * apart from `@tentacle/core`'s `allowAll` (a `PermissionRequester`), and only
 * in `./internal`: it is passed explicitly, never a default.
 */
export async function authorizeAll(call: ToolCall): Promise<RunPrepared> {
  return { kind: "run", call, args: call.arguments, input: parseCallArguments(call.arguments) };
}

/**
 * The devkit's round over `KernelTool`s, as a loop `runTools` hook appending
 * to `messages`: `authorize` passed explicitly (default `authorizeAll`; the
 * façade's `approve` authorizer), no scheduling facts (every call alone, in
 * order), no interceptor — so its outcome is always `undefined`. An unknown
 * tool is an error result.
 */
export function kernelToolRound<M extends KernelMessage>(
  tools: readonly KernelTool[],
  messages: M[],
  signal?: AbortSignal,
  authorize: (call: ToolCall) => Promise<Prepared<KernelToolResult>> = authorizeAll,
): (calls: readonly ToolCall[]) => AsyncGenerator<ExecutorEvent<KernelToolResult>, undefined> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const toolSignal = signal ?? new AbortController().signal;
  return (calls) =>
    runRound<
      M,
      never,
      ScheduledTool,
      { readonly signal: AbortSignal; readonly toolCallId: string },
      KernelToolResult
    >({
      calls,
      messages,
      signal,
      toolSignal,
      context: (call) => ({ signal: toolSignal, toolCallId: call.id }),
      authorize: (call) => authorize(call),
      run: (call, args, ctx) => {
        const tool = byName.get(call.name);
        return tool
          ? runTool(tool, args, ctx)
          : Promise.resolve({ content: `unknown tool: ${call.name}`, isError: true });
      },
    }) as AsyncGenerator<ExecutorEvent<KernelToolResult>, undefined>;
}

/**
 * Run one round's tool calls, group by group (`planRound`, by `toolExecution`
 * and `agentExecution`; absent = sequential, every call alone). A call alone is
 * authorized and run, and its result pushed and committed before the next
 * one starts — so a history suspended inside it is "earlier calls answered,
 * this one and the later ones not". A group of several is `runGroup`. A call
 * reached after an abort is answered as cancelled without prompting, keeping
 * the round answered.
 */
export async function* runRound<
  M extends KernelMessage,
  E,
  T extends ScheduledTool,
  C,
  R extends ExecutorResult,
>(input: RoundInput<M, E, T, C, R>): AsyncGenerator<E | ExecutorEvent<R>, RoundOutcome> {
  const { calls, messages, signal } = input;
  const toolOf = (name: string): T | undefined => input.tool?.(name);
  const laneOf = input.laneOf ?? (() => undefined);
  const toolMessage = input.toolMessage ?? defaultToolMessage<M, R>;
  const mode = input.toolExecution?.mode ?? "sequential";
  const maxParallel = input.toolExecution?.maxParallel ?? 1;
  const classes = calls.map((call) =>
    classOf(toolOf(call.name), parseCallArguments(call.arguments)),
  );
  const kinds = calls.map((call) => laneOf(toolOf(call.name), parseCallArguments(call.arguments)));
  const agents = input.agentExecution;
  const agentMode = agents?.mode ?? "sequential";
  // The caller's agents cap, exactly (owner 2026-11-08: no slot probe).
  const agentCap = agents?.maxParallel ?? 1;
  const rules: Record<"tools" | "agents", GroupRule<T>> = {
    tools: {
      cap: maxParallel,
      dependencies: (items) =>
        dependencies(
          items.map((item) => classOf(item.tool, item.input)),
          mode,
        ),
    },
    agents: {
      cap: agentCap,
      dependencies: (items) =>
        spawnDependencies(
          items.map((item) => laneOf(item.tool, item.input)),
          agentMode,
        ),
    },
  };
  const round = planRound(
    classes,
    kinds,
    { mode, maxParallel },
    { mode: agentMode, cap: agentCap },
  );
  // Part B (docs/feat/history-validity-invariant.md): an abnormal exit (a
  // throw, or a consumer that stopped at a yield) must never leave the
  // stored history with an assistant tool call no result answers. Nothing
  // here yields or awaits — the `finally` below cannot.
  const owner = messages.findLast(
    (m) => m.role === "assistant" && (m.toolCalls ?? []).some((c) => c.id === calls[0]?.id),
  );
  /** Ids whose `executeCall`/`runPrepared` was invoked: "it may have run". */
  const started = new Set<string>();
  /** An alone call's finished message, between its `tool_result` yield and its push. */
  let inHand: M | undefined;
  /** Set immediately before every normal return. */
  let settled = false;
  try {
    for (const { indexes, lane } of round) {
      const group = indexes.flatMap((i) => (calls[i] ? [calls[i]] : []));
      if (group.length > 1) {
        yield* runGroup(input, group, rules[lane], started);
        continue;
      }
      const call = group[0];
      if (call === undefined) {
        continue;
      }
      const intercepted = input.intercept?.(call);
      if (intercepted !== undefined) {
        if (yield* intercepted) {
          // The only call of its message (the interceptor checked): the round is over.
          settled = true;
          return "context_reset";
        }
        continue;
      }
      input.onCall?.(call);
      if (signal?.aborted) {
        // The user cancelled while the previous tool ran (or before this one
        // could start). It must not start — and must not prompt for
        // permission either (`authorize` asks). Answer it
        // synthetically so the assistant's `toolCalls` stay valid in the
        // history; the next iteration top ends the turn as cancelled.
        // ONE result for the event and the history, so a reload shows the
        // same failed step the live row did (docs/fix/mobile-qa-1117.md).
        const cancelled = cancelledResult<R>();
        messages.push(toolMessage(call.id, cancelled));
        yield { type: "tool_result", id: call.id, name: call.name, result: cancelled };
        yield { type: "history_commit" };
        continue;
      }
      yield { type: "tool_start", id: call.id, name: call.name, arguments: call.arguments };
      // Interleave the tool's live progress (e.g. a sub-agent's activity) into
      // our own stream while it runs, then yield the final result.
      const progress = new EventQueue<E>();
      const ctx = input.context(call, (event) => progress.push(event));
      const prepared = await input.authorize(call, ctx, {
        beforeStart: input.beforeResumedCall,
      });
      let run: ToolRun<R> & { input: unknown };
      if (prepared.kind === "done") {
        run = prepared;
      } else if (yield* signalRunning<R>(call.id, input.toolSignal)) {
        // Cancelled in the hop after the signal: never started.
        run = { result: cancelledResult<R>(), input: prepared.input };
      } else {
        started.add(call.id);
        const resultPromise = executeCall(input, prepared, ctx).finally(() => progress.close());
        for await (const event of progress.drain()) {
          yield event;
        }
        run = await resultPromise;
      }
      const { result: raw, durationMs } = run;
      // After the duration was taken: a transform is harness time, not the tool's.
      const transformed = input.transform
        ? await input.transform(call, raw, signal, run.input)
        : raw;
      const result = input.reconcile ? input.reconcile(raw, transformed) : transformed;
      // In hand across the yield below: a consumer that stops at the
      // `tool_result` has seen this result, so it must reach the history.
      const message = toolMessage(call.id, result, durationMs);
      inHand = message;
      yield {
        type: "tool_result",
        id: call.id,
        name: call.name,
        result,
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
      messages.push(message);
      inHand = undefined;
      // After the push, not before: the `tool_result` above precedes it.
      yield { type: "history_commit" };
    }
    settled = true;
    return undefined;
  } finally {
    // No yield, no await: synchronous pushes only. The answers are in
    // the history before the error reaches either consumer, so both
    // persist them (tentacle: `Session.send`'s finally, `drive`'s closeFailedTurn).
    if (!settled && owner !== undefined && messages.lastIndexOf(owner) !== -1) {
      if (inHand !== undefined) {
        // The REAL result, already transformed (redaction/spill applied):
        // pushing the raw output could leak what a transform hides.
        messages.push(inHand);
      }
      messages.push(
        ...answerOutstandingCalls(messages, owner, calls, (c) =>
          started.has(c.id) ? TURN_STOPPED_INTERRUPTED_NOTE : TURN_STOPPED_NOT_RUN_NOTE,
        ),
      );
    }
  }
}

/**
 * A group of several calls (docs/feat/parallel-tools.md), in two phases.
 *
 * PHASE 1 — authorize, serially, in call order, each ask carrying the
 * group's head as `groupStart`. A refusal or a cancel is answered at once
 * (its `tool_result`); nothing is pushed. A call's OWN ask happens only here.
 *
 * A sub-agent's ask may be raised in phase 2, while its `agent_task` runs
 * (docs/feat/parallel-agents.md, the load-bearing assumption). That cannot
 * break the disk or the replay: such an ask is never resumable and the
 * group's `inFlight` is durable before any child starts, so a reload never
 * re-runs the group; and the group's one commit follows every child, so the
 * cut cannot pass a live ask.
 *
 * BETWEEN — if some call may run and no abort: the resumed round's F3 hold
 * (`beforeResumedCall`), then `beforeRun` with the ids that will run, each
 * followed by an abort check (aborted → those calls answered cancelled,
 * none starts).
 *
 * PHASE 2 — `beforeRun` landed: the calls run concurrently, each once the
 * earlier calls its lane's rule makes it wait for (on its EFFECTIVE input)
 * have settled, at most the lane's cap at a time; results are yielded as they complete and
 * pushed in call order with ONE commit at the end. Not landed: one at a
 * time, in call order, a commit after each (never parallel without a
 * durable record). Either way, a result-processing failure is that call's
 * error (the turn goes on); a running call is never abandoned.
 */
async function* runGroup<
  M extends KernelMessage,
  E,
  T extends ScheduledTool,
  C,
  R extends ExecutorResult,
>(
  input: RoundInput<M, E, T, C, R>,
  calls: readonly ToolCall[],
  rule: GroupRule<T>,
  started: Set<string>,
): AsyncGenerator<E | ExecutorEvent<R>, void> {
  const { messages } = input;
  const toolMessage = input.toolMessage ?? defaultToolMessage<M, R>;
  const signal = input.toolSignal;
  const head = calls[0]?.id;
  // One queue for the whole group: live progress of every call, and the
  // completions of phase 2.
  const queue = new EventQueue<GroupItem<E, R>>();
  const answered = new Map<number, ToolRun<R>>();
  const ready = new Map<number, { prepared: RunPrepared; ctx: C }>();
  const answer = (index: number, call: ToolCall, run: ToolRun<R>): ExecutorEvent<R> => {
    answered.set(index, run);
    return {
      type: "tool_result",
      id: call.id,
      name: call.name,
      result: run.result,
      ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    };
  };
  // Part B (docs/feat/history-validity-invariant.md): results the clients
  // already saw are kept on an abnormal exit, and no call is left
  // unanswered (the caller's `finally` classifies what this group did not do).
  const pushed = new Set<number>();
  let groupSettled = false;
  try {
    // PHASE 1.
    for (const [index, call] of calls.entries()) {
      input.onCall?.(call);
      if (signal.aborted) {
        yield answer(index, call, { result: cancelledResult<R>() });
        continue;
      }
      yield { type: "tool_start", id: call.id, name: call.name, arguments: call.arguments };
      const ctx = input.context(call, (event) => queue.push({ kind: "event", event }));
      const prepared = await input.authorize(
        call,
        ctx,
        head !== undefined ? { groupStart: head } : {},
      );
      if (prepared.kind === "done") {
        yield answer(index, call, await finishCall(input, call, prepared));
        continue;
      }
      ready.set(index, { prepared, ctx });
      yield { type: "tool_phase", id: call.id, phase: "queued" };
    }

    // BETWEEN.
    let landed = true;
    if (ready.size > 0 && !signal.aborted) {
      await input.beforeResumedCall?.(signal);
      if (!signal.aborted && input.beforeRun) {
        const ids = [...ready.keys()].flatMap((i) => (calls[i] ? [calls[i].id] : []));
        landed = await input.beforeRun(ids, signal);
      }
    }
    if (signal.aborted) {
      for (const index of ready.keys()) {
        const call = calls[index];
        if (call) {
          yield answer(index, call, { result: cancelledResult<R>() });
        }
      }
      ready.clear();
    }

    if (!landed) {
      // One at a time, a commit after each: the first commit clears the
      // daemon's in-memory in-flight set, after which "the first unanswered
      // call is the only one that may have started" holds again.
      for (const [index, call] of calls.entries()) {
        const entry = ready.get(index);
        if (entry !== undefined) {
          if (signal.aborted || (yield* signalRunning<R>(call.id, signal))) {
            yield answer(index, call, { result: cancelledResult<R>() });
          } else {
            const settled = runPrepared(input, entry.prepared, entry.ctx, started).then((run) => {
              queue.push({ kind: "done", index, run });
            });
            yield* drainUntilDone(queue, index, (run) => answer(index, call, run));
            await settled;
          }
        }
        const run = answered.get(index);
        if (run !== undefined) {
          messages.push(toolMessage(call.id, run.result, run.durationMs));
          pushed.add(index);
          yield { type: "history_commit" };
        }
      }
      queue.close();
      groupSettled = true;
      return;
    }

    // PHASE 2 (landed): concurrent, under the dependency order and the cap.
    const order = [...ready.keys()];
    const deps = rule.dependencies(
      order.map((i) => ({
        tool: input.tool?.(calls[i]?.name ?? ""),
        input: ready.get(i)?.prepared.input,
      })),
    );
    const states: CallState[] = order.map(() => "pending");
    let running = 0;
    while (true) {
      while (!signal.aborted) {
        const k = nextRunnable(deps, states, rule.cap);
        const index = k === undefined ? undefined : order[k];
        const entry = index === undefined ? undefined : ready.get(index);
        const call = index === undefined ? undefined : calls[index];
        if (k === undefined || index === undefined || entry === undefined || call === undefined) {
          break;
        }
        if (yield* signalRunning<R>(call.id, signal)) {
          break; // cancelled in the hop: still pending, answered cancelled below
        }
        states[k] = "running";
        running++;
        void runPrepared(input, entry.prepared, entry.ctx, started).then((run) => {
          queue.push({ kind: "done", index, run });
        });
      }
      if (signal.aborted) {
        // Never started: answered cancelled. Running ones are awaited below.
        for (const [k, state] of states.entries()) {
          const index = order[k];
          const call = index === undefined ? undefined : calls[index];
          if (state === "pending" && index !== undefined && call !== undefined) {
            states[k] = "settled";
            yield answer(index, call, { result: cancelledResult<R>() });
          }
        }
      }
      if (running === 0) {
        break;
      }
      const item = await queue.next();
      if (item === undefined) {
        break;
      }
      if (item.kind === "event") {
        yield item.event;
        continue;
      }
      running--;
      states[order.indexOf(item.index)] = "settled";
      const call = calls[item.index];
      if (call) {
        yield answer(item.index, call, item.run);
      }
    }
    queue.close();
    for (const [index, call] of calls.entries()) {
      const run = answered.get(index);
      if (run !== undefined) {
        messages.push(toolMessage(call.id, run.result, run.durationMs));
        pushed.add(index);
      }
    }
    // After every push: the group's results precede it. No ask is pending: every
    // call settled, so every sub-agent's ask did too.
    groupSettled = true;
    yield { type: "history_commit" };
  } finally {
    // No yield, no await. A closed queue drops late completions, so a call
    // still running cannot push after the answers below.
    queue.close();
    if (!groupSettled) {
      for (const [index, call] of calls.entries()) {
        const run = answered.get(index);
        if (run !== undefined && !pushed.has(index)) {
          messages.push(toolMessage(call.id, run.result, run.durationMs));
        }
      }
    }
  }
}

/**
 * Tell the stream a call is about to start (`tool_phase` `running`) — the
 * call starts only when the consumer pulls again, so every frame of the
 * signal precedes the start (the laptop's exact cut labels rely on it).
 * Returns whether a cancel landed in that hop (then the call must not start).
 */
async function* signalRunning<R>(
  id: string,
  signal: AbortSignal,
): AsyncGenerator<ExecutorEvent<R>, boolean> {
  yield { type: "tool_phase", id, phase: "running" };
  return signal.aborted;
}

/** Yield `queue`'s progress until `index` completes; then yield its answer. */
async function* drainUntilDone<E, R>(
  queue: EventQueue<GroupItem<E, R>>,
  index: number,
  answer: (run: ToolRun<R>) => ExecutorEvent<R>,
): AsyncGenerator<E | ExecutorEvent<R>, void> {
  while (true) {
    const item = await queue.next();
    if (item === undefined) {
      return;
    }
    if (item.kind === "event") {
      yield item.event;
    } else if (item.index === index) {
      yield answer(item.run);
      return;
    }
  }
}

/**
 * Run an authorized call of a group and process its result: never rejects. A
 * rejecting `run` (or `span`) is that call's error result, `tool <name>
 * failed: …` as `runTool` words it, so the group's unawaited `then` can never
 * leave a slot unsettled (docs/feat/tentacle-devkit.md S3a, R7). Group path
 * ONLY: a call alone awaits `executeCall` and keeps failing the turn loudly.
 */
async function runPrepared<
  M extends KernelMessage,
  E,
  T extends ScheduledTool,
  C,
  R extends ExecutorResult,
>(
  input: RoundInput<M, E, T, C, R>,
  prepared: RunPrepared,
  ctx: C,
  started: Set<string>,
): Promise<ToolRun<R>> {
  // First statement, before the await: from here the call may have run.
  started.add(prepared.call.id);
  let run: ToolRun<R> & { readonly input: unknown };
  try {
    run = await executeCall(input, prepared, ctx);
  } catch (error) {
    return {
      result: {
        content: `tool ${prepared.call.name} failed: ${String(error)}`,
        isError: true,
      } as R,
    };
  }
  return finishCall(input, prepared.call, run);
}

/**
 * A group's call's result through the transforms. A throw there is that
 * call's error result (the rest of the group and the turn go on —
 * decision 4 of docs/feat/parallel-tools.md); a call alone keeps failing
 * the turn.
 */
async function finishCall<
  M extends KernelMessage,
  E,
  T extends ScheduledTool,
  C,
  R extends ExecutorResult,
>(
  input: RoundInput<M, E, T, C, R>,
  call: ToolCall,
  run: ToolRun<R> & { readonly input: unknown },
): Promise<ToolRun<R>> {
  try {
    const transformed = input.transform
      ? await input.transform(call, run.result, input.toolSignal, run.input)
      : run.result;
    return {
      result: input.reconcile ? input.reconcile(run.result, transformed) : transformed,
      ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    };
  } catch (error) {
    return {
      result: {
        content: `Result processing failed: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      } as R,
      ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    };
  }
}

/**
 * Phase 2 of a call: run an authorized call. Returns the result, the input
 * it ran with, and the run's `durationMs`: the clock is read only around
 * `run` — the prompt wait and the pre-hooks are never tool time. Never
 * throws (`run` catches everything).
 */
async function executeCall<
  M extends KernelMessage,
  E,
  T extends ScheduledTool,
  C,
  R extends ExecutorResult,
>(
  input: RoundInput<M, E, T, C, R>,
  prepared: RunPrepared,
  ctx: C,
): Promise<ToolRun<R> & { input: unknown }> {
  const { call, args, input: effective, hookName } = prepared;
  const now = input.now ?? (() => performance.now());
  const work = (): Promise<ToolRun<R>> => timed(now, () => input.run(call, args, ctx));
  const run = await (input.span ? input.span(`tool:${call.name}`, work) : work());
  if (hookName === undefined) {
    return { ...run, input: effective };
  }
  // H4: the history keeps the model's original arguments, so say what ran.
  const ran = clipText(args, 500);
  const banner: R = {
    ...run.result,
    content: `[hook] input modified by hook ${hookName}; ran with: ${ran}\n${run.result.content}`,
  };
  return {
    result: input.modified ? input.modified(banner, hookName) : banner,
    ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    input: effective,
  };
}

/**
 * Run `work` (a tool's run, a skill read) timed on the monotonic clock: its
 * integer ms ≥ 0 rides as `durationMs` (docs/fix/tool-duration.md).
 */
export async function timed<R>(now: () => number, work: () => Promise<R>): Promise<ToolRun<R>> {
  const start = now();
  const result = await work();
  return { result, durationMs: Math.max(0, Math.round(now() - start)) };
}

/** A fresh cancelled result (a call that never started). */
function cancelledResult<R extends ExecutorResult>(): R {
  return { content: CANCELLED_TOOL_NOTE, isError: true } as R;
}

/** The kernel's history message for a result: content, id, and the error flag. */
function defaultToolMessage<M extends KernelMessage, R extends ExecutorResult>(
  callId: string,
  result: R,
): M {
  return {
    role: "tool",
    toolCallId: callId,
    content: result.content,
    ...(result.isError === true ? { isError: true as const } : {}),
  } as M;
}

/**
 * Part B (the exception-safe tool loop): the `tool` messages that answer every
 * call of `calls` still unanswered in `owner`'s block, in call order, with
 * `noteFor(call)` as content. `[]` when `owner` is no longer in `messages` (a
 * context reset replaced the history) or when anything other than its results
 * follows its block — answers are only ever appended, never spliced in.
 * (Moved from `@tentacle/core`'s `history-validity.ts`, which re-exports it.)
 */
export function answerOutstandingCalls<M extends KernelMessage>(
  messages: readonly M[],
  owner: M,
  calls: readonly ToolCall[],
  noteFor: (call: ToolCall) => string,
): M[] {
  const at = messages.lastIndexOf(owner);
  if (at === -1) {
    return [];
  }
  let end = at + 1;
  const answered = new Set<string>();
  while (messages[end]?.role === "tool") {
    const id = messages[end]?.toolCallId;
    if (id !== undefined) {
      answered.add(id);
    }
    end++;
  }
  if (end < messages.length) {
    return [];
  }
  const answers: M[] = [];
  for (const call of calls) {
    if (answered.has(call.id)) {
      continue;
    }
    answered.add(call.id);
    answers.push({ role: "tool", content: noteFor(call), toolCallId: call.id } as M);
  }
  return answers;
}

/** A call's parsed arguments; `{}` when empty or malformed (the runner reports those). */
export function parseCallArguments(args: string): unknown {
  try {
    return args.trim() === "" ? {} : JSON.parse(args);
  } catch {
    return {};
  }
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
