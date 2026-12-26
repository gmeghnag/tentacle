/**
 * The model provider contract — the kernel's one definition
 * (docs/feat/tentacle-devkit.md S1). `@tentacle/core` re-exports every type here
 * under the same name and extends `KernelMessage` / `ChatRequest` with
 * tentacle's own fields; a pod's `ProxyModelProvider` implements the same
 * interface. Concrete adapters each target one wire format and normalise its
 * streaming and tool-calling quirks behind this single interface: the
 * OpenAI-compatible `/v1/chat/completions` endpoint and the native Anthropic
 * Messages API (`/v1/messages`). See ADR-003.
 */

export type Role = "system" | "user" | "assistant" | "tool";

/** A JSON Schema object, as the model receives it. */
export type JsonSchema = Record<string, unknown>;

/** A tool advertised to the model (parameters are JSON Schema, derived from Zod). */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
}

/** A tool invocation emitted by the model. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  /** Raw JSON arguments string exactly as produced by the model. */
  readonly arguments: string;
}

/**
 * An image ref (docs/feat/attachments-core.md): the same shape as the wire's
 * `AttachmentRef` (`@tentacle/protocol`, the wire truth) as a plain interface —
 * `id` is the bytes' lowercase hex sha256. Assignable both ways (a type test).
 */
export interface ImageRef {
  readonly id: string;
  readonly mimeType: string;
  readonly size: number;
  readonly name?: string;
}

/**
 * The fields of a message the kernel and its providers read. Tentacle's
 * `ChatMessage` (`@tentacle/core`) extends it with display/persistence facts the
 * providers never send.
 */
export interface KernelMessage {
  readonly role: Role;
  readonly content: string;
  /** Present on assistant messages that call tools. */
  readonly toolCalls?: readonly ToolCall[];
  /** Present on `role: "tool"` messages, linking a result to its call. */
  readonly toolCallId?: string;
  /** On a `role: "tool"` message whose result was an error: `true`, else absent. */
  readonly isError?: true;
  /** On a USER (or tool) message: image refs to send with it; non-empty when present. */
  readonly attachments?: readonly ImageRef[];
  /** On an ASSISTANT message: the model's own reasoning, re-sent to its producer only. */
  readonly reasoning?: ReasoningRecord;
}

/** The model's own reasoning for one assistant message, as its provider must get it back. */
export interface ReasoningRecord {
  /** `ModelProvider.id` of the producer: only that provider re-sends it (D5). */
  readonly source: string;
  readonly body: ReasoningBody;
}

export type ReasoningBody =
  /** OpenAI-compatible: the text, and the field it arrived in (sent back in the same one). */
  | {
      readonly format: "openai";
      readonly field: "reasoning_content" | "reasoning";
      readonly text: string;
    }
  /** Anthropic: the response's reasoning blocks, verbatim, in order. */
  | { readonly format: "anthropic"; readonly blocks: readonly AnthropicReasoningBlock[] };

export type AnthropicReasoningBlock =
  | { readonly type: "thinking"; readonly thinking: string; readonly signature: string }
  | { readonly type: "redacted_thinking"; readonly data: string };

export interface Usage {
  /** The whole prompt, cache hits included (what the context count uses). */
  readonly promptTokens: number;
  readonly completionTokens: number;
  /**
   * The part of `promptTokens` the provider served from its prompt cache
   * (Anthropic's `cache_read_input_tokens`, an OpenAI-compatible server's
   * `prompt_tokens_details.cached_tokens`). Absent when the server does not
   * report it — never 0, which would claim a full cache miss
   * (docs/feat/token-usage-log.md).
   */
  readonly cachedPromptTokens?: number;
}

/**
 * A token count from a provider's raw JSON, or `undefined` when it is not one.
 * Providers must pass every usage field through this: the same field is
 * `null` on some servers (LiteLLM-style proxies send
 * `prompt_tokens_details: {cached_tokens: null}`; the Anthropic API types its
 * cache counts nullable), and a `null` reaching the log writes an entry every
 * reader REFUSES — which poisons the whole session log, not just that field
 * (docs/feat/token-usage-log.md, fix round 1).
 */
export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Why a model's streamed reply ended, as the provider's own stop reason reads
 * (docs/fix/truncated-reply-silent.md). `length`: the reply was CUT at the
 * model's output limit (`finish_reason: "length"`, `max_tokens`, `refusal`);
 * `stop`: it finished on its own; `tool_calls`: it asked for tools;
 * `other`: the stream produced no stop reason at all — the body was cut, so
 * the reply is incomplete data, not a short answer.
 */
export type ModelStopReason = "stop" | "length" | "tool_calls" | "other";

/** A single event in the model's streamed response. */
export type StreamEvent =
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "reasoning"; readonly delta: string }
  | { readonly type: "tool_call"; readonly toolCall: ToolCall }
  | {
      readonly type: "done";
      readonly usage?: Usage;
      readonly stopReason?: ModelStopReason;
      /**
       * The response's reasoning, complete, for the loop to store on the
       * assistant message (docs/fix/reasoning-echo.md D2). Absent when the
       * model did not reason (or the provider does not echo).
       */
      readonly reasoning?: ReasoningRecord;
    };

/** The reasoning levels a model's config or a request may ask for (model-providers S5a). */
export type ReasoningEffort = "off" | "low" | "medium" | "high";

export interface ChatRequest {
  readonly messages: readonly KernelMessage[];
  readonly tools?: readonly ToolDefinition[];
  readonly temperature?: number;
  /**
   * Nucleus sampling (`top_p` on the wire, model-providers S5a). The request's
   * value wins over the model's configured default; neither set sends nothing.
   */
  readonly topP?: number;
  /**
   * Extra sampling knobs (docs/feat/model-sampling-params.md), provider
   * defaults like `topP`: the request's value wins, neither set sends nothing.
   * In-process only — NOT on the wire (`WireChatRequestSchema`), so a pod
   * session uses the laptop provider's own config.
   */
  readonly topK?: number;
  readonly minP?: number;
  readonly presencePenalty?: number;
  readonly frequencyPenalty?: number;
  readonly repetitionPenalty?: number;
  /**
   * How hard a reasoning model thinks (model-providers S5a). `"off"` sends the
   * provider's do-not-reason switches; `reasoning: "off"` (a voice turn) still
   * wins over any level here.
   */
  readonly reasoningEffort?: ReasoningEffort;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  /**
   * Where this side reads an image ref's bytes from (docs/feat/attachments-core.md).
   * Non-serialisable, like `signal` — it is NOT on the wire: a pod sends refs,
   * and the laptop's request carries whatever the laptop itself is allowed to read.
   */
  readonly attachments?: AttachmentSource;
  /**
   * `"off"`: do not reason on this request (a voice turn, C3). A provider that
   * cannot honour it ignores it — never an error, never a failed turn.
   */
  readonly reasoning?: "off";
}

/**
 * The bytes behind an image ref, or `null` when this source does not hold them
 * (absent is not an error: the provider shows a placeholder). Throw only for a
 * transient failure — the stream then rejects before any bytes reach a provider.
 */
export interface AttachmentSource {
  read(ref: ImageRef, signal?: AbortSignal): Promise<Uint8Array | null>;
}

/**
 * A model endpoint. Generic over the request type so tentacle's provider
 * (`ModelProvider` in core = `ModelProvider<ChatRequest>` there) can read its
 * own request fields; every kernel provider takes the kernel's base request.
 */
export interface ModelProvider<R extends ChatRequest = ChatRequest> {
  /** Stable identifier for logging / routing. */
  readonly id: string;
  /** Stream a completion as a sequence of events, ending with a `done` event. */
  stream(request: R): AsyncIterable<StreamEvent>;
  /**
   * The EXACT prompt size of `request` in tokens, counted by the provider
   * WITHOUT generating (Anthropic `count_tokens`, llama.cpp `/tokenize`).
   * `undefined`: this provider cannot — the caller falls back to an estimate.
   * Best effort: rejects on a transport failure, the caller treats it alike.
   * Optional (docs/feat/tui-target-badge.md).
   */
  countTokens?(request: R): Promise<number | undefined>;
  /**
   * The configured output cap this provider sends as `max_tokens` when the
   * request carries none. `undefined`: no cap is configured — the agent loop
   * then leaves `ChatRequest.maxTokens` unset (docs/feat/context-exhaustion-s2.md D2).
   */
  readonly maxOutputTokens?: number | undefined;
  /**
   * The context window the SERVER reports (llama.cpp `/props` `n_ctx`, vLLM
   * `max_model_len`, Strata `meta.n_ctx`, Ollama `/api/ps` `context_length`),
   * probed at most once per provider instance — plus, on a provider that says
   * the model is not loaded yet, a bounded few re-probes after a request.
   * `undefined`: unknown. Never rejects (docs/feat/context-exhaustion-s2.md D3,
   * docs/fix/context-window-engines.md D1).
   */
  serverContextWindow?(): Promise<number | undefined>;
}
