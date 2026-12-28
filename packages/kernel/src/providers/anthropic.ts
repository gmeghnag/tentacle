import type {
  AnthropicReasoningBlock,
  ChatRequest,
  KernelMessage,
  ModelProvider,
  ModelStopReason,
  ReasoningEffort,
  ReasoningRecord,
  StreamEvent,
  ToolCall,
  ToolDefinition,
  Usage,
} from "../model.ts";
import { tokenCount } from "../model.ts";
import { wireArguments } from "../wire-arguments.ts";
import { applyCacheControl } from "./anthropic-cache.ts";
import {
  type ImageBuildOptions,
  NO_IMAGES,
  buildImageOptions,
  imageLimits,
  requestImageBudget,
  strayRefsText,
  toolImageBudget,
  toolResultImages,
  toolResultText,
  userParts,
} from "./images.ts";
/**
 * Anthropic Messages API provider.
 *
 * Implements `ModelProvider` against `POST {baseURL}/messages` and normalises
 * the Messages wire format behind the core `StreamEvent` contract, mirroring
 * `openai-provider.ts`:
 *   - `text_delta`            → `text`
 *   - `thinking_delta`        → `reasoning`; the closed, signed `thinking` and
 *     `redacted_thinking` blocks → `done.reasoning`, sent back first on that
 *     assistant message (docs/fix/reasoning-echo.md D2/D3)
 *   - `tool_use` blocks (id/name from `content_block_start`, `input` JSON
 *     accumulated from `input_json_delta`) → one `tool_call` per block, emitted
 *     once the message completes — never for a call cut short (`max_tokens`,
 *     `refusal`, or a stream that ends mid-block): those throw instead
 *   - `message_start`/`message_delta` usage → `done`
 *
 * Request mapping is the reverse: the top-level `system` field, `tool_use`
 * content blocks on assistant turns, and `tool_result` user messages for tool
 * results.
 */
import { toDraft2020 } from "./json-schema-2020.ts";
import {
  ModelRequestError,
  ModelServerError,
  inBandError,
  inBandErrorFromText,
  parseRetryAfter,
} from "./openai.ts";
import {
  NO_SAMPLING_DROP,
  type NamedSamplingFields,
  type SamplingDrop,
} from "./sampling-fields.ts";
import { parseSSE } from "./sse.ts";

/** Default Messages API version header (overridable for gateways). */
export const ANTHROPIC_DEFAULT_VERSION = "2023-06-01";
/**
 * `max_tokens` is required by the API; the default when the request omits it.
 * Requests always stream, so this can be generous: a low cap truncates large
 * tool inputs (a whole-file write) mid-JSON.
 */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 64000;
/**
 * Stop reasons that mean a `tool_use` in the message may be partial.
 * `model_context_window_exceeded` is a `length` stop the classifier attributes
 * from usage (docs/feat/context-exhaustion-s2.md D8), never a finished reply.
 */
const TRUNCATING_STOP_REASONS = new Set(["max_tokens", "refusal", "model_context_window_exceeded"]);

export interface AnthropicProviderConfig {
  /** Base URL including the API version, e.g. `https://api.anthropic.com/v1`. */
  readonly baseURL: string;
  /** Model id passed to the endpoint. */
  readonly model: string;
  readonly apiKey?: string;
  /** `max_tokens` when the request sets none. Defaults to `ANTHROPIC_DEFAULT_MAX_TOKENS`. */
  readonly maxTokens?: number;
  /** `temperature` when the request sets none; unset → omitted (the API's default). */
  readonly temperature?: number;
  /** `top_p` when the request sets none; unset → omitted. */
  readonly topP?: number;
  /** `top_k` when the request sets none (docs/feat/model-sampling-params.md); unset → omitted. */
  readonly topK?: number;
  /**
   * `output_config.effort` when the request sets none (model-providers S5a).
   * `"off"` asks for no reasoning: this provider asks for none anyway, so it
   * sends nothing.
   */
  readonly reasoningEffort?: ReasoningEffort;
  /** `anthropic-version` header. Defaults to `ANTHROPIC_DEFAULT_VERSION`. */
  readonly anthropicVersion?: string;
  /** Overrides the derived `id`. */
  readonly id?: string;
  /** Injectable fetch, for tests. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /**
   * Whether this model takes images at all (docs/feat/attachments-core.md, Q5).
   * Default TRUE (every current Claude model does). When false, an image ref is
   * never read and the model sees a text placeholder instead.
   */
  readonly images?: boolean;
  /**
   * The most raw bytes ONE image may have on this model's wire. Defaults to
   * `ANTHROPIC_MAX_IMAGE_BYTES` (5 MB of base64, the documented cap). An image
   * over it is never read and never sent — a placeholder naming the limit takes
   * its place, so it can never become a 400 on every later turn of the session.
   */
  readonly maxImageBytes?: number;
  /**
   * How many tool-result images one request inlines (newest first). Defaults
   * to `MAX_TOOL_IMAGES` (docs/feat/pdf-images.md, owner Q2).
   */
  readonly maxToolImages?: number;
  /**
   * The tools whose result images are screen frames, under their own smaller
   * budget (`MAX_FRAMES`). Default none (`NO_FRAME_TOOLS`); tentacle's
   * `@tentacle/providers` binds its own tool names.
   */
  readonly frameTools?: readonly string[];
  /** The note on a frame left out by that budget; default `defaultFrameNote`. */
  readonly frameNote?: (label: string) => string;
  /**
   * Probe the context window (`serverContextWindow`) from the Models API
   * (docs/feat/tentacle-devkit.md S3c-2). Default OFF: only the devkit's
   * `createAnthropic` sets it — tentacle's Anthropic provider reports no
   * server window, so its budget window never moves (`agent.ts` `budgetWindow`).
   */
  readonly probeWindow?: boolean;
}

/**
 * Context windows of Claude models, by exact id — the fallback when the
 * Models API cannot be read (Anthropic's models table, 2026-12-10). A dated
 * alias, or a gateway id (`anthropic.…`), is not in it: `undefined`.
 */
export const ANTHROPIC_KNOWN_WINDOWS: Readonly<Record<string, number>> = {
  "claude-fable-5-2": 1_000_000,
  "claude-fable-5-1": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-opus-5-6": 1_000_000,
  "claude-opus-5-5": 1_000_000,
  "claude-opus-5": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "claude-sonnet-5-6": 1_000_000,
  "claude-sonnet-5-5": 1_000_000,
  "claude-sonnet-5": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
  "claude-haiku-5-5": 1_000_000,
  "claude-haiku-4-5": 200_000,
};

/** The bound on the Models API window probe (as the OpenAI-compatible one). */
export const ANTHROPIC_WINDOW_PROBE_TIMEOUT_MS = 1500;

/** A content block while streaming: text/thinking accumulate, tool_use buffers JSON. */
interface OpenBlock {
  readonly type: string;
  /** tool_use only: the block id from `content_block_start`. */
  readonly id: string;
  /** tool_use only: the tool name from `content_block_start`. */
  readonly name: string;
  /** tool_use only: accumulated `input_json_delta` partials. */
  args: string;
  /** thinking only: the accumulated `thinking_delta` text (docs/fix/reasoning-echo.md D2). */
  thinking: string;
  /** thinking only: its `signature` (from `signature_delta`); unsigned ⇒ never echoed. */
  signature: string;
  /** redacted_thinking only: its opaque `data`. */
  readonly data: string;
}

export class AnthropicProvider implements ModelProvider {
  readonly id: string;
  private readonly config: AnthropicProviderConfig;
  private readonly doFetch: typeof fetch;
  /**
   * Which of `top_p`/`output_config` this endpoint 400ed a request for and
   * accepted without (S5a): never send THAT field again. A 400 that named
   * neither costs one retry without both and latches nothing, so a cause we did
   * not identify never drops a configured value for the provider's lifetime.
   */
  private samplingRefused: SamplingDrop = NO_SAMPLING_DROP;

  /**
   * The context window, from `GET {baseURL}/models/{model}` → `max_input_tokens`,
   * else `ANTHROPIC_KNOWN_WINDOWS`, else `undefined`. Memoised, bounded, never
   * rejects. Assigned PER INSTANCE and only with `probeWindow`: a provider
   * without the flag has no such property at all (S3c revision 1, R5).
   */
  declare readonly serverContextWindow?: () => Promise<number | undefined>;

  constructor(config: AnthropicProviderConfig) {
    this.config = config;
    this.id = config.id ?? `anthropic:${config.model}`;
    this.doFetch = config.fetch ?? fetch;
    if (config.probeWindow === true) {
      let probed: Promise<number | undefined> | undefined;
      Object.defineProperty(this, "serverContextWindow", {
        value: (): Promise<number | undefined> => {
          probed ??= this.probeWindow();
          return probed;
        },
        enumerable: false,
      });
    }
  }

  /** One bounded Models API read; any failure falls back to the known table. */
  private async probeWindow(): Promise<number | undefined> {
    const known = ANTHROPIC_KNOWN_WINDOWS[this.config.model];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ANTHROPIC_WINDOW_PROBE_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        "anthropic-version": this.config.anthropicVersion ?? ANTHROPIC_DEFAULT_VERSION,
      };
      if (this.config.apiKey) {
        headers["x-api-key"] = this.config.apiKey;
      }
      const url = `${this.config.baseURL.replace(/\/$/, "")}/models/${encodeURIComponent(this.config.model)}`;
      const read = (async () => {
        const res = await this.doFetch(url, { method: "GET", headers, signal: controller.signal });
        if (!res.ok) {
          return undefined;
        }
        const body = (await res.json()) as { max_input_tokens?: unknown };
        const window = body.max_input_tokens;
        return typeof window === "number" && Number.isInteger(window) && window > 0
          ? window
          : undefined;
      })();
      const cut = new Promise<undefined>((resolve) => {
        controller.signal.addEventListener("abort", () => resolve(undefined), { once: true });
      });
      return (await Promise.race([read.catch(() => undefined), cut])) ?? known;
    } catch {
      return known;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  /** The `max_tokens` this provider always sends when the request has none (D2). */
  get maxOutputTokens(): number {
    return this.config.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS;
  }

  /**
   * The exact prompt size via `POST /messages/count_tokens` — no generation, no
   * charge. `undefined` on any non-2xx or unexpected shape (the caller falls
   * back to an estimate); a transport failure rejects (same fallback).
   */
  async countTokens(request: ChatRequest): Promise<number | undefined> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": this.config.anthropicVersion ?? ANTHROPIC_DEFAULT_VERSION,
    };
    if (this.config.apiKey) {
      headers["x-api-key"] = this.config.apiKey;
    }
    // The stream payload minus what only generation uses.
    const options = await this.imageOptions(request);
    const {
      max_tokens: _m,
      stream: _s,
      temperature: _t,
      top_p: _p,
      top_k: _k,
      output_config: _o,
      ...body
    } = buildPayload(this.config.model, request, this.config.maxTokens, options, this.id);
    const init: RequestInit = { method: "POST", headers, body: JSON.stringify(body) };
    if (request.signal) {
      init.signal = request.signal;
    }
    const res = await this.doFetch(`${this.config.baseURL}/messages/count_tokens`, init);
    if (!res.ok) {
      return undefined;
    }
    const json = (await res.json().catch(() => null)) as { input_tokens?: unknown } | null;
    const n = json?.input_tokens;
    return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : undefined;
  }

  /**
   * What this request may inline. `images: false` reads NOTHING (a model with
   * no vision must not cost a byte read); the refs still reach the model as
   * text placeholders.
   */
  private imageOptions(request: ChatRequest): Promise<ImageBuildOptions> {
    const limits = imageLimits("anthropic", this.config);
    return buildImageOptions(
      request,
      limits,
      toolImageBudget(this.config.maxToolImages),
      requestImageBudget("anthropic", limits),
      this.config.frameTools,
      this.config.frameNote,
    );
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": this.config.anthropicVersion ?? ANTHROPIC_DEFAULT_VERSION,
    };
    if (this.config.apiKey) {
      headers["x-api-key"] = this.config.apiKey;
    }

    const images = await this.imageOptions(request);
    const build = (dropSampling: SamplingDrop) =>
      buildPayload(
        this.config.model,
        request,
        this.config.maxTokens,
        images,
        this.id,
        this.config,
        dropSampling,
      );
    const payload = build(this.samplingRefused);
    applyCacheControl(payload);
    const post = (): Promise<Response> => {
      const init: RequestInit = { method: "POST", headers, body: JSON.stringify(payload) };
      if (request.signal) {
        init.signal = request.signal;
      }
      return this.doFetch(`${this.config.baseURL}/messages`, init);
    };

    let res = await post();
    // S5a: this endpoint may not know `top_p`/`output_config` — one retry
    // without them, never a failed turn. Only a field the 400 body NAMES is
    // latched when the retry succeeds; an unnamed 400 drops both for the retry
    // but is not remembered (the review's silent-drop fix).
    const sendsTopP = (request.topP ?? this.config.topP) !== undefined;
    // `top_k`: the ONE non-standard group member this wire takes.
    const sendsExtra = (request.topK ?? this.config.topK) !== undefined;
    const effort = request.reasoningEffort ?? this.config.reasoningEffort;
    const sendsEffort = effort !== undefined && effort !== "off";
    const willSample =
      (!this.samplingRefused.topP && sendsTopP) ||
      (!this.samplingRefused.effort && sendsEffort) ||
      (!this.samplingRefused.extra && sendsExtra);
    if (res.status === 400 && willSample) {
      const named = namesSamplingFields(await safeText(res));
      const drop: SamplingDrop = {
        topP:
          this.samplingRefused.topP ||
          (sendsTopP && !this.samplingRefused.topP && (named.topP || !named.any)),
        effort:
          this.samplingRefused.effort ||
          (sendsEffort && !this.samplingRefused.effort && (named.effort || !named.any)),
        extra:
          this.samplingRefused.extra ||
          (sendsExtra && !this.samplingRefused.extra && (named.extra || !named.any)),
      };
      const plain = build(drop);
      applyCacheControl(plain);
      const init: RequestInit = { method: "POST", headers, body: JSON.stringify(plain) };
      if (request.signal) {
        init.signal = request.signal;
      }
      res = await this.doFetch(`${this.config.baseURL}/messages`, init);
      if (res.ok) {
        this.samplingRefused = {
          topP: this.samplingRefused.topP || (sendsTopP && named.topP),
          effort: this.samplingRefused.effort || (sendsEffort && named.effort),
          extra: this.samplingRefused.extra || (sendsExtra && named.extra),
        };
      }
    }
    if (!res.ok || !res.body) {
      const body = await safeText(res);
      throw new ModelRequestError(
        res.status,
        body,
        anthropicErrorHint(res.status, body),
        parseRetryAfter(res.headers),
      );
    }

    const blocks = new Map<number, OpenBlock>();
    // The response's reasoning blocks, closed and complete, in stream order:
    // handed to the loop on `done` so they can be sent back (D2).
    const reasoning: AnthropicReasoningBlock[] = [];
    // Completed tool calls are held until the message's stop reason is known:
    // a call cut by `max_tokens` must never reach the agent loop as if whole.
    const toolCalls: StreamEvent[] = [];
    let stopReason: string | undefined;
    let usage: Usage | undefined;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    /** The cache-hit part of the prompt, when the server reports one (docs/feat/token-usage-log.md). */
    let cachedPromptTokens: number | undefined;

    for await (const item of parseSSE(res.body, request.signal)) {
      if (item.field === "error") {
        throw inBandErrorFromText(item.value);
      }
      const data = item.value;
      if (data.length === 0) {
        continue;
      }
      const event = parseEvent(data);
      if (!event) {
        continue;
      }
      switch (event.type) {
        case "message_start": {
          const start = event.message?.usage;
          // With prompt caching `input_tokens` is only the uncached tail: the
          // prompt's size adds what was written to and read from the cache
          // (docs/feat/context-awareness.md; it feeds the context count).
          // Every count goes through `tokenCount`: the API types the cache ones
          // NULLABLE, and a `null` (or a junk number) must never reach the log
          // (docs/feat/token-usage-log.md, fix round 1).
          const input = tokenCount(start?.input_tokens);
          if (input !== undefined) {
            promptTokens =
              input +
              (tokenCount(start?.cache_creation_input_tokens) ?? 0) +
              (tokenCount(start?.cache_read_input_tokens) ?? 0);
            // Only a cache READ is a hit: a created cache entry was written,
            // so those tokens cost a full prompt this time.
            cachedPromptTokens = tokenCount(start?.cache_read_input_tokens);
          }
          break;
        }
        case "content_block_start":
        case "content_block_delta":
        case "content_block_stop": {
          // Content-block events always carry a block index; skip a malformed one.
          if (event.index === undefined) {
            continue;
          }
          const index = event.index;
          if (event.type === "content_block_start") {
            const block = event.content_block;
            blocks.set(index, {
              type: block?.type ?? "",
              id: block?.id ?? "",
              name: block?.name ?? "",
              args: "",
              thinking: stringOr(block?.thinking),
              signature: stringOr(block?.signature),
              data: stringOr(block?.data),
            });
          } else if (event.type === "content_block_delta") {
            const block = blocks.get(index);
            const delta = event.delta;
            if (!block || !delta) {
              continue;
            }
            switch (delta.type) {
              case "text_delta":
                if (delta.text) {
                  yield { type: "text", delta: delta.text };
                }
                break;
              case "thinking_delta":
                if (delta.thinking) {
                  block.thinking += delta.thinking;
                  yield { type: "reasoning", delta: delta.thinking };
                }
                break;
              case "input_json_delta":
                if (delta.partial_json) {
                  block.args += delta.partial_json;
                }
                break;
              // The thinking block's integrity signature: not shown, but it must
              // go back with the block (an unsigned thinking block is a 400).
              case "signature_delta":
                if (typeof delta.signature === "string") {
                  block.signature = delta.signature;
                }
                break;
              default:
                break;
            }
          } else {
            const block = blocks.get(index);
            blocks.delete(index);
            if (block?.type === "tool_use") {
              toolCalls.push(toolCallEvent(block));
            } else if (block) {
              const kept = reasoningBlock(block);
              if (kept) {
                reasoning.push(kept);
              }
            }
          }
          break;
        }
        case "message_delta": {
          const delta = event.usage;
          const output = tokenCount(delta?.output_tokens);
          if (output !== undefined) {
            completionTokens = output;
          }
          if (event.delta?.stop_reason) {
            stopReason = event.delta.stop_reason;
          }
          break;
        }
        case "message_stop":
          break;
        // In-band errors arrive as `type: "error"`, the kind in `error.type`.
        case "error":
          throw (
            inBandError(event) ??
            new ModelServerError(JSON.stringify(event.error ?? event).slice(0, 200))
          );
        default:
          break;
      }
    }

    // A tool_use block still open at end-of-stream (no `content_block_stop`)
    // holds truncated JSON. Emitting it would put an invalid call into the
    // history (docs/eval/sse-abort-truncated-toolcall.md), so fail loud.
    for (const block of blocks.values()) {
      if (block.type === "tool_use") {
        throw new ModelRequestError(
          0,
          `stream ended inside a tool_use block (${block.name}); the partial call was not run`,
        );
      }
    }
    if (
      toolCalls.length > 0 &&
      stopReason !== undefined &&
      TRUNCATING_STOP_REASONS.has(stopReason)
    ) {
      const cap =
        stopReason === "max_tokens"
          ? ` (max_tokens=${payloadMaxTokens(request, this.config.maxTokens)})`
          : "";
      throw new ModelRequestError(
        0,
        `response stopped on ${stopReason} while emitting a tool call; the call was not run${cap}`,
      );
    }
    for (const call of toolCalls) {
      yield call;
    }

    if (promptTokens !== undefined || completionTokens !== undefined) {
      usage = {
        promptTokens: promptTokens ?? 0,
        completionTokens: completionTokens ?? 0,
        ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
      };
    }
    // A cut TEXT reply is reported, not refused here (the call refusal above is
    // the provider's own, because a partial call must never enter the history):
    // the agent loop re-asks once and shows the notice
    // (docs/fix/truncated-reply-silent.md). No `stop_reason` at all means the
    // body was cut mid-stream, which the loop fails the turn on.
    yield doneEvent(
      usage,
      stopReason === undefined ? "other" : normalizeStopReason(stopReason),
      reasoning.length > 0
        ? { source: this.id, body: { format: "anthropic", blocks: reasoning } }
        : undefined,
    );
  }
}

/**
 * A closed block as the API wants it back, or undefined (D2): a `thinking`
 * block only with its signature (empty text is fine — `display: "omitted"`;
 * no signature means a cut stream, and echoing it would 400), a
 * `redacted_thinking` block only with its data. Anything else is not reasoning.
 */
function reasoningBlock(block: OpenBlock): AnthropicReasoningBlock | undefined {
  if (block.type === "thinking" && block.signature !== "") {
    return { type: "thinking", thinking: block.thinking, signature: block.signature };
  }
  if (block.type === "redacted_thinking" && block.data !== "") {
    return { type: "redacted_thinking", data: block.data };
  }
  return undefined;
}

function stringOr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Anthropic's `stop_reason` in the shared vocabulary: `max_tokens`/`refusal`
 * CUT the reply (`TRUNCATING_STOP_REASONS`), `tool_use` asked for tools, and
 * everything else (`end_turn`, `stop_sequence`, …) finished on its own.
 */
function normalizeStopReason(reason: string): ModelStopReason {
  if (TRUNCATING_STOP_REASONS.has(reason)) {
    return "length";
  }
  return reason === "tool_use" ? "tool_calls" : "stop";
}

/** `done` with its optional fields only when they were measured. */
function doneEvent(
  usage: Usage | undefined,
  stopReason: ModelStopReason,
  reasoning: ReasoningRecord | undefined,
): StreamEvent {
  return {
    type: "done",
    ...(usage ? { usage } : {}),
    stopReason,
    ...(reasoning ? { reasoning } : {}),
  };
}

/** A complete `tool_call` event from an accumulated (or flushed) tool_use block. */
function toolCallEvent(block: OpenBlock): StreamEvent {
  return {
    type: "tool_call",
    toolCall: {
      id: block.id || crypto.randomUUID(),
      name: block.name,
      arguments: block.args.trim() === "" ? "{}" : block.args,
    },
  };
}

interface AnthropicEvent {
  readonly type: string;
  readonly index?: number;
  readonly message?: {
    readonly usage?: {
      readonly input_tokens?: number;
      readonly output_tokens?: number;
      readonly cache_creation_input_tokens?: number | null;
      readonly cache_read_input_tokens?: number | null;
    };
  };
  readonly content_block?: {
    readonly type?: string;
    readonly id?: string;
    readonly name?: string;
    readonly thinking?: unknown;
    readonly signature?: unknown;
    readonly data?: unknown;
  };
  readonly delta?: {
    readonly type?: string;
    readonly stop_reason?: string;
    readonly text?: string;
    readonly thinking?: string;
    readonly signature?: unknown;
    readonly partial_json?: string;
  };
  readonly usage?: { readonly output_tokens?: number };
  readonly error?: unknown;
}

function parseEvent(data: string): AnthropicEvent | null {
  try {
    return JSON.parse(data) as AnthropicEvent;
  } catch {
    return null;
  }
}

/**
 * Build the Messages API payload. The system prompt (a `role:"system"` message
 * in the harness history) becomes the top-level `system` field; assistant tool
 * calls become `tool_use` content blocks; runs of `role:"tool"` results become
 * single `user` messages of `tool_result` blocks.
 *
 * A user message that carries image refs becomes a content-block array with the
 * images FIRST, then its text — never dropped, even when the text is empty (an
 * image-only prompt). `options` is the resolved bytes (default: none, so every
 * existing caller compiles and behaves exactly as before).
 */
/**
 * One `tool_result` block (docs/feat/pdf-images.md D7). A result without refs
 * keeps its plain string content (unchanged bytes, cache-stable). With refs, the
 * content becomes `[text, …image blocks, …a reason line per ref not inlined]`
 * — the documented shape for a tool returning images — or, when nothing is
 * inlined, the string plus its reason lines. Never a silent drop. An empty text
 * block is a 400, so empty text is left out.
 */
function toolResultBlock(
  message: KernelMessage,
  options: ImageBuildOptions,
): Record<string, unknown> {
  const { images, lines } = toolResultImages(message, options);
  const block = { type: "tool_result", tool_use_id: message.toolCallId ?? "" };
  if (images.length === 0) {
    return { ...block, content: toolResultText(message.content, lines) };
  }
  const content: Record<string, unknown>[] = [];
  if (message.content !== "") {
    content.push({ type: "text", text: message.content });
  }
  for (const image of images) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: image.mimeType, data: image.base64 },
    });
  }
  if (lines.length > 0) {
    content.push({ type: "text", text: lines.join("\n") });
  }
  return { ...block, content };
}

export function buildPayload(
  model: string,
  req: ChatRequest,
  defaultMaxTokens?: number,
  options: ImageBuildOptions = NO_IMAGES,
  /** The provider's `id`: only reasoning it produced is sent back (D5). None ⇒ none sent. */
  echoSource?: string,
  /** The model entry's configured sampling defaults (model-providers S5a). */
  defaults: Pick<AnthropicProviderConfig, "temperature" | "topP" | "reasoningEffort" | "topK"> = {},
  /** Omit the sampling fields the server refused once (S5a). */
  dropSampling: SamplingDrop = NO_SAMPLING_DROP,
): Record<string, unknown> {
  const systems: string[] = [];
  const messages: Record<string, unknown>[] = [];
  // The user messages this build created FOR tool results: the ONLY ones a
  // later tool result may merge into (a multimodal user turn must stay its own
  // message — merging a `tool_result` block into images is a 400).
  const toolTurns = new Set<Record<string, unknown>>();
  for (const message of req.messages) {
    if (message.role === "system") {
      if (message.content !== "") {
        systems.push(message.content);
      }
      continue;
    }
    if (message.role === "tool") {
      // Collapse consecutive tool results into one user turn: parallel results
      // belong in a single message (the harness emits one tool message per
      // call, in order).
      const block = toolResultBlock(message, options);
      const prev = messages.at(-1);
      if (
        prev !== undefined &&
        prev.role === "user" &&
        Array.isArray(prev.content) &&
        toolTurns.has(prev)
      ) {
        (prev.content as Record<string, unknown>[]).push(block);
      } else {
        const turn: Record<string, unknown> = { role: "user", content: [block] };
        toolTurns.add(turn);
        messages.push(turn);
      }
      continue;
    }
    // A user message with refs: images first, then its text (D10).
    if (message.role === "user" && (message.attachments?.length ?? 0) > 0) {
      const parts = userParts(message, options);
      messages.push({
        role: "user",
        content: parts.map((part) =>
          part.kind === "image"
            ? {
                type: "image",
                source: { type: "base64", media_type: part.mimeType, data: part.base64 },
              }
            : { type: "text", text: part.text },
        ),
      });
      continue;
    }
    // user / assistant. Plain text stays a string (the simplest valid form);
    // only an assistant turn with tool calls or its own reasoning needs content
    // blocks (reasoning, text, tool_use).
    const stray = strayRefsText(message, options);
    const calls = message.toolCalls ?? [];
    const reasoning = echoSource === undefined ? [] : ownReasoningBlocks(message, echoSource);
    if (calls.length === 0) {
      // The API rejects empty content; the loop can persist an empty assistant
      // turn (a stalled round). Dropping it is safe: consecutive same-role
      // turns are merged by the API. A reasoning-only turn is dropped too: the
      // API rejects an assistant turn whose only content is thinking (D3).
      if (message.content === "" && stray === "") {
        continue;
      }
      if (reasoning.length === 0) {
        messages.push({ role: message.role, content: `${message.content}${stray}` });
        continue;
      }
    }
    // Reasoning FIRST, verbatim and in stream order (D3); never last, so a
    // cache breakpoint never lands on it (anthropic-cache.ts `mark`, P8).
    const content: Record<string, unknown>[] = reasoning.map((block) =>
      block.type === "thinking"
        ? { type: "thinking", thinking: block.thinking, signature: block.signature }
        : { type: "redacted_thinking", data: block.data },
    );
    if (message.content !== "" || stray !== "") {
      content.push({ type: "text", text: `${message.content}${stray}` });
    }
    for (const call of calls) {
      content.push({ type: "tool_use", id: call.id, name: call.name, input: parseArgs(call) });
    }
    messages.push({ role: message.role, content });
  }

  const payload: Record<string, unknown> = {
    model,
    messages,
    max_tokens: payloadMaxTokens(req, defaultMaxTokens),
    stream: true,
  };
  if (systems.length > 0) {
    payload.system = systems.join("\n\n");
  }
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools.map(toWireTool);
  }
  const temperature = req.temperature ?? defaults.temperature;
  if (temperature !== undefined) {
    payload.temperature = temperature;
  }
  const topP = req.topP ?? defaults.topP;
  if (topP !== undefined && !dropSampling.topP) {
    payload.top_p = topP;
  }
  // `top_k` is the only extra sampling knob this wire takes
  // (docs/feat/model-sampling-params.md); the penalties are never read here.
  const topK = req.topK ?? defaults.topK;
  if (topK !== undefined && !dropSampling.extra) {
    payload.top_k = topK;
  }
  // `off` asks for no reasoning, which this provider never requests anyway.
  const effort = req.reasoningEffort ?? defaults.reasoningEffort;
  if (effort !== undefined && effort !== "off" && !dropSampling.effort) {
    payload.output_config = { effort };
  }
  return payload;
}

/**
 * The reasoning blocks to send back on this message: only an assistant
 * message's own Anthropic-format record, produced by THIS provider (D5 — a
 * record of another model or format stays in the history, never on this wire).
 */
function ownReasoningBlocks(
  message: KernelMessage,
  source: string,
): readonly AnthropicReasoningBlock[] {
  const record = message.reasoning;
  if (message.role !== "assistant" || !record || record.source !== source) {
    return [];
  }
  return record.body.format === "anthropic" ? record.body.blocks : [];
}

/** Which of `top_p`/`output_config`/`top_k` a 400 body names (S5a). */
function namesSamplingFields(body: string): NamedSamplingFields {
  const topP = /\btop_p\b/.test(body);
  const effort = /\boutput_config\b|\beffort\b/.test(body);
  const extra = /\btop_k\b/.test(body);
  return { topP, effort, extra, any: topP || effort || extra };
}

function payloadMaxTokens(req: ChatRequest, defaultMaxTokens?: number): number {
  return req.maxTokens ?? defaultMaxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS;
}

function parseArgs(call: ToolCall): unknown {
  const trimmed = call.arguments.trim();
  if (trimmed === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    // `tool_use.input` must be an object: the model's copy is repaired
    // agent-side (`wireArguments`); this catches a request built elsewhere (a
    // pod relay; docs/feat/history-validity-invariant.md).
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    // A broken body degrades to an empty input rather than breaking the whole request.
    return {};
  }
}

function toWireTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: toDraft2020(tool.parameters),
  };
}

/**
 * An actionable hint for the non-2xx errors a misconfiguration produces, so the
 * TUI says which setting to fix instead of only echoing the API's error body.
 * Returns undefined when there is nothing specific to suggest.
 */
export function anthropicErrorHint(status: number, body: string): string | undefined {
  let type: unknown;
  try {
    type = (JSON.parse(body) as { error?: { type?: unknown } }).error?.type;
  } catch {
    return undefined;
  }
  if (status === 404 && type === "not_found_error") {
    return "check the model id: set model.model in config.jsonc, TENTACLE_MODEL, or --model on the command that starts the session (e.g. claude-opus-5-5)";
  }
  if ((status === 401 || status === 403) && type === "authentication_error") {
    return "check the API key: set model.apiKeyCommand / model.apiKey in config.jsonc or TENTACLE_MODEL_API_KEY";
  }
  return undefined;
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}
