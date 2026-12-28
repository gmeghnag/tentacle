/**
 * Sampling options on the façade (owner 2026-12-27): checked, then carried to
 * the provider. The fields are the kernel's existing `ChatRequest` ones
 * (`model.ts`); the providers already let a request's value win over their
 * configured default, so a run's values are put on each of its requests
 * (`withSampling`) and the factory's go into the provider's config.
 */
import type { ChatRequest, ModelProvider } from "../model.ts";
import { DevkitUsageError } from "./errors.ts";

export type ModelKind = "openai-compatible" | "anthropic";

export const SAMPLING_KEYS = [
  "temperature",
  "topP",
  "topK",
  "minP",
  "presencePenalty",
  "frequencyPenalty",
  "repetitionPenalty",
] as const;
export type SamplingKey = (typeof SAMPLING_KEYS)[number];

/** What the Anthropic Messages API accepts. */
export const ANTHROPIC_SAMPLING_KEYS: readonly SamplingKey[] = ["temperature", "topP", "topK"];

export type Sampling = { -readonly [K in SamplingKey]?: number };

/**
 * The sampling fields set in `options`, checked: each a finite number, and
 * only those `kind` accepts. Refused loudly (`DevkitUsageError`), never dropped.
 */
export function samplingOf(options: object, kind: ModelKind, where: string): Sampling {
  const allowed: readonly SamplingKey[] =
    kind === "anthropic" ? ANTHROPIC_SAMPLING_KEYS : SAMPLING_KEYS;
  const out: Sampling = {};
  for (const key of SAMPLING_KEYS) {
    const value = (options as Record<string, unknown>)[key];
    if (value === undefined) {
      continue;
    }
    if (!allowed.includes(key)) {
      throw new DevkitUsageError(
        `${where}: ${key} is not accepted by the Anthropic Messages API (only ${ANTHROPIC_SAMPLING_KEYS.join(", ")})`,
      );
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new DevkitUsageError(`${where}: ${key} must be a finite number`);
    }
    out[key] = value;
  }
  return out;
}

/** `provider`, with `sampling` on each request that does not set the field itself. */
export function withSampling(provider: ModelProvider, sampling: Sampling): ModelProvider {
  if (Object.keys(sampling).length === 0) {
    return provider;
  }
  const merge = (request: ChatRequest): ChatRequest => {
    const merged: Record<string, unknown> = { ...request };
    for (const [key, value] of Object.entries(sampling)) {
      if (merged[key] === undefined) {
        merged[key] = value;
      }
    }
    return merged as unknown as ChatRequest;
  };
  return {
    id: provider.id,
    maxOutputTokens: provider.maxOutputTokens,
    stream: (request) => provider.stream(merge(request)),
    ...(provider.countTokens
      ? {
          countTokens: (request: ChatRequest) =>
            provider.countTokens?.(merge(request)) ?? Promise.resolve(undefined),
        }
      : {}),
    ...(provider.serverContextWindow
      ? {
          serverContextWindow: () => provider.serverContextWindow?.() ?? Promise.resolve(undefined),
        }
      : {}),
  };
}
