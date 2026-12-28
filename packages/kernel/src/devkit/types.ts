/**
 * The public types of `@tentacle-so/devkit` (docs/feat/tentacle-devkit.md S3a,
 * R1). STRUCTURAL and import-free: the published `.d.ts` reaches only this
 * file, `errors.ts` and the façade, never a provider, the loop or the
 * executor. `types.test-d.ts` pins each against the kernel type it mirrors,
 * both ways, so a kernel drift is a typecheck error, never a silent public
 * change.
 */

/** A JSON Schema object, as the model receives it. */
export type JsonSchema = Record<string, unknown>;

/** A tool call the model made; `arguments` is its raw JSON, as the model wrote it. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

/** Token counts: one round's (`usage` event) or the run's sum (`AgentResult.usage`). */
export interface Usage {
  /** The whole prompt, cache hits included. */
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** The part of `promptTokens` served from the provider's prompt cache; absent when not reported. */
  readonly cachedPromptTokens?: number;
}

/** Reported before each retry's wait. */
export interface RetryInfo {
  /** The attempt that failed (1-based). */
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly code: string;
  readonly delayMs: number;
  readonly providerId: string;
}

/** The retry of a call whose connection drops before any output, or that gets 429/5xx. */
export interface RetryOptions {
  /** Total attempts, the first included. Default 3. */
  readonly maxAttempts?: number;
  /** Default 500 ms. */
  readonly baseDelayMs?: number;
  /** Default 4 s. */
  readonly capDelayMs?: number;
  /** Longest server `retry-after` worth waiting for. Default 30 s. */
  readonly maxRetryAfterMs?: number;
  /** Best-effort: a throw is ignored. */
  readonly onRetry?: (info: RetryInfo) => void;
}

/**
 * Sampling knobs, sent only when set (unset: the server's default). A
 * `runAgent` call's value wins over its model factory's. Which servers honour
 * each is in the README («Sampling»): `topK`, `minP` and `repetitionPenalty`
 * are not in OpenAI's own API, and some OpenAI-compatible servers ignore or
 * refuse them.
 */
export interface SamplingOptions {
  readonly temperature?: number;
  /** `top_p`. */
  readonly topP?: number;
  /** `top_k` (non-standard on OpenAI-compatible servers). */
  readonly topK?: number;
  /** `min_p` (non-standard; OpenAI-compatible only). */
  readonly minP?: number;
  /** `presence_penalty` (OpenAI-compatible only). */
  readonly presencePenalty?: number;
  /** `frequency_penalty` (OpenAI-compatible only). */
  readonly frequencyPenalty?: number;
  /** `repetition_penalty` (non-standard; OpenAI-compatible only). */
  readonly repetitionPenalty?: number;
}

/** What the Anthropic Messages API accepts of `SamplingOptions`. */
export type AnthropicSamplingOptions = Pick<SamplingOptions, "temperature" | "topP" | "topK">;

/** A model endpoint. Opaque: made only by `createOpenAICompatible` / `createAnthropic`. */
export interface Model {
  readonly id: string;
}

/** A tool the model may call. Made only by `defineTool` (or `./zod`'s `zodTool`). */
export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
}

/** What a tool's `run` gets besides its input. */
export interface ToolContext {
  /** Aborted when the run is cancelled (the caller's signal, or a `break` out of the run). */
  readonly signal: AbortSignal;
  readonly toolCallId: string;
}

/** A tool's own input check; without one, the input must be a JSON object with the schema's `required` keys. */
export type ToolValidation<I> =
  | { readonly ok: true; readonly value: I }
  | { readonly ok: false; readonly error: string };

/** What a tool returns: text, or text flagged as an error (the model reads both). */
export type ToolOutput = string | { readonly content: string; readonly isError?: boolean };

export interface ToolSpec<I> {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  validate?(input: unknown): ToolValidation<I>;
  run(input: I, ctx: ToolContext): Promise<ToolOutput>;
}

/** Text, or an image (`data`: bytes, or base64; `result.messages` always carries base64). */
export type ContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: Uint8Array | string; readonly mimeType: string };

declare const reasoningBrand: unique symbol;
/**
 * The model's own reasoning on an assistant message. Opaque: pass it back
 * unchanged (it is re-sent only to the provider that produced it). At run time
 * it is a plain JSON value, so `result.messages` survives `JSON.stringify`.
 */
export type Reasoning = { readonly [reasoningBrand]: "devkit.Reasoning" };

export type Message =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string | readonly ContentPart[] }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
      readonly reasoning?: Reasoning;
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly content: string | readonly ContentPart[];
      readonly isError?: boolean;
    };

/** Why the run ended. A model or transport error is THROWN, never a stop reason. */
export type StopReason = "end_turn" | "max_rounds" | "cancelled";

export type AgentEvent =
  | { readonly type: "text" | "reasoning"; readonly delta: string }
  | { readonly type: "tool_start"; readonly call: ToolCall }
  | {
      readonly type: "tool_result";
      readonly callId: string;
      readonly content: string;
      readonly isError: boolean;
    }
  | { readonly type: "usage"; readonly usage: Usage }
  | {
      /**
       * The history was compacted (`compact: "auto"`): its head replaced by a
       * summary. `before` / `after`: the prompt size in tokens (measured or
       * estimated); `usage`: what the summary requests cost — summed into
       * `result.usage`, never a `usage` event (those are the conversation's).
       */
      readonly type: "compaction";
      readonly before: number;
      readonly after: number;
      readonly usage: Usage;
    }
  | { readonly type: "turn_end"; readonly stop: StopReason };

/**
 * `true`: run the call. `false` or `{ deny }`: answer it as an error result
 * (the model reads it) without running it. A throw fails the run.
 */
export type Approve = (call: ToolCall) => Promise<boolean | { readonly deny: string }>;

/**
 * One run. Its sampling options (`SamplingOptions`) win over the model's; on
 * an Anthropic model only `temperature`, `topP` and `topK` are accepted — any
 * other is a `DevkitUsageError` before any request.
 */
export interface RunOptions extends SamplingOptions {
  readonly model: Model;
  readonly messages: readonly Message[];
  readonly tools?: readonly Tool[];
  /** Sent first; NOT returned in `result.messages` (pass it again with them). */
  readonly system?: string;
  /** Model rounds before a final no-tools answer is asked for; default unlimited. */
  readonly maxRounds?: number;
  readonly signal?: AbortSignal;
  /** Absent: every call runs. */
  readonly approve?: Approve;
  /**
   * `"auto"`: when the conversation no longer fits the model's context window,
   * summarise its head (once per run) and continue; `result.messages` is then
   * the compacted conversation. Needs a window: the model's `contextWindow`,
   * or one its server reports. Absent: no compaction.
   */
  readonly compact?: "auto";
}

export interface AgentResult {
  /** The conversation after the run, `system` option excluded; JSON-safe. */
  readonly messages: Message[];
  readonly stop: StopReason;
  /** The run's tokens, summed over its rounds. */
  readonly usage: Usage;
}

/** A started run: iterate it ONCE for the events; `result` settles whether or not it is iterated. */
export interface AgentRun extends AsyncIterable<AgentEvent> {
  readonly result: Promise<AgentResult>;
}
