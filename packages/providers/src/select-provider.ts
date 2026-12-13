/**
 * Provider selection: the single rule that maps the resolved config's provider
 * kind onto a concrete `ModelProvider`. Every construction site (the CLI wiring
 * and the pod runtimes) calls this instead of naming a provider class, so the
 * `openai | anthropic` choice lives in exactly one place.
 */
import type { ModelProvider } from "@tentacle/core";
import { AnthropicProvider } from "./anthropic-provider.ts";
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  type TcpProbe,
  withConnectTimeout,
} from "./connect-timeout.ts";
import { withLocalGate } from "./local-gate.ts";
import { OpenAIProvider } from "./openai-provider.ts";
import { type RetryInfo, RetryingModelProvider } from "./retry.ts";

/** A provider kind understood by the harness. */
export type ProviderKind = "openai" | "anthropic";

export interface CreateModelProviderOptions {
  /** Provider kind. Defaults to `"openai"` when unset (existing behaviour). */
  readonly provider?: ProviderKind;
  /** Base URL including the API version (`.../v1` for both kinds). */
  readonly baseURL: string;
  /** Model id passed to the endpoint. */
  readonly model: string;
  readonly apiKey?: string;
  /** Max output tokens when the request sets none (`model.maxTokens`). */
  readonly maxTokens?: number;
  /** Sampling temperature when the request sets none (`model.temperature`). */
  readonly temperature?: number;
  /** Nucleus sampling when the request sets none (`model.topP`). */
  readonly topP?: number;
  /** Top-k sampling when the request sets none (`model.topK`, docs/feat/model-sampling-params.md). */
  readonly topK?: number;
  /** Min-p sampling when the request sets none (`model.minP`). */
  readonly minP?: number;
  /** Presence penalty when the request sets none (`model.presencePenalty`). */
  readonly presencePenalty?: number;
  /** Frequency penalty when the request sets none (`model.frequencyPenalty`). */
  readonly frequencyPenalty?: number;
  /** Repetition penalty when the request sets none (`model.repetitionPenalty`). */
  readonly repetitionPenalty?: number;
  /** Reasoning effort when the request sets none (`model.reasoningEffort`). */
  readonly reasoningEffort?: "off" | "low" | "medium" | "high";
  /** Injectable fetch, for tests. */
  readonly fetch?: typeof fetch;
  /** Told about each retried connection drop (the caller logs it). */
  readonly onRetry?: (info: RetryInfo) => void;
  /** TCP connect budget (`connect-timeout.ts`). Default `DEFAULT_CONNECT_TIMEOUT_MS`. */
  readonly connectTimeoutMs?: number;
  /**
   * Whether the model takes images (docs/feat/attachments-core.md, Q5:
   * `model.images`). Unset keeps each provider's own default (anthropic true,
   * openai false) — the config layer decides, this only passes it through.
   */
  readonly images?: boolean;
  /**
   * `model.maxImageBytes`: the most raw bytes one image may have on THIS model's
   * wire. Unset keeps the provider's documented default (anthropic 3.75 MiB,
   * openai-compatible 5 MiB) — checked before any read, so an oversized image
   * becomes a placeholder naming the limit instead of a 400 on every turn.
   */
  readonly maxImageBytes?: number;
  /**
   * Injectable probe, for tests. An injected `fetch` without one is not
   * wrapped: a test fetch has no TCP connection to time.
   */
  readonly connectProbe?: TcpProbe;
}

/**
 * The provider for `options.provider`, wrapped in `RetryingModelProvider` so a
 * connection that drops before any output is retried for every construction
 * site at once.
 */
export function createModelProvider(options: CreateModelProviderOptions): RetryingModelProvider {
  // One connect timeout for every provider (docs/fix/model-connect-timeout.md).
  const timed =
    options.fetch !== undefined && options.connectProbe === undefined
      ? options.fetch
      : withConnectTimeout(options.fetch ?? fetch, {
          timeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
          ...(options.connectProbe !== undefined ? { probe: options.connectProbe } : {}),
        });
  const config = {
    baseURL: options.baseURL,
    model: options.model,
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.topP !== undefined ? { topP: options.topP } : {}),
    ...(options.topK !== undefined ? { topK: options.topK } : {}),
    ...(options.minP !== undefined ? { minP: options.minP } : {}),
    ...(options.presencePenalty !== undefined ? { presencePenalty: options.presencePenalty } : {}),
    ...(options.frequencyPenalty !== undefined
      ? { frequencyPenalty: options.frequencyPenalty }
      : {}),
    ...(options.repetitionPenalty !== undefined
      ? { repetitionPenalty: options.repetitionPenalty }
      : {}),
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options.images !== undefined ? { images: options.images } : {}),
    ...(options.maxImageBytes !== undefined ? { maxImageBytes: options.maxImageBytes } : {}),
    fetch: timed,
  };
  // `openai` is the default (existing behaviour); the config schema is the
  // first gate against an unknown kind, so this only branches on `anthropic`.
  const inner: ModelProvider =
    options.provider === "anthropic" ? new AnthropicProvider(config) : new OpenAIProvider(config);
  // The line is INSIDE the retry wrapper: its backoff wait holds no slot (S3-B).
  return new RetryingModelProvider(
    withLocalGate(inner, options.baseURL),
    options.onRetry ? { onRetry: options.onRetry } : {},
  );
}
