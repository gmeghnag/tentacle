/**
 * Thrown by the round loop when a reply was CUT (moved from `@tentacle/core`
 * `truncation.ts` in docs/feat/tentacle-devkit.md S2a; core re-exports it).
 */
/** What a cut tool call looked like, for the error's message (never the args). */
export interface CutToolCallInfo {
  readonly toolCalls: number;
  readonly argumentBytes: number;
}

/**
 * Thrown by the agent loop when a reply was CUT, so the turn fails loudly
 * instead of presenting partial data as an answer:
 *
 * - `no-stop-reason` — the provider's stream carried NO stop reason, so the
 *   body ended mid-reply (owner Q2a). Text already streamed is kept in the
 *   history; the turn is an error.
 * - `cut-tool-call` — the reply was cut at the output limit WHILE emitting a
 *   tool call, so its arguments may be partial JSON (measured: 17 rounds on
 *   one cut call). The call is never run. Same refusal `AnthropicProvider`
 *   already makes for its own wire (`TRUNCATING_STOP_REASONS`), now both ways.
 *
 * A `length` reply carrying only text is NOT this error: it is real, unfinished
 * work, so the loop keeps the text, shows the notice and re-asks once.
 */
export class ModelStreamCutError extends Error {
  constructor(
    /** Which cut this is. */
    readonly kind: "no-stop-reason" | "cut-tool-call",
    /** Whether text had been streamed (it is kept), for the message. */
    readonly answered: boolean,
    /** For `cut-tool-call`: what was refused. */
    readonly toolCall?: CutToolCallInfo,
  ) {
    super(ModelStreamCutError.message(kind, answered, toolCall));
    this.name = "ModelStreamCutError";
  }

  private static message(
    kind: "no-stop-reason" | "cut-tool-call",
    answered: boolean,
    toolCall: CutToolCallInfo | undefined,
  ): string {
    if (kind === "cut-tool-call" && toolCall) {
      const n = toolCall.toolCalls === 1 ? "a tool call" : `${toolCall.toolCalls} tool calls`;
      return (
        `the reply was cut at the model's output limit while emitting ${n}: ` +
        `${toolCall.argumentBytes} bytes of arguments, possibly partial JSON — the call was not run`
      );
    }
    return answered
      ? "the model's stream was cut before the reply finished (no stop reason) — the answer is incomplete"
      : "the model's stream was cut before it produced a reply (no stop reason)";
  }
}
