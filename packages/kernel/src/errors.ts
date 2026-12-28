/**
 * The kernel's error classes, in ONE leaf module with no imports
 * (docs/feat/tentacle-devkit.md S3, R1). Their old homes (`providers/openai.ts`,
 * `providers/retry.ts`, `stream-cut.ts`, `tool-call-leak.ts`,
 * `providers/images.ts`) re-export them, so each class is ONE object:
 * `instanceof` holds across tentacle and the public façade, and the façade's
 * `.d.ts` reaches no provider internals.
 */

/** Thrown when the endpoint returns a non-2xx response. */
export class ModelRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    /** An actionable next step (e.g. which config key to set), appended to the message. */
    readonly hint?: string,
    /** The server's `retry-after` (ms), when it sent a usable one. */
    readonly retryAfterMs?: number,
  ) {
    super(
      `model request failed with status ${status}: ${body.slice(0, 200)}${hint ? ` — ${hint}` : ""}`,
    );
    this.name = "ModelRequestError";
  }
}

/**
 * An error the server sent INSIDE a 200 stream (llama.cpp `error:` field,
 * OpenAI-style `{error}` object, Anthropic `type:"error"`). It has NO `code`
 * property on purpose: `retry.ts` reads `error.code` and must never take this
 * for a transient connection error (docs/fix/model-stream-error.md).
 */
export class ModelServerError extends Error {
  constructor(
    readonly serverMessage: string,
    readonly serverType?: string,
    readonly serverCode?: number | string,
  ) {
    const one = serverMessage.replace(/\s+/g, " ").trim();
    const text = `model server error: ${one}`;
    super(text.length > 300 ? `${text.slice(0, 299)}…` : text);
    this.name = "ModelServerError";
  }
}

/** Where the connection dropped: before any event was delivered, or after. */
export type ConnectionPhase = "pre-stream" | "mid-stream";

/**
 * A transient connection failure that was not (or no longer) retried.
 *
 * "pre-stream" means no event had been DELIVERED to the consumer — not that the
 * model had generated nothing: a provider holds tool calls until the turn's
 * stop reason, so a drop mid tool call is pre-stream (and was regenerated).
 */
export class ModelConnectionError extends Error {
  constructor(
    readonly code: string,
    readonly phase: ConnectionPhase,
    readonly attempt: number,
    readonly maxAttempts: number,
    cause: unknown,
  ) {
    const original = cause instanceof Error ? cause.message : String(cause);
    super(`${connectionFailureSummary(code, phase, attempt, maxAttempts)}: ${original}`, { cause });
    this.name = "ModelConnectionError";
  }
}

function connectionFailureSummary(
  code: string,
  phase: ConnectionPhase,
  attempt: number,
  maxAttempts: number,
): string {
  if (phase === "mid-stream") {
    return `model connection lost mid-stream (${code}) on attempt ${attempt}/${maxAttempts} — not retried, events were already delivered`;
  }
  // Refused: no connection ever existed, so nothing was "lost".
  const what =
    code === "ECONNREFUSED"
      ? "could not connect to the model endpoint"
      : "model connection lost before any event was delivered";
  return `${what} (${code}), gave up after ${attempt} attempt(s)`;
}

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

/**
 * Thrown by a provider when a completed reply is a tool call in text form and no
 * real tool call was streamed (`openai-provider.ts`). The agent loop catches it,
 * re-asks ONCE, and fails the turn if it happens again — the text is never
 * stored as the assistant's answer.
 */
export class ToolCallLeakError extends Error {
  constructor(
    /** Which markup family leaked. */
    readonly format: "dsml" | "xml",
    /** Bytes of the leaked text, for the log; the text itself is not carried. */
    readonly bytes: number,
    /** The model-facing note, pushed as the re-ask's user message. */
    readonly note: string,
    /** What the leaked call was, for the failed turn (XML only). */
    detail?: string,
  ) {
    super(
      format === "dsml"
        ? `the model emitted a tool call as DSML text instead of calling the tool (${bytes} bytes) — not accepted as an answer`
        : `the model wrote ${detail ?? "a tool call"} as text instead of calling it — not executed, not accepted as an answer`,
    );
    this.name = "ToolCallLeakError";
  }
}

/**
 * An image's bytes cannot be verified: no Web Crypto (a browser outside a secure
 * context). Thrown BEFORE anything is sent — never every image silently skipped,
 * never an image sent unverified. Bun and Node always have `crypto.subtle`.
 */
export class ImageVerifyUnavailableError extends Error {
  override name = "ImageVerifyUnavailableError";
  constructor() {
    super("images need Web Crypto (crypto.subtle): serve from https or localhost");
  }
}
