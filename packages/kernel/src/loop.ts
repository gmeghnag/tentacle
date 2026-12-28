/**
 * The round loop (docs/feat/tentacle-devkit.md S2a): model round → collect
 * text + tool calls → commit the assistant message → no tool calls: the turn
 * ends; else the tool round runs and the loop goes on. Moved from
 * `@tentacle/agent` `Agent.runTurn`, so tentacle and the devkit run ONE loop:
 * every tentacle concern is a hook called at a fixed round boundary, and with no
 * hooks set this is the devkit's plain loop.
 *
 * Kernel-owned behaviour (generic, local-model robust): cancellation at every
 * boundary, the leaked-tool-call re-ask, the `length` re-ask, the empty-round
 * nudge, the cut-tool-call and no-stop-reason errors, the no-tools final round
 * at the round cap, the token budget stop.
 *
 * INVARIANT (the steering window): from the late `drain()` / `betweenRounds()`
 * to the `turn_end` yield nothing is awaited — both hooks are SYNCHRONOUS by
 * type, and the would-end path awaits only `onWouldEnd`, BEFORE the drain. A
 * transport message is a macrotask, so a steer is either drained here or
 * refused as "no turn running"; an await here reopens a window where it is
 * accepted and silently dropped. (The `yield`s are microtask gaps, inherent.)
 */
import type {
  AttachmentSource,
  ChatRequest,
  KernelMessage,
  ModelProvider,
  ModelStopReason,
  ReasoningRecord,
  StreamEvent,
  ToolCall,
  ToolDefinition,
  Usage,
} from "./model.ts";
import { ModelStreamCutError } from "./stream-cut.ts";
import { ToolCallLeakError } from "./tool-call-leak.ts";

/** A negative round cap means unlimited (tentacle's `DEFAULT_MAX_ITERATIONS`, pinned equal by a test). */
export const DEFAULT_MAX_ROUNDS = -1;
/** Max consecutive empty-response auto-nudges before a stall ends the turn. */
export const MAX_EMPTY_CONTINUES = 2;
/** Max `onWouldEnd` continues per turn. */
export const MAX_HOOK_CONTINUES = 3;
/** The internal nudge injected to un-stick a model that returned an empty round. */
export const CONTINUE_NUDGE = "Continue with the task.";
/** Max re-asks per turn after the model leaked a tool call as text (never unbounded). */
export const MAX_LEAK_REASKS = 1;
/**
 * Max re-asks per turn after a reply was CUT at the model's output limit: ONE,
 * because a truncation caused by a full context re-truncates at once — a second
 * would loop.
 */
export const MAX_TRUNCATION_REASKS = 1;
/** The internal note that re-asks a model whose reply was cut at its output limit. */
export const TRUNCATION_REASK_NOTE =
  "Your previous reply was cut off at the output limit. Continue from exactly where it stopped — no preamble, no repetition of what you already wrote.";
/** The final round's nudge when the round cap was hit. */
export const STEP_LIMIT_NUDGE =
  "You've reached the step limit. Give your final answer/report now, " +
  "using what you've gathered so far. Do not call any tools.";
/** The final round's nudge when the token budget was spent. */
export const TOKEN_BUDGET_NUDGE =
  "You've reached the token budget for this task. Give your final answer/report now, " +
  "using what you've gathered so far. Do not call any tools.";

export type LoopStopReason = "end_turn" | "cancelled" | "max_iterations" | "max_token_budget";

/** The events the loop itself yields (tentacle's `AgentEvent` has each with the same shape). */
export type KernelEvent =
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "reasoning"; readonly delta: string }
  | {
      readonly type: "usage";
      readonly usage: Usage;
      readonly round?: number;
      readonly final?: true;
      readonly messages?: number;
    }
  | {
      readonly type: "turn_notice";
      readonly cause: "stream_cut" | "output_limit";
      readonly action: "none" | "continue";
      readonly outcome: "failed" | "retrying";
    }
  | { readonly type: "context_note"; readonly text: string; readonly reason: "continue" }
  | { readonly type: "dsml_leak"; readonly text: string }
  | { readonly type: "empty_turn" }
  | { readonly type: "history_commit" }
  | { readonly type: "turn_end"; readonly reason: LoopStopReason };

/** A model round's index in the turn, or the ONE no-tools report at the cap. */
export type LoopRoundId = number | "final";

/** A message the caller injects at a boundary, and the event announcing it. */
export interface LoopInjection<M, E> {
  readonly message: M;
  readonly event: E;
}

/** How a context-full recovery left the round. */
export type LoopRecovery =
  | { readonly kind: "retry" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "fail"; readonly error: unknown };

/** Where a context-full exit was met. */
export type LoopContextStage = "preflight" | "refused" | "length";

/** What the tool round reports back: `resetBudget` — the history was renewed, rounds count afresh. */
export interface LoopToolOutcome {
  readonly resetBudget?: boolean;
}

/** An observer of one model round's stream. */
export interface LoopRoundObserver {
  see(event: StreamEvent): void;
  finish(ok: boolean): void;
}

/**
 * The boundaries a caller hooks into. All optional; with none set this is the
 * devkit loop. The two hooks called inside the steering window, `drain` and
 * `betweenRounds`, are synchronous by TYPE.
 *
 * Await parity: every awaited hook (`roundContext`, `planRequest`,
 * `onWouldEnd`) is awaited ONCE, on the promise the hook returns, and its
 * synchronous follow-up (`sizeRequest`, `wouldEndContinue`) is a separate
 * hook — so a caller that returns its own promise directly adds no microtask
 * to the turn (tentacle's tests observe that timing). `X` is the caller's
 * recovery outcome, `T` its tool-round outcome, both handed back verbatim.
 *
 * Not public API (docs/feat/tentacle-devkit.md decision 4): `sizeRequest` /
 * `wouldEndContinue` / `onRetry` / `resetsBudget` exist for await parity with
 * `daemon/test/integration.test.ts:888` and the gated `agent-task-lane` golden
 * (fixture as recorded at `8604b7492`, restored in S2a round 3).
 */
export interface LoopHooks<
  M extends KernelMessage,
  E,
  R extends ChatRequest,
  X extends LoopRecovery = LoopRecovery,
  T = LoopToolOutcome | undefined,
> {
  /**
   * The ONE awaited hook at round top, before `drain` (tentacle: the server's
   * window), and before the final round's plan. Its value reaches
   * `beforeRequest` and `planRequest`.
   */
  roundContext?(): Promise<unknown>;
  /** Steers queued since the last boundary — SYNCHRONOUS (the steering window). */
  drain?(): readonly LoopInjection<M, E>[];
  /** Notes delivered at the boundary (pushed by the hook), their events — SYNCHRONOUS. */
  betweenRounds?(): readonly E[];
  /**
   * The round's tool definitions, and events to yield right after (a privacy
   * notice). `events` is iterated lazily, one yield per item: a caller that
   * marks a notice shown marks it as IT is yielded.
   */
  toolsForRound?(): { readonly tools: readonly ToolDefinition[]; readonly events?: Iterable<E> };
  /** Before the request is built, over the round's tools (tentacle: prune + context line). */
  beforeRequest?(tools: readonly ToolDefinition[], context: unknown): void;
  /**
   * The model's copy of the history. `build` is called where the request is
   * built: BEFORE `events` are yielded for a round, AFTER them for the final.
   */
  projectHistory?(round: LoopRoundId): {
    readonly events?: readonly E[];
    build(): { readonly messages: readonly M[]; readonly reasoning?: "off" };
  };
  /** Plan the request (awaited once); `sizeRequest` turns the plan into the request sent. */
  planRequest?(request: R, round: LoopRoundId, context: unknown): Promise<unknown>;
  /** The planned request (`full`: nothing fits — not sent). May throw on the final round. */
  sizeRequest?(
    request: R,
    plan: unknown,
    round: LoopRoundId,
  ): { readonly request: R; readonly full: boolean };
  /** A request is about to be sent (synchronous notify). */
  onRequest?(round: LoopRoundId, request: R): void;
  /** Observe the round's stream. */
  observeRound?(round: LoopRoundId, request: R): LoopRoundObserver;
  /** A measured `done` (before its `usage` event); `sent` = the history length the request carried. */
  onUsage?(usage: Usage, round: LoopRoundId, sent: number): void;
  /** The assistant message to store, from the generic base (+ the round's reasoning echo). */
  makeAssistant?(base: KernelMessage, reasoning: ReasoningRecord | undefined): M;
  /** The server refused the prompt as too large (a stream error). */
  isContextRefused?(error: unknown): boolean;
  /** A `length` stop that is a full window, not the output limit. */
  isLengthContextFull?(usage: Usage | undefined, produced: boolean): boolean;
  /** Make room and say how (retry the round, cancelled, or fail with `error`). May throw. */
  onContextFull?(
    stage: LoopContextStage,
    info: { readonly error?: unknown; readonly usage?: Usage },
  ): AsyncGenerator<E, X>;
  /** A recovery said `retry`: synchronous, before the round is run again. */
  onRetry?(outcome: X): void;
  /**
   * The round would end the turn: `undefined` = nothing to ask (no await); else
   * the answer is awaited BEFORE the steering window and `wouldEndContinue`
   * says whether it continues the turn (an injection) or not.
   */
  onWouldEnd?(text: string, continued: number): Promise<unknown> | undefined;
  wouldEndContinue?(answer: unknown): LoopInjection<M, E> | undefined;
  /** Called synchronously right before each `turn_end` whose reason is not `end_turn`. */
  onStop?(reason: Exclude<LoopStopReason, "end_turn">): void;
  /** Run the round's tool calls (push their results, yield their events). */
  runTools?(calls: readonly ToolCall[], round: number): AsyncGenerator<E, T>;
  /** Whether the tool round renewed the history (rounds count afresh); default `resetBudget`. */
  resetsBudget?(outcome: T): boolean;
  /** Called synchronously right before the final round's history is built. */
  beforeFinalRound?(): void;
}

export interface LoopInput<
  M extends KernelMessage,
  E,
  R extends ChatRequest,
  X extends LoopRecovery = LoopRecovery,
  T = LoopToolOutcome | undefined,
> {
  readonly model: ModelProvider<R>;
  /** The caller's mutable history: the loop appends to it. */
  readonly messages: M[];
  readonly signal?: AbortSignal;
  /** Model rounds per turn; negative (the default) = unlimited. */
  readonly maxRounds?: number;
  /** Tokens per conversation; absent or negative = unlimited. */
  readonly tokenBudget?: number;
  /** The conversation's spend so far (caller-owned); absent → the loop counts this turn's. */
  readonly spent?: () => number;
  readonly temperature?: number;
  readonly attachments?: AttachmentSource;
  /** The round's tools when no `toolsForRound` hook is set. */
  readonly tools?: readonly ToolDefinition[];
  readonly hooks?: LoopHooks<M, E, R, X, T>;
}

/** The final round's plan found no room (caught by the final round's own catch). */
class FinalRoundFull extends Error {
  constructor() {
    super("the final report does not fit the context window");
    this.name = "FinalRoundFull";
  }
}

/** A context-full exit with no `onContextFull` hook: a plain failure. */
function noRecovery(
  stage: LoopContextStage,
  info: { readonly error?: unknown; readonly usage?: Usage },
): LoopRecovery {
  return { kind: "fail", error: info.error ?? new Error(`context window full (${stage})`) };
}

/** Drive one turn's rounds over `input.messages`. Throws what the round throws. */
export async function* runLoop<
  M extends KernelMessage,
  E,
  R extends ChatRequest = ChatRequest,
  X extends LoopRecovery = LoopRecovery,
  T = LoopToolOutcome | undefined,
>(input: LoopInput<M, E, R, X, T>): AsyncGenerator<E | KernelEvent, void> {
  const { messages, signal } = input;
  const hooks: LoopHooks<M, E, R, X, T> = input.hooks ?? {};
  const configured = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const maxRounds = configured < 0 ? Number.POSITIVE_INFINITY : configured;
  const configuredTokens = input.tokenBudget ?? Number.POSITIVE_INFINITY;
  const maxTokens = configuredTokens < 0 ? Number.POSITIVE_INFINITY : configuredTokens;
  let ownSpend = 0;
  const spent = input.spent ?? (() => ownSpend);
  /** Checked at a round boundary, like the round cap: the overshoot is at most one round. */
  const overBudget = (): boolean => spent() >= maxTokens;
  const addOwnSpend = (usage: Usage): void => {
    if (input.spent === undefined) {
      ownSpend += (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    }
  };
  const drain = (): readonly LoopInjection<M, E>[] => hooks.drain?.() ?? [];
  const betweenRounds = (): readonly E[] => hooks.betweenRounds?.() ?? [];
  const stop = (reason: Exclude<LoopStopReason, "end_turn">): KernelEvent => {
    hooks.onStop?.(reason);
    return { type: "turn_end", reason };
  };
  const user = (content: string): M => ({ role: "user", content }) as M;
  const assistant = (base: KernelMessage, reasoning?: ReasoningRecord): M =>
    hooks.makeAssistant
      ? hooks.makeAssistant(base, reasoning)
      : ({ ...base, ...(reasoning ? { reasoning } : {}) } as M);
  type Projection = ReturnType<NonNullable<LoopHooks<M, E, R, X, T>["projectHistory"]>>;
  const project = (round: LoopRoundId): Projection =>
    hooks.projectHistory?.(round) ?? { build: () => ({ messages: [...messages] }) };

  // How many times in a row the loop nudged a stalled model (an empty round).
  let emptyRounds = 0;
  // `onWouldEnd` continues so far this turn (capped at MAX_HOOK_CONTINUES).
  let hookContinues = 0;
  // The round the cap counts from: a renewed history ("fresh context, fresh
  // rounds") and every re-ask move it. `iteration` stays the turn's round index.
  let budgetFrom = 0;
  let leakReasks = 0;
  let truncationReasks = 0;
  /** Whether ANY of this turn's replies carried text (a later empty round is then no `empty_turn`). */
  let turnSaidSomething = false;

  for (let iteration = 0; iteration - budgetFrom < maxRounds && !overBudget(); iteration++) {
    if (signal?.aborted) {
      yield stop("cancelled");
      return;
    }
    // The round's ONE await before the drain.
    let context: unknown;
    if (hooks.roundContext) {
      context = await hooks.roundContext();
      if (signal?.aborted) {
        yield stop("cancelled");
        return;
      }
    }

    // Steers queued since the last boundary, then notes delivered here.
    for (const item of drain()) {
      messages.push(item.message);
      yield item.event;
    }
    for (const event of betweenRounds()) {
      yield event;
    }

    const offered = hooks.toolsForRound?.() ?? { tools: input.tools ?? [] };
    const tools = offered.tools;
    for (const event of offered.events ?? []) {
      yield event;
    }
    hooks.beforeRequest?.(tools, context);
    const projected = project(iteration);
    const built = projected.build();
    let request = {
      messages: built.messages,
      tools,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(signal ? { signal } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(built.reasoning !== undefined ? { reasoning: built.reasoning } : {}),
    } as unknown as R;
    for (const event of projected.events ?? []) {
      yield event;
    }
    const sent = messages.length;
    if (hooks.planRequest) {
      const plan = await hooks.planRequest(request, iteration, context);
      const planned = hooks.sizeRequest?.(request, plan, iteration) ?? { request, full: false };
      if (planned.full) {
        if (signal?.aborted) {
          yield stop("cancelled");
          return;
        }
        const outcome = hooks.onContextFull
          ? yield* hooks.onContextFull("preflight", {})
          : noRecovery("preflight", {});
        if (outcome.kind === "retry") {
          hooks.onRetry?.(outcome as X);
          budgetFrom++;
          continue;
        }
        if (outcome.kind === "cancelled") {
          yield stop("cancelled");
          return;
        }
        throw outcome.error;
      }
      request = planned.request;
    }
    /** The round's measured usage, for the stop classifier. */
    let roundUsage: Usage | undefined;
    let text = "";
    const toolCalls: ToolCall[] = [];
    /** Why the provider's stream ended; `undefined` from a provider that does not say. */
    let stopReason: ModelStopReason | undefined;
    /** The model's own reasoning for this round, stored on the assistant message only. */
    let reasoning: ReasoningRecord | undefined;
    hooks.onRequest?.(iteration, request);
    const observer = hooks.observeRound?.(iteration, request);
    try {
      for await (const event of input.model.stream(request)) {
        observer?.see(event);
        switch (event.type) {
          case "text":
            text += event.delta;
            yield { type: "text", delta: event.delta };
            break;
          case "reasoning":
            yield { type: "reasoning", delta: event.delta };
            break;
          case "tool_call":
            toolCalls.push(event.toolCall);
            break;
          case "done":
            stopReason = event.stopReason;
            reasoning = event.reasoning;
            roundUsage = event.usage;
            if (event.usage) {
              hooks.onUsage?.(event.usage, iteration, sent);
              addOwnSpend(event.usage);
              yield { type: "usage", usage: event.usage, round: iteration, messages: sent };
            }
            break;
        }
      }
      observer?.finish(true);
    } catch (error) {
      observer?.finish(false);
      // A mid-stream abort rejects the stream read: the clean cancellation path.
      if (signal?.aborted) {
        yield stop("cancelled");
        return;
      }
      // A tool call leaked as text is not an answer: re-ask ONCE (nothing was
      // pushed for this round). The re-ask replaces the leaked round, not the
      // turn's budget for real work: `budgetFrom` moves WITH the iteration.
      if (error instanceof ToolCallLeakError && leakReasks < MAX_LEAK_REASKS) {
        leakReasks++;
        yield { type: "dsml_leak", text: error.note };
        messages.push(user(error.note));
        budgetFrom++;
        continue;
      }
      // A failure after other text was streamed keeps what the user already saw
      // (never a leak's markup).
      if (text !== "" && !(error instanceof ToolCallLeakError)) {
        messages.push(assistant({ role: "assistant", content: text }));
      }
      if (hooks.isContextRefused?.(error) === true) {
        const outcome = hooks.onContextFull
          ? yield* hooks.onContextFull("refused", { error })
          : noRecovery("refused", { error });
        if (outcome.kind === "retry") {
          hooks.onRetry?.(outcome as X);
          budgetFrom++;
          continue;
        }
        if (outcome.kind === "cancelled") {
          yield stop("cancelled");
          return;
        }
        throw outcome.error;
      }
      throw error;
    }

    // A stream that completed after the abort: the late reply is not kept.
    if (signal?.aborted) {
      yield stop("cancelled");
      return;
    }

    // NO stop reason at all: the stream ended mid-reply — the turn FAILS
    // (never retried), the text already shown kept.
    if (stopReason === "other") {
      yield { type: "turn_notice", cause: "stream_cut", action: "none", outcome: "failed" };
      if (text !== "") {
        messages.push(assistant({ role: "assistant", content: text }));
      }
      throw new ModelStreamCutError("no-stop-reason", text.trim() !== "");
    }

    // A `length` stop at a full WINDOW is not the output limit: no re-ask can
    // fit. The streamed text is kept; a tool call cut this way never runs.
    if (
      stopReason === "length" &&
      hooks.isLengthContextFull?.(roundUsage, text.trim() !== "" || toolCalls.length > 0) === true
    ) {
      if (text !== "") {
        messages.push(assistant({ role: "assistant", content: text }));
      }
      const outcome = hooks.onContextFull
        ? yield* hooks.onContextFull("length", roundUsage ? { usage: roundUsage } : {})
        : noRecovery("length", roundUsage ? { usage: roundUsage } : {});
      if (outcome.kind === "retry") {
        hooks.onRetry?.(outcome as X);
        budgetFrom++;
        continue;
      }
      if (outcome.kind === "cancelled") {
        yield stop("cancelled");
        return;
      }
      throw outcome.error;
    }

    // Cut at the output limit while emitting a tool call: its arguments may be
    // partial JSON — never run, no re-ask.
    if (stopReason === "length" && toolCalls.length > 0) {
      yield { type: "turn_notice", cause: "output_limit", action: "none", outcome: "failed" };
      throw new ModelStreamCutError("cut-tool-call", text.trim() !== "", {
        toolCalls: toolCalls.length,
        argumentBytes: toolCalls.reduce((n, call) => n + call.arguments.length, 0),
      });
    }

    // Cut at the output limit: the text is the (unfinished) answer, re-asked
    // ONCE from where it stopped — only the loop knows whether a re-ask is left.
    const cutByLength = stopReason === "length";
    if (cutByLength) {
      const retrying = truncationReasks < MAX_TRUNCATION_REASKS;
      yield {
        type: "turn_notice",
        cause: "output_limit",
        action: retrying ? "continue" : "none",
        outcome: retrying ? "retrying" : "failed",
      };
    }

    // Only a round that reached a normal end stores its reasoning.
    messages.push(
      toolCalls.length > 0
        ? assistant({ role: "assistant", content: text, toolCalls }, reasoning)
        : assistant({ role: "assistant", content: text }, reasoning),
    );

    // Any real progress (text or a tool call) resets the stall counter.
    if (toolCalls.length > 0 || text.trim() !== "") {
      emptyRounds = 0;
    }
    if (text.trim() !== "") {
      turnSaidSomething = true;
    }
    // A round with tool calls is kept as is: commit it. (Not without: an empty
    // round's message is popped again below.)
    if (toolCalls.length > 0) {
      yield { type: "history_commit" };
    }

    if (toolCalls.length === 0) {
      // The caller may ask for another round (bounded). Awaited HERE, before
      // the late drain, so the steering window holds. Not on a stalled round.
      const stalled = text.trim() === "" && emptyRounds < MAX_EMPTY_CONTINUES;
      if (!stalled && hooks.onWouldEnd && hookContinues < MAX_HOOK_CONTINUES) {
        const asked = hooks.onWouldEnd(text, hookContinues);
        if (asked !== undefined) {
          const answer = await asked;
          if (signal?.aborted) {
            yield stop("cancelled");
            return;
          }
          const more = hooks.wouldEndContinue?.(answer);
          if (more !== undefined) {
            hookContinues++;
            messages.push(more.message);
            yield more.event;
            continue;
          }
        }
      }
      // The steering window (module doc): NO await from here to `turn_end`.
      const late = drain();
      const lateNotes = betweenRounds();
      if (late.length > 0 || lateNotes.length > 0) {
        for (const item of late) {
          messages.push(item.message);
          yield item.event;
        }
        for (const event of lateNotes) {
          yield event;
        }
        continue;
      }
      // A CUT reply gets ONE re-ask from where it stopped — not the stall nudge.
      if (cutByLength && truncationReasks < MAX_TRUNCATION_REASKS) {
        truncationReasks++;
        if (text.trim() === "") {
          messages.pop(); // drop the empty assistant turn; keep history clean
        }
        messages.push(user(TRUNCATION_REASK_NOTE));
        yield { type: "context_note", text: TRUNCATION_REASK_NOTE, reason: "continue" };
        budgetFrom++;
        continue;
      }
      // An empty round: the model stalled. Nudge it on, a bounded number of times.
      if (text.trim() === "" && emptyRounds < MAX_EMPTY_CONTINUES) {
        emptyRounds++;
        messages.pop(); // drop the empty assistant turn; keep history clean
        if (messages.at(-1)?.content !== CONTINUE_NUDGE) {
          messages.push(user(CONTINUE_NUDGE));
          yield { type: "context_note", text: CONTINUE_NUDGE, reason: "continue" };
        }
        continue;
      }
      // Nothing was produced and nothing is left to try: SAY so.
      if (text.trim() === "" && !turnSaidSomething) {
        yield { type: "empty_turn" };
      }
      // A spent token budget still ends the turn honestly.
      if (overBudget()) {
        yield stop("max_token_budget");
      } else {
        yield { type: "turn_end", reason: "end_turn" };
      }
      return;
    }

    if (!hooks.runTools) {
      // Never leave the calls unanswered and go on: with the unlimited default
      // cap that looped forever (docs/feat/tentacle-devkit.md S3a). The type
      // stays optional: a loop that offers no tools is a valid devkit loop.
      throw new Error("runLoop: the model called tools but no runTools hook is set");
    }
    const outcome = yield* hooks.runTools(toolCalls, iteration);
    const reset = hooks.resetsBudget
      ? hooks.resetsBudget(outcome)
      : (outcome as LoopToolOutcome | undefined)?.resetBudget === true;
    if (reset) {
      budgetFrom = iteration + 1;
    }
  }

  // The cap was hit. A cancel while the last tool ran wins over the cap report.
  if (signal?.aborted) {
    yield stop("cancelled");
    return;
  }
  // WHY the loop ended: a spent token budget is never blamed on rounds.
  const capped: "max_token_budget" | "max_iterations" = overBudget()
    ? "max_token_budget"
    : "max_iterations";
  const nudge = capped === "max_token_budget" ? TOKEN_BUDGET_NUDGE : STEP_LIMIT_NUDGE;

  // ONE final round with no tools offered, so the model delivers its answer in
  // prose. Best-effort: any failure still ends the turn as capped.
  if (!signal?.aborted) {
    // Queued during the last allowed round: injected first, for the report.
    for (const item of drain()) {
      messages.push(item.message);
      yield item.event;
    }
    hooks.beforeFinalRound?.();
    try {
      const projected = project("final");
      for (const event of projected.events ?? []) {
        yield event;
      }
      const nudgeMessage = user(nudge);
      const finalMessages: M[] = [...projected.build().messages, nudgeMessage];
      let finalText = "";
      let finalRequest = {
        messages: finalMessages,
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(signal ? { signal } : {}),
        ...(input.attachments ? { attachments: input.attachments } : {}),
      } as unknown as R;
      // Sized like a round: the round's context first, then the plan (each
      // awaited once); nothing fits → not sent, the catch below ends the turn.
      if (hooks.planRequest) {
        const context = hooks.roundContext ? await hooks.roundContext() : undefined;
        const plan = await hooks.planRequest(finalRequest, "final", context);
        const planned = hooks.sizeRequest?.(finalRequest, plan, "final") ?? {
          request: finalRequest,
          full: false,
        };
        if (planned.full) {
          throw new FinalRoundFull();
        }
        finalRequest = planned.request;
      }
      hooks.onRequest?.("final", finalRequest);
      /** The report's own reasoning, stored with it. */
      let finalReasoning: ReasoningRecord | undefined;
      const observer = hooks.observeRound?.("final", finalRequest);
      for await (const event of input.model.stream(finalRequest)) {
        observer?.see(event);
        if (event.type === "done") {
          finalReasoning = event.reasoning;
        }
        if (event.type === "text") {
          finalText += event.delta;
          yield { type: "text", delta: event.delta };
        } else if (event.type === "reasoning") {
          yield { type: "reasoning", delta: event.delta };
        } else if (event.type === "done" && event.usage) {
          // The forced report's tokens are really spent: count them.
          hooks.onUsage?.(event.usage, "final", messages.length);
          addOwnSpend(event.usage);
          yield {
            type: "usage",
            usage: event.usage,
            final: true,
            messages: finalMessages.length,
          };
        }
        // tool_call events are ignored: no tools were offered.
      }
      observer?.finish(true);
      // Completed after an abort: the cancel wins, the late reply is not kept.
      if (signal?.aborted) {
        yield stop("cancelled");
        return;
      }
      // Persist only the report (not the synthetic nudge).
      if (finalText.trim() !== "") {
        messages.push(assistant({ role: "assistant", content: finalText }, finalReasoning));
      }
    } catch {
      if (signal?.aborted) {
        yield stop("cancelled");
        return;
      }
      // Otherwise fall through: the turn still ends as capped.
    }
    // Queued DURING the final report: kept in the history (the model sees it
    // next turn), never accepted and dropped. The steering window: no await.
    for (const item of drain()) {
      messages.push(item.message);
      yield item.event;
    }
  }

  yield stop(capped);
}
