/**
 * OpenAI-compatible model provider.
 *
 * Implements `ModelProvider` against any `/v1/chat/completions` endpoint
 * (local llama.cpp / vLLM / cloud). Streams via `fetch` + SSE and normalises
 * quirks behind the core `StreamEvent` contract:
 *   - visible text              → `text`
 *   - reasoning (`reasoning_content` or `reasoning`) → `reasoning`
 *   - incrementally-streamed tool calls, reassembled per index → `tool_call`
 *   - usage (when the server reports it)             → `done`
 *   - `finish_reason` (`stop`/`length`/`tool_calls`) → `done.stopReason`
 */

import { DSML_REASK_NOTE, hasDsmlToolCallMarkup } from "../dsml.ts";
import type {
  ChatRequest,
  KernelMessage,
  ModelProvider,
  ModelStopReason,
  ReasoningEffort,
  ReasoningRecord,
  StreamEvent,
  ToolDefinition,
  Usage,
} from "../model.ts";
import { tokenCount } from "../model.ts";
import {
  ToolCallLeakError,
  describeToolCallLeak,
  findTrailingToolCallMarkup,
  xmlLeakNote,
} from "../tool-call-leak.ts";
import { wireArguments } from "../wire-arguments.ts";
import {
  type ImageBuildOptions,
  type ImagePart,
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
import { toDraft2020 } from "./json-schema-2020.ts";
import {
  DROP_ALL_SAMPLING,
  NO_NAMED_SAMPLING,
  NO_SAMPLING_DROP,
  type NamedSamplingFields,
  type SamplingDrop,
} from "./sampling-fields.ts";
import {
  asRecord,
  positiveInt,
  propsFacts,
  psRow,
  psRows,
  windowFromModelsRow,
} from "./server-facts.ts";
import { parseSSE } from "./sse.ts";
import { ToolCallAssembler, type WireToolCallDelta } from "./tool-call-stream.ts";

/** The server-window probe's bound (docs/feat/context-exhaustion-s2.md D3). */
export const SERVER_WINDOW_PROBE_TIMEOUT_MS = 1500;

/**
 * How many times a RETRYABLE probe miss (the model was not loaded) is re-done,
 * one per request this provider sent (docs/fix/context-window-engines.md OD2).
 */
export const SERVER_WINDOW_REPROBES = 3;

/** What one probe learned: the window, and whether the miss can be re-probed. */
interface ServerWindowProbe {
  readonly window: number | undefined;
  /** True only when a request may teach the server about the model (Ollama). */
  readonly retry: boolean;
}

const PROBE_MISS: ServerWindowProbe = { window: undefined, retry: false };

export interface OpenAIProviderConfig {
  /** Base URL including the API version, e.g. `http://host:8080/v1`. */
  readonly baseURL: string;
  /** Model id passed to the endpoint. */
  readonly model: string;
  readonly apiKey?: string;
  /** `max_tokens` when the request sets none; unset → omitted (server default). */
  readonly maxTokens?: number;
  /** `temperature` when the request sets none; unset → omitted (server default). */
  readonly temperature?: number;
  /** `top_p` when the request sets none; unset → omitted (server default). */
  readonly topP?: number;
  /** `top_k` when the request sets none (docs/feat/model-sampling-params.md); unset → omitted. */
  readonly topK?: number;
  /** `min_p` when the request sets none; unset → omitted (server default). */
  readonly minP?: number;
  /** `presence_penalty` when the request sets none; unset → omitted (server default). */
  readonly presencePenalty?: number;
  /** `frequency_penalty` when the request sets none; unset → omitted (server default). */
  readonly frequencyPenalty?: number;
  /** `repetition_penalty` when the request sets none; unset → omitted (server default). */
  readonly repetitionPenalty?: number;
  /**
   * `reasoning_effort` when the request sets none (model-providers S5a);
   * `"off"` sends the two do-not-reason switches instead.
   */
  readonly reasoningEffort?: ReasoningEffort;
  /** Overrides the derived `id`. */
  readonly id?: string;
  /** Injectable fetch, for tests. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /**
   * Whether this model takes images at all (docs/feat/attachments-core.md, Q5).
   * Default FALSE: an OpenAI-COMPATIBLE endpoint here is usually a local
   * llama.cpp/vLLM server whose model may not be multimodal, and sending an
   * unknown model an image block is a 400. `model.images: true` opts in.
   */
  readonly images?: boolean;
  /**
   * The most raw bytes ONE image may have on this endpoint. Defaults to
   * `OPENAI_MAX_IMAGE_BYTES`, deliberately conservative: the model behind an
   * OpenAI-compatible URL is unknown (a local llama.cpp may take less than any
   * documented cloud cap). An image over it is never read or sent.
   */
  readonly maxImageBytes?: number;
  /**
   * How many tool-result images one request inlines (newest first), with
   * `images: true` only. Defaults to `MAX_TOOL_IMAGES` (docs/feat/pdf-images.md Q2).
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
}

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

/** The in-band error a parsed payload carries, if it is one of the known shapes. */
export function inBandError(payload: unknown): ModelServerError | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const record = payload as Record<string, unknown>;
  const inner = record.error;
  if (typeof inner === "string") {
    return new ModelServerError(inner);
  }
  let body: Record<string, unknown>;
  if (typeof inner === "object" && inner !== null) {
    body = inner as Record<string, unknown>;
  } else if (typeof record.message === "string") {
    body = record;
  } else {
    return undefined;
  }
  const message =
    typeof body.message === "string" ? body.message : JSON.stringify(body).slice(0, 200);
  const code = body.code;
  return new ModelServerError(
    message,
    typeof body.type === "string" ? body.type : undefined,
    typeof code === "number" || typeof code === "string" ? code : undefined,
  );
}

/** The error of a raw `error:` field value: JSON when it parses, else the text itself. */
export function inBandErrorFromText(raw: string): ModelServerError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new ModelServerError(raw);
  }
  return inBandError(parsed) ?? new ModelServerError(raw.slice(0, 200));
}

/** A `retry-after` header (delta-seconds or HTTP-date) in ms; `undefined` if absent or unusable. */
export function parseRetryAfter(
  headers: { get(name: string): string | null },
  now: number = Date.now(),
): number | undefined {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) {
    return undefined;
  }
  // An HTTP-date always names a weekday/month; this keeps "-3" from parsing as a year.
  const ms = /^\d+(\.\d+)?$/.test(raw)
    ? Number(raw) * 1000
    : /[a-z]/i.test(raw)
      ? Date.parse(raw) - now
      : Number.NaN;
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : undefined;
}

interface WireChunk {
  readonly error?: unknown;
  readonly choices?: ReadonlyArray<{
    readonly delta?: {
      readonly content?: string | null;
      readonly reasoning_content?: string | null;
      readonly reasoning?: string | null;
      readonly tool_calls?: ReadonlyArray<WireToolCallDelta>;
    };
    readonly finish_reason?: string | null;
  }>;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    /** `prompt_tokens_details.cached_tokens`: the served-from-cache part (OpenAI, vLLM, …). */
    readonly prompt_tokens_details?: { readonly cached_tokens?: number | null } | null;
  } | null;
}

export class OpenAIProvider implements ModelProvider {
  readonly id: string;
  private readonly config: OpenAIProviderConfig;
  private readonly doFetch: typeof fetch;
  /**
   * This endpoint refused the "do not reason" switches (F9,
   * docs/feat/voice-conversation.md §4): remembered for the process, so ONE 400
   * per provider teaches us and no later voice turn pays for it again.
   */
  private reasoningSwitchesRefused = false;
  /**
   * This endpoint 400ed a request carrying echoed reasoning and accepted the
   * same request without it (D9, docs/fix/reasoning-echo.md): the echo is off
   * for the process. Latched only when the retry SUCCEEDS and the 400 body
   * named the field; any other 400 falls back for that request alone.
   */
  private reasoningEchoRefused = false;
  /**
   * Which of `top_p`/`reasoning_effort` this endpoint 400ed a request for and
   * then accepted without (S5a): never send THAT field again. A 400 that named
   * neither costs one retry without both and latches nothing, so a cause we did
   * not identify never drops a configured value for the provider's lifetime.
   */
  private samplingRefused: SamplingDrop = NO_SAMPLING_DROP;

  /** The memoised server-window probe: every outcome, once per instance (D3). */
  private serverWindow: Promise<ServerWindowProbe> | undefined;
  /** Whether the memoised probe was a RETRYABLE miss (the model was not loaded). */
  private serverWindowRetry = false;
  /** A request was sent since the last probe: the server may know the model now. */
  private streamedSinceRetry = false;
  /** Re-probes done for a retryable miss, capped at `SERVER_WINDOW_REPROBES`. */
  private reprobes = 0;

  constructor(config: OpenAIProviderConfig) {
    this.config = config;
    this.id = config.id ?? `openai:${config.model}`;
    this.doFetch = config.fetch ?? fetch;
  }

  /** The configured `max_tokens`; `undefined` when none is configured (D2). */
  get maxOutputTokens(): number | undefined {
    return this.config.maxTokens;
  }

  /**
   * The server's context window (docs/feat/context-exhaustion-s2.md D3,
   * docs/fix/context-window-engines.md D1): llama.cpp `GET <root>/props` →
   * `default_generation_settings.n_ctx` (the per-slot window), else top-level
   * `n_ctx`; else `<baseURL>/models` → the entry for this model's
   * `max_model_len`, or Strata's `meta.n_ctx`; else Ollama `GET <root>/api/ps`
   * → the LOADED model's `context_length` (its TRAINED size, `/api/show`, is
   * not a window and is never read). Probed ONCE per instance, bounded by
   * `SERVER_WINDOW_PROBE_TIMEOUT_MS`; never rejects. A retryable miss (Ollama
   * with the model not loaded) is re-probed after a request was sent, at most
   * `SERVER_WINDOW_REPROBES` times, then memoised.
   */
  serverContextWindow(): Promise<number | undefined> {
    if (
      this.serverWindow !== undefined &&
      this.serverWindowRetry &&
      this.streamedSinceRetry &&
      this.reprobes < SERVER_WINDOW_REPROBES
    ) {
      this.streamedSinceRetry = false;
      this.reprobes++;
      this.serverWindow = this.boundedServerWindow();
    }
    this.serverWindow ??= this.boundedServerWindow();
    return this.serverWindow.then((probe) => probe.window);
  }

  /** The probe raced against its bound: a fetch that ignores the abort still ends. */
  private async boundedServerWindow(): Promise<ServerWindowProbe> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<ServerWindowProbe>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(PROBE_MISS);
      }, SERVER_WINDOW_PROBE_TIMEOUT_MS);
    });
    try {
      const probe = await Promise.race([
        this.probeServerWindow(controller.signal).catch(() => PROBE_MISS),
        bound,
      ]);
      this.serverWindowRetry = probe.retry;
      return probe;
    } finally {
      clearTimeout(timer);
    }
  }

  private async probeServerWindow(signal: AbortSignal): Promise<ServerWindowProbe> {
    const headers: Record<string, string> = {};
    if (this.config.apiKey) {
      headers.authorization = `Bearer ${this.config.apiKey}`;
    }
    const get = async (url: string): Promise<Record<string, unknown> | undefined> => {
      try {
        const res = await this.doFetch(url, { method: "GET", headers, signal });
        if (!res.ok) {
          return undefined;
        }
        const body = (await res.json().catch(() => undefined)) as unknown;
        return typeof body === "object" && body !== null && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : undefined;
      } catch {
        return undefined;
      }
    };
    const root = this.config.baseURL.replace(/\/v1\/?$/, "");
    const fromProps = propsFacts(await get(`${root}/props`)).window;
    if (fromProps !== undefined) {
      return { window: fromProps, retry: false };
    }
    const models = await get(`${this.config.baseURL}/models`);
    const data = models?.data;
    if (Array.isArray(data)) {
      for (const entry of data) {
        if (asRecord(entry)?.id === this.config.model) {
          // vLLM/llama.cpp `max_model_len` first, else Strata's `meta.n_ctx`
          // (its own bench reads it so); `meta.n_ctx_train` is the TRAINED
          // size, never the window (OD5). One parser, shared with the picker.
          const window = windowFromModelsRow(entry);
          if (window !== undefined) {
            return { window, retry: false };
          }
        }
      }
    }
    // Ollama: the runtime window lives in `/api/ps`, and only while the model
    // is loaded. A miss with a `models` array is RETRYABLE — a request loads it.
    const loaded = psRows(await get(`${root}/api/ps`));
    if (loaded === undefined) {
      return PROBE_MISS;
    }
    const names = new Set([this.config.model]);
    if (!this.config.model.includes(":")) {
      names.add(`${this.config.model}:latest`);
    }
    const row = psRow(loaded, names);
    if (row === undefined) {
      return { window: undefined, retry: true };
    }
    return { window: positiveInt(row.context_length), retry: false };
  }

  /**
   * The exact prompt size on a llama.cpp server, without generating: the chat
   * is rendered by the model's own template (`POST /apply-template`) and the
   * resulting prompt tokenized (`POST /tokenize`), both at the server ROOT
   * (`baseURL` minus its `/v1`). Any other OpenAI-compatible server lacks them
   * (404) → `undefined`, and the caller estimates.
   */
  async countTokens(request: ChatRequest): Promise<number | undefined> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.config.apiKey) {
      headers.authorization = `Bearer ${this.config.apiKey}`;
    }
    const root = this.config.baseURL.replace(/\/v1\/?$/, "");
    const post = async (path: string, body: unknown): Promise<Record<string, unknown> | null> => {
      const init: RequestInit = { method: "POST", headers, body: JSON.stringify(body) };
      if (request.signal) {
        init.signal = request.signal;
      }
      const res = await this.doFetch(`${root}${path}`, init);
      if (!res.ok) {
        return null;
      }
      return (await res.json().catch(() => null)) as Record<string, unknown> | null;
    };
    const payload = buildPayload(
      this.config.model,
      request,
      undefined,
      await this.imageOptions(request),
      false,
      this.reasoningEchoRefused ? undefined : this.id,
      undefined,
      DROP_ALL_SAMPLING,
    );
    const templated = await post("/apply-template", {
      messages: payload.messages,
      ...(payload.tools ? { tools: payload.tools } : {}),
    });
    const prompt = templated?.prompt;
    if (typeof prompt !== "string") {
      return undefined;
    }
    // The template already carries its special tokens (BOS…): add none.
    const tokenized = await post("/tokenize", { content: prompt, add_special: false });
    const tokens = tokenized?.tokens;
    return Array.isArray(tokens) ? tokens.length : undefined;
  }

  /**
   * What this request may inline. `images: false` (the default) reads NOTHING:
   * a model with no vision must not cost a byte read, and its placeholders say
   * why no image was sent.
   */
  private imageOptions(request: ChatRequest): Promise<ImageBuildOptions> {
    const limits = imageLimits("openai", this.config);
    return buildImageOptions(
      request,
      limits,
      toolImageBudget(this.config.maxToolImages),
      requestImageBudget("openai", limits),
      this.config.frameTools,
      this.config.frameNote,
    );
  }

  /**
   * POST one chat-completions request: the ONE site that turns a `ChatRequest`
   * into a body, so the reasoning switches (C3) cannot be added on one path and
   * forgotten on another.
   */
  private post(
    headers: Record<string, string>,
    request: ChatRequest,
    images: ImageBuildOptions,
    reasoningOff: boolean,
    echo: boolean,
    /** Omit the sampling fields this server refused once (S5a). */
    dropSampling: SamplingDrop,
  ): Promise<Response> {
    const init: RequestInit = {
      method: "POST",
      headers,
      body: JSON.stringify(
        buildPayload(
          this.config.model,
          request,
          this.config.maxTokens,
          images,
          reasoningOff,
          echo ? this.id : undefined,
          this.config,
          dropSampling,
        ),
      ),
    };
    if (request.signal) {
      init.signal = request.signal;
    }
    return this.doFetch(`${this.config.baseURL}/chat/completions`, init);
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    // Only a request loads a model on Ollama, so only after one may a retryable
    // probe miss be worth re-probing (docs/fix/context-window-engines.md OD2).
    this.streamedSinceRetry = true;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.config.apiKey) {
      headers.authorization = `Bearer ${this.config.apiKey}`;
    }
    const images = await this.imageOptions(request);
    // `reasoning: "off"` (a voice turn, C3): the switches first, unless this
    // endpoint already refused them.
    const wantOff = request.reasoning === "off" && !this.reasoningSwitchesRefused;
    // D9: echo the reasoning this provider produced, unless this endpoint
    // already refused it. `echoing` is true only when there is something to
    // drop, counted with the same cut the wire uses (echoFloor).
    const floor = echoFloor(request.messages, request.tools);
    const echoing =
      !this.reasoningEchoRefused &&
      request.messages.some((m, i) => i >= floor && ownOpenAIReasoning(m, this.id) !== undefined);
    let res = await this.post(headers, request, images, wantOff, echoing, this.samplingRefused);
    // S5a: `top_p`/`reasoning_effort` a server may not know — one retry without
    // them (and without the voice switches, F9's retry). Only a field the 400
    // body NAMES is latched when the retry succeeds; an unnamed 400 drops both
    // for the retry but is not remembered (the review's silent-drop fix).
    const sendsTopP = (request.topP ?? this.config.topP) !== undefined;
    const sendsEffort = (request.reasoningEffort ?? this.config.reasoningEffort) !== undefined;
    // The non-standard group (top_k/min_p/repetition_penalty): ONE flag, since
    // the same kind of server refuses them together.
    const sendsExtra = [
      request.topK ?? this.config.topK,
      request.minP ?? this.config.minP,
      request.repetitionPenalty ?? this.config.repetitionPenalty,
    ].some((value) => value !== undefined);
    const willSample =
      (!this.samplingRefused.topP && sendsTopP) ||
      (!this.samplingRefused.effort && sendsEffort) ||
      (!this.samplingRefused.extra && sendsExtra);
    let dropSampling = this.samplingRefused;
    if (res.status === 400 && (wantOff || willSample)) {
      const named = willSample ? namesSamplingFields(await safeText(res)) : NO_NAMED_SAMPLING;
      if (!willSample) {
        await discardBody(res);
      }
      const wasOff = wantOff;
      dropSampling = {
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
      res = await this.post(headers, request, images, false, echoing, dropSampling);
      if (wasOff) {
        this.reasoningSwitchesRefused = res.ok;
      }
      if (willSample && res.ok) {
        this.samplingRefused = {
          topP: this.samplingRefused.topP || (sendsTopP && named.topP),
          effort: this.samplingRefused.effort || (sendsEffort && named.effort),
          extra: this.samplingRefused.extra || (sendsExtra && named.extra),
        };
      }
    }
    if (echoing && res.status === 400) {
      // D9: one retry WITHOUT the echoed reasoning, never a failed turn.
      // Latched only if the retry succeeds AND the 400 named the field:
      // dropping the echo makes the body smaller, so a size 400 (context over
      // the limit) is fixed by the retry too and must not switch the echo off
      // for the rest of a long-lived daemon.
      const named = namesEchoField(await safeText(res));
      const off = wantOff && !this.reasoningSwitchesRefused;
      res = await this.post(headers, request, images, off, false, dropSampling);
      if (off && res.status === 400) {
        // Both single drops 400ed (switches kept, then echo kept): one last
        // try with neither. Only the switches differ from the request just
        // refused, so its success is F9's evidence and latches them.
        await discardBody(res);
        res = await this.post(headers, request, images, false, false, dropSampling);
        this.reasoningSwitchesRefused = res.ok;
      }
      this.reasoningEchoRefused = res.ok && named;
    }
    if (!res.ok || !res.body) {
      throw new ModelRequestError(
        res.status,
        await safeText(res),
        undefined,
        parseRetryAfter(res.headers),
      );
    }

    const tools = new ToolCallAssembler();
    let usage: Usage | undefined;
    /** The visible text, accumulated only to check it for leaked tool-call markup. */
    let answer = "";
    let sawToolCall = false;
    /**
     * The last `finish_reason` the server sent, normalised. Absent from the
     * body's end means the stream was CUT, not finished (docs/fix/
     * truncated-reply-silent.md): the caller must not present it as an answer.
     */
    let finishReason: ModelStopReason | undefined;
    /** The reasoning text and the field it arrived in (D2): echoed back in that field. */
    let thinking = "";
    let thinkingField: "reasoning_content" | "reasoning" | undefined;

    for await (const item of parseSSE(res.body, request.signal)) {
      if (item.field === "error") {
        throw inBandErrorFromText(item.value);
      }
      const data = item.value;
      if (data === "[DONE]" || data.length === 0) {
        if (data === "[DONE]") {
          break;
        }
        continue;
      }

      const chunk = parseChunk(data);
      if (!chunk) {
        continue;
      }
      const failure = inBandError(chunk);
      if (failure) {
        throw failure;
      }

      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens ?? 0,
          completionTokens: chunk.usage.completion_tokens ?? 0,
          // A server that does not report the cache split omits it; 0 here
          // would claim a full cache miss (docs/feat/token-usage-log.md).
          ...(tokenCount(chunk.usage.prompt_tokens_details?.cached_tokens) !== undefined
            ? { cachedPromptTokens: tokenCount(chunk.usage.prompt_tokens_details?.cached_tokens) }
            : {}),
        };
      }

      const choice = chunk.choices?.[0];
      if (!choice) {
        continue;
      }

      const delta = choice.delta;
      if (delta?.content) {
        if (!sawToolCall) {
          // Kept only to check for leaked tool-call markup at the end of the reply.
          answer += delta.content;
        }
        yield { type: "text", delta: delta.content };
      }
      const reasoning = delta?.reasoning_content ?? delta?.reasoning;
      if (reasoning) {
        thinkingField ??= delta?.reasoning_content ? "reasoning_content" : "reasoning";
        thinking += reasoning;
        yield { type: "reasoning", delta: reasoning };
      }
      if (delta?.tool_calls) {
        tools.add(delta.tool_calls);
      }
      if (choice.finish_reason) {
        finishReason = normalizeFinishReason(choice.finish_reason);
        for (const call of tools.drain()) {
          sawToolCall = true;
          yield { type: "tool_call", toolCall: call };
        }
      }
    }

    // Flush tool calls if the stream ended without a finish_reason.
    if (tools.size > 0) {
      for (const call of tools.drain()) {
        sawToolCall = true;
        yield { type: "tool_call", toolCall: call };
      }
    }

    // A reply that is a tool call in TEXT form is not an answer: the tool never
    // ran, so accepting it ends the turn as if the work were done. Two markup
    // families have evidence behind them — DeepSeek DSML, and Qwen/Hermes
    // `<tool_call>` (docs/fix/qwen-xml-toolcall-leak.md). The check runs only
    // when the server streamed no real call — a mixed reply (text quoting
    // markup AND a real call) is a genuine answer.
    if (!sawToolCall) {
      const bytes = new TextEncoder().encode(answer).length;
      if (hasDsmlToolCallMarkup(answer)) {
        throw new ToolCallLeakError("dsml", bytes, DSML_REASK_NOTE);
      }
      const leak = findTrailingToolCallMarkup(
        answer,
        request.tools?.map((tool) => tool.name),
      );
      if (leak) {
        throw new ToolCallLeakError("xml", bytes, xmlLeakNote(leak), describeToolCallLeak(leak));
      }
    }

    // No `finish_reason` at all: the body ended mid-reply (`parseSSE` returns
    // quietly on EOF, `sse.ts`), which is missing data, not an answer — report
    // it as "other" rather than letting it look like a finished one.
    const record: ReasoningRecord | undefined =
      thinkingField && thinking.length > 0
        ? { source: this.id, body: { format: "openai", field: thinkingField, text: thinking } }
        : undefined;
    yield doneEvent(usage, finishReason ?? "other", record);
  }
}

/**
 * The wire's `finish_reason` as the shared vocabulary. Anything unknown (a
 * gateway's own value) is `"stop"`: it named a reason, so the body was not
 * cut, and only `length`/`other` change what the loop does.
 */
function normalizeFinishReason(reason: string): ModelStopReason {
  switch (reason) {
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    default:
      return "stop";
  }
}

/** `done` with its optional fields only when they were measured. */
function doneEvent(
  usage: Usage | undefined,
  stopReason: ModelStopReason,
  reasoning?: ReasoningRecord,
): StreamEvent {
  return {
    type: "done",
    ...(usage ? { usage } : {}),
    stopReason,
    ...(reasoning ? { reasoning } : {}),
  };
}

/**
 * The reasoning of `message` that THIS provider may send back (D5): its own
 * record, in the OpenAI-compatible format. Anything else stays in history
 * unsent.
 */
function ownOpenAIReasoning(
  message: KernelMessage,
  source: string,
): { readonly field: "reasoning_content" | "reasoning"; readonly text: string } | undefined {
  const record = message.reasoning;
  if (message.role !== "assistant" || !record || record.source !== source) {
    return undefined;
  }
  return record.body.format === "openai" ? record.body : undefined;
}

/**
 * Where the echoed reasoning starts: the index of the last `user` message that
 * opens a turn (docs/fix/think-tag-leak.md). A FINISHED turn's reasoning must
 * not go back: the server's template renders that earlier reply as
 * `think … /think answer`, and the model then repeats it with a stray `</think>`
 * in `content` (6/12 turn-2 runs, 0/12 without the echo). Only the current
 * turn's rounds are echoed, which is the within-turn win fix/reasoning-echo
 * measured (D6's scope, narrowed by the owner's 2026-11-25 decision). A `user`
 * message after a `tool` result (a steer, a loop note, the workflow status
 * line) is mid-turn and does not move the floor (below).
 * No user message at all (a resumed or summary-first history) → 0, echo as before.
 *
 * A request offering NO tools keeps the pre-fix behaviour (floor 0, no cut): the
 * leak needs the template's tool-mode path (0/32 hits without tools), which is
 * also where the echo's win was measured — and it leaves the forced final
 * report, the one request the loop builds by hand with no tools, untouched.
 */
export function echoFloor(
  messages: readonly KernelMessage[],
  tools?: ChatRequest["tools"],
): number {
  if ((tools?.length ?? 0) === 0) {
    return 0;
  }
  // Walk back to the last `user` message that OPENS a turn: one whose nearest
  // earlier non-`user` message is not a `tool` result. A `user` message after a
  // tool result is mid-turn by construction (a turn opens after an assistant
  // answer): a steer, a loop note, or the wire-only workflow status line
  // (`withStatusLine`, on every request while a run is live). Residual: a new
  // prompt after a turn cancelled mid-tool looks the same, so that turn's
  // rounds are echoed for the next turn only (its answer resets the floor).
  for (let i = messages.length - 1; i >= 0; i--) {
    // `i` starts a run of `user` messages, and the run does not follow a tool result.
    const before = messages[i - 1]?.role;
    if (messages[i]?.role === "user" && before !== "user" && before !== "tool") {
      return i;
    }
  }
  return 0;
}

/** Which of `top_p`/`reasoning_effort`/the non-standard group a 400 body names (S5a). */
function namesSamplingFields(body: string): NamedSamplingFields {
  const topP = /\btop_p\b/.test(body);
  const effort = /\breasoning_effort\b/.test(body);
  const extra = /\b(top_k|min_p|repetition_penalty)\b/.test(body);
  return { topP, effort, extra, any: topP || effort || extra };
}

function buildPayload(
  model: string,
  req: ChatRequest,
  defaultMaxTokens?: number,
  options: ImageBuildOptions = NO_IMAGES,
  reasoningOff = false,
  /** This provider's id when the history's own reasoning is echoed (D3), else unset. */
  echoSource?: string,
  /** The model entry's configured sampling defaults (model-providers S5a). */
  defaults: Pick<
    OpenAIProviderConfig,
    | "temperature"
    | "topP"
    | "reasoningEffort"
    | "topK"
    | "minP"
    | "presencePenalty"
    | "frequencyPenalty"
    | "repetitionPenalty"
  > = {},
  /** Omit the sampling fields the server refused once (S5a). */
  dropSampling: SamplingDrop = NO_SAMPLING_DROP,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model,
    messages: wireMessages(req.messages, options, echoSource, echoFloor(req.messages, req.tools)),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools.map(toWireTool);
  }
  const temperature = req.temperature ?? defaults.temperature;
  if (temperature !== undefined) {
    payload.temperature = temperature;
  }
  // A voice turn asking for no reasoning (docs/feat/voice-conversation.md §4):
  // the two portable switches an OpenAI-compatible server understands. A server
  // that knows neither answers 400 and `stream` retries without them once (F9).
  // The configured/requested effort maps to the same field; `off` is the pair.
  if (reasoningOff) {
    payload.reasoning_effort = "none";
    payload.chat_template_kwargs = { enable_thinking: false };
  } else if (!dropSampling.effort) {
    const effort = req.reasoningEffort ?? defaults.reasoningEffort;
    if (effort === "off") {
      payload.reasoning_effort = "none";
      payload.chat_template_kwargs = { enable_thinking: false };
    } else if (effort !== undefined) {
      payload.reasoning_effort = effort;
    }
  }
  const topP = req.topP ?? defaults.topP;
  if (topP !== undefined && !dropSampling.topP) {
    payload.top_p = topP;
  }
  // The non-standard group (docs/feat/model-sampling-params.md): a server may
  // not know these, so a 400 naming one of them drops the group for a retry.
  const topK = req.topK ?? defaults.topK;
  if (topK !== undefined && !dropSampling.extra) {
    payload.top_k = topK;
  }
  const minP = req.minP ?? defaults.minP;
  if (minP !== undefined && !dropSampling.extra) {
    payload.min_p = minP;
  }
  const repetitionPenalty = req.repetitionPenalty ?? defaults.repetitionPenalty;
  if (repetitionPenalty !== undefined && !dropSampling.extra) {
    payload.repetition_penalty = repetitionPenalty;
  }
  // The two penalties are standard OpenAI fields: always sent when set.
  const presencePenalty = req.presencePenalty ?? defaults.presencePenalty;
  if (presencePenalty !== undefined) {
    payload.presence_penalty = presencePenalty;
  }
  const frequencyPenalty = req.frequencyPenalty ?? defaults.frequencyPenalty;
  if (frequencyPenalty !== undefined) {
    payload.frequency_penalty = frequencyPenalty;
  }
  const maxTokens = req.maxTokens ?? defaultMaxTokens;
  if (maxTokens !== undefined) {
    payload.max_tokens = maxTokens;
  }
  return payload;
}

/**
 * The history on the wire (docs/feat/pdf-images.md D7, owner Q1). A `role:"tool"`
 * message is text only here, so the images of a RUN of tool messages travel in
 * ONE wire-only `user` message right after the run's last tool message: a line
 * naming whose images they are, then the `image_url` parts in order. It is never
 * written to history and is rebuilt identically each request (cache-stable).
 * Without vision nothing is added (the tool message carries the one reason line).
 *
 * The echoed reasoning (`echoSource`) rides only the messages at or after
 * `floor` (docs/fix/think-tag-leak.md): a finished turn's stays in history,
 * unsent.
 */
function wireMessages(
  messages: readonly KernelMessage[],
  options: ImageBuildOptions,
  echoSource?: string,
  /** First index whose reasoning is echoed (`echoFloor`); 0 = no cut. */
  floor = 0,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let pending: { readonly labels: string[]; readonly images: ImagePart[] } = {
    labels: [],
    images: [],
  };
  const flush = (): void => {
    if (pending.images.length > 0) {
      out.push({
        role: "user",
        content: [
          {
            type: "text",
            text: `[images from the tool results above — ${pending.labels.join("; ")}]`,
          },
          ...pending.images.map((part) => ({
            type: "image_url",
            image_url: { url: `data:${part.mimeType};base64,${part.base64}` },
          })),
        ],
      });
    }
    pending = { labels: [], images: [] };
  };
  for (const [index, message] of messages.entries()) {
    if (message.role !== "tool") {
      flush();
      out.push(toWireMessage(message, options, index >= floor ? echoSource : undefined));
      continue;
    }
    const { images, lines } = toolResultImages(message, options);
    if (images.length > 0) {
      pending.labels.push(
        `call ${message.toolCallId ?? "?"}: ${images.map((image) => image.label).join(", ")}`,
      );
      pending.images.push(...images);
    }
    const wire: Record<string, unknown> = {
      role: "tool",
      content: toolResultText(message.content, lines),
    };
    if (message.toolCallId) {
      wire.tool_call_id = message.toolCallId;
    }
    out.push(wire);
  }
  flush();
  return out;
}

function toWireMessage(
  message: KernelMessage,
  options: ImageBuildOptions = NO_IMAGES,
  echoSource?: string,
): Record<string, unknown> {
  // A user message with refs: images first, then its text (docs/feat/attachments-core.md,
  // D10). `image_url` wants a data URL; an image-only prompt keeps its message.
  if (message.role === "user" && (message.attachments?.length ?? 0) > 0) {
    const parts = userParts(message, options);
    const wire: Record<string, unknown> = {
      role: "user",
      content: parts.map((part) =>
        part.kind === "image"
          ? { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.base64}` } }
          : { type: "text", text: part.text },
      ),
    };
    if (message.toolCalls && message.toolCalls.length > 0) {
      wire.tool_calls = message.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: wireArguments(tc.arguments) },
      }));
    }
    return wire;
  }
  const stray = strayRefsText(message, options);
  const wire: Record<string, unknown> = {
    role: message.role,
    content: `${message.content}${stray}`,
  };
  if (message.toolCalls && message.toolCalls.length > 0) {
    wire.tool_calls = message.toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: wireArguments(tc.arguments) },
    }));
  }
  if (message.toolCallId) {
    wire.tool_call_id = message.toolCallId;
  }
  const own = echoSource === undefined ? undefined : ownOpenAIReasoning(message, echoSource);
  if (own) {
    wire[own.field] = own.text;
  }
  return wire;
}

function toWireTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toDraft2020(tool.parameters),
    },
  };
}

function parseChunk(data: string): WireChunk | null {
  try {
    return JSON.parse(data) as WireChunk;
  } catch {
    return null;
  }
}

/** Free a rejected response's body: nobody reads it, and it must not leak. */
async function discardBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // already consumed, or no body: nothing to release
  }
}

/**
 * D9: does a 400 body name an echoed reasoning field? `reasoning_content`, or
 * `reasoning` as a whole word — NOT `reasoning_effort` (an F9 switch).
 */
function namesEchoField(body: string): boolean {
  return /\breasoning(_content)?\b/.test(body);
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}
