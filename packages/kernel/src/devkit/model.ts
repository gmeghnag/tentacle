/**
 * The devkit's model factories (docs/feat/tentacle-devkit.md S3a). A `Model` is
 * OPAQUE: its `ModelProvider` lives in a module-level `WeakMap`, so the public
 * types never name `ChatRequest` / `StreamEvent` (which change with the loop).
 * A `Model` that no factory made is a `DevkitUsageError` at `runAgent` (`registry.ts`).
 */
import type { ModelProvider } from "../model.ts";
import { AnthropicProvider } from "../providers/anthropic.ts";
import { OpenAIProvider } from "../providers/openai.ts";
import { RetryingModelProvider } from "../providers/retry.ts";
import { DevkitUsageError } from "./errors.ts";
import { registerModel } from "./registry.ts";
import { type ModelKind, samplingOf } from "./sampling.ts";
import type { AnthropicSamplingOptions, Model, RetryOptions, SamplingOptions } from "./types.ts";

/** Sampling options (`SamplingOptions`) are the model's defaults; a `runAgent` call's win. */
export interface OpenAICompatibleOptions extends SamplingOptions {
  /** Base URL including the API version, e.g. `http://localhost:8080/v1`. */
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly fetch?: typeof fetch;
  /** `max_tokens` (unset: the server's default). */
  readonly maxTokens?: number;
  readonly reasoningEffort?: "off" | "low" | "medium" | "high";
  /** Default on (3 attempts); `false` turns it off. */
  readonly retry?: RetryOptions | false;
  /**
   * The context window, in tokens (a positive integer). With a server that
   * reports a smaller one, the smaller wins; a LOWER value than the real
   * window makes `compact: "auto"` compact earlier. Unset: the server's
   * (llama.cpp, vLLM, Ollama report one), if any.
   */
  readonly contextWindow?: number;
}

/** Sampling: only what the Messages API accepts (`temperature`, `topP`, `topK`). */
export interface AnthropicOptions extends AnthropicSamplingOptions {
  readonly model: string;
  readonly apiKey: string;
  /** Default `https://api.anthropic.com/v1`. */
  readonly baseURL?: string;
  readonly fetch?: typeof fetch;
  readonly maxTokens?: number;
  /** Default on (3 attempts); `false` turns it off. */
  readonly retry?: RetryOptions | false;
  /**
   * The context window, in tokens (a positive integer). The smaller of this
   * and the Models API's `max_input_tokens` wins; a LOWER value makes
   * `compact: "auto"` compact earlier. Unset: the Models API's, else a table
   * of known Claude windows.
   */
  readonly contextWindow?: number;
}

/** An OpenAI-compatible `/chat/completions` endpoint (a cloud API, llama.cpp, vLLM, Ollama…). */
export function createOpenAICompatible(options: OpenAICompatibleOptions): Model {
  return register(
    new OpenAIProvider({
      baseURL: options.baseURL,
      model: options.model,
      // Images are opted in: a caller that sends one means it.
      images: true,
      ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      ...samplingOf(options, "openai-compatible", "createOpenAICompatible"),
      ...(options.reasoningEffort !== undefined
        ? { reasoningEffort: options.reasoningEffort }
        : {}),
    }),
    options.retry,
    "openai-compatible",
    windowOf(options, "createOpenAICompatible"),
  );
}

/** The Anthropic Messages API. */
export function createAnthropic(options: AnthropicOptions): Model {
  return register(
    new AnthropicProvider({
      baseURL: options.baseURL ?? "https://api.anthropic.com/v1",
      model: options.model,
      apiKey: options.apiKey,
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      ...samplingOf(options, "anthropic", "createAnthropic"),
      // The Models API window probe: the devkit's only (tentacle's provider never probes).
      probeWindow: true,
    }),
    options.retry,
    "anthropic",
    windowOf(options, "createAnthropic"),
  );
}

/** A declared `contextWindow`, checked: a positive integer, else a `DevkitUsageError`. */
function windowOf(options: { readonly contextWindow?: number }, where: string): number | undefined {
  const window: unknown = options.contextWindow;
  if (window === undefined) {
    return undefined;
  }
  if (typeof window !== "number" || !Number.isInteger(window) || window <= 0) {
    throw new DevkitUsageError(`${where}: contextWindow must be a positive integer`);
  }
  return window;
}

function register(
  provider: ModelProvider,
  retry: RetryOptions | false | undefined,
  kind: ModelKind,
  window: number | undefined,
): Model {
  const wrapped = retry === false ? provider : new RetryingModelProvider(provider, retry ?? {});
  return registerModel(wrapped, provider.id, kind, window);
}
