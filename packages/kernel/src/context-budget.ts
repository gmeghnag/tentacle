/**
 * How much room a request has, and why a round stopped
 * (docs/feat/context-exhaustion-s1.md; the eval is
 * docs/eval/context-exhaustion.md).
 *
 * Pure: no I/O, no clock, no provider import — a provider's error is matched
 * STRUCTURALLY (`name`, `status`, `body`), never with `instanceof`. Moved from
 * `@tentacle/core` into the kernel (docs/feat/tentacle-devkit.md S3c-1);
 * `core/src/context-budget.ts` re-exports it.
 *
 * Two decisions:
 *  - `planContextBudget`: given the effective window and the size of the prompt
 *    about to be sent, how many output tokens may be asked for, and how full is
 *    the window — the answer a pre-flight ladder acts on.
 *  - `classifyStop`: a `length` stop means the OUTPUT limit or the CONTEXT
 *    window, and today both arrive identically. The plan of that request, plus
 *    the round's `usage`, tell them apart.
 */
import type { ModelStopReason, Usage } from "./model.ts";

/** The margin kept free: 2 % of the window (integer division: no float drift). */
export const CONTEXT_MARGIN_DIVISOR = 50;

/** Below this much room the round cannot produce anything useful. */
export const CONTEXT_FLOOR_TOKENS = 4096;

/**
 * `ok`: room to work · `warn`: act soon · `ultimatum`: say so now · `full`: a
 * pre-flight plan can no longer send a real request.
 */
export type ContextPressure = "ok" | "warn" | "ultimatum" | "full";

export interface ContextBudgetInput {
  /** The effective window: the config's, or the server's smaller one. */
  readonly window: number;
  /** The prompt about to be sent, as best it can be counted. */
  readonly promptTokens: number;
  /** The configured output cap, when the config has one. */
  readonly configuredMaxTokens?: number | undefined;
}

export interface ContextBudget {
  readonly window: number;
  readonly promptTokens: number;
  /** Window held free so the estimate can be wrong without a hard failure. */
  readonly margin: number;
  /** What is left for the reply; may be negative (the prompt overflows). */
  readonly room: number;
  readonly configuredMaxTokens?: number | undefined;
  /** What may be asked for; meaningless when the level is `full` (it is 0). */
  readonly maxTokens: number;
  /** True when the WINDOW, not the config, set `maxTokens`. */
  readonly clamped: boolean;
  readonly level: ContextPressure;
}

/**
 * The plan of one request. Bad input is a `RangeError`: a `NaN` window or prompt
 * would otherwise compute every comparison false and read as `ok`.
 */
export function planContextBudget(input: ContextBudgetInput): ContextBudget {
  const { window } = input;
  if (!Number.isInteger(window) || window <= 0) {
    throw new RangeError(`context window must be a positive integer, got ${window}`);
  }
  const promptTokens = input.promptTokens;
  if (!Number.isFinite(promptTokens) || promptTokens < 0) {
    throw new RangeError(`prompt tokens must be a finite count, got ${promptTokens}`);
  }
  const configured =
    typeof input.configuredMaxTokens === "number" &&
    Number.isFinite(input.configuredMaxTokens) &&
    input.configuredMaxTokens > 0
      ? input.configuredMaxTokens
      : undefined;
  const counted = Math.ceil(promptTokens);
  const margin = Math.ceil(window / CONTEXT_MARGIN_DIVISOR);
  const room = window - counted - margin;
  const maxTokens = Math.max(0, configured === undefined ? room : Math.min(configured, room));
  const clamped = configured === undefined || room < configured;
  return {
    window,
    promptTokens: counted,
    margin,
    room,
    ...(configured !== undefined ? { configuredMaxTokens: configured } : {}),
    maxTokens,
    clamped,
    level: pressureOf(room),
  };
}

/** Room, tested in order: a small window is never `ok` (Q4 constants are fixed). */
function pressureOf(room: number): ContextPressure {
  if (room < CONTEXT_FLOOR_TOKENS) {
    return "full";
  }
  if (room <= CONTEXT_FLOOR_TOKENS * 1.5) {
    return "ultimatum";
  }
  if (room <= CONTEXT_FLOOR_TOKENS * 3) {
    return "warn";
  }
  return "ok";
}

/**
 * The window a request really fills: the smaller of what we configured and what
 * the server reports. A LARGER server window never overrides the config (Q3),
 * and an unusable one is ignored.
 */
export function effectiveWindow(config: number, server?: number): number {
  if (server === undefined || !Number.isInteger(server) || server <= 0) {
    return config;
  }
  return Math.min(config, server);
}

/**
 * Why a round ended, in terms the loop can act on: `context_full` compacts,
 * `output_limit` is a real answer cut by the cap, `stream_cut` is incomplete
 * data (no stop reason at all), `empty` produced nothing.
 */
export type StopClass =
  | "completed"
  | "output_limit"
  | "context_full"
  | "stream_cut"
  | "empty"
  | "server_refused_context";

export interface StopInput {
  readonly stopReason?: ModelStopReason | undefined;
  readonly usage?: Usage | undefined;
  /** The plan of THIS request; without it a `length` stop cannot be attributed. */
  readonly budget?: ContextBudget | undefined;
  /** What the stream threw, if it threw. */
  readonly error?: unknown;
  /** A non-blank answer text, or a tool call: the round produced something. */
  readonly produced: boolean;
}

/**
 * Classify one round. `undefined` means "not a stop this module classifies": an
 * error the caller must propagate as it does today.
 *
 * First match wins. A `length` stop is the output limit only when the cap was
 * really reached — rule 3a (the configured cap) before 3b (measured prompt +
 * completion fills the window) before 3c (the WINDOW clamped the cap, and that
 * cap was hit — the fallback when no usage arrived at all).
 */
export function classifyStop(input: StopInput): StopClass | undefined {
  if (input.error !== undefined) {
    return isContextRefusal(input.error) ? "server_refused_context" : undefined;
  }
  const reason = input.stopReason;
  if (reason === "other") {
    return "stream_cut";
  }
  if (reason === "length") {
    return classifyLength(input);
  }
  return input.produced ? "completed" : "empty";
}

function classifyLength(input: StopInput): StopClass {
  const budget = input.budget;
  if (budget === undefined) {
    return "output_limit";
  }
  // A count of 0 is what a provider reports for a missing one (openai-provider
  // and anthropic-provider both default absences to 0): it means unknown, not
  // "nothing was sent".
  const prompt = positive(input.usage?.promptTokens);
  const completion = positive(input.usage?.completionTokens);
  const configured = budget.configuredMaxTokens;
  if (configured !== undefined && completion !== undefined && completion >= configured) {
    return "output_limit";
  }
  if (prompt !== undefined && prompt + (completion ?? 0) >= budget.window - budget.margin) {
    return "context_full";
  }
  if (budget.clamped && (completion === undefined || completion >= budget.maxTokens)) {
    return "context_full";
  }
  return "output_limit";
}

function positive(value: number | undefined): number | undefined {
  return value !== undefined && value > 0 ? value : undefined;
}

/** The phrases the servers use for "the prompt does not fit the window" (D5). */
const CONTEXT_PHRASES = [
  "exceeds the available context size",
  "context_length_exceeded",
  "prompt is too long",
  // OpenAI's classic wording, TensorRT-LLM (`engine-src/trt-utils.py:152-154`),
  // vLLM's `Input length (N) exceeds model's maximum context length (M)`
  // (`entrypoints/serve/utils/api_utils.py` `get_max_tokens`, main) and SGLang
  // on main (`managers/utils.py` `get_input_length_error`).
  "maximum context length",
  // SGLang's RELEASED refusal — `get_input_length_error` before the wording
  // refactor, i.e. v0.4.6 through v0.5.9 (`tokenizer_manager.py`):
  // «The input (N tokens) is longer than the model's context length (M tokens).»
  // It carries no "maximum", so the phrase above misses it (Review round 1).
  "is longer than the model's context length",
  // Strata `/v1/chat/completions`: `{type, message}`, no code (same doc).
  "exceeds the context window",
] as const;

/**
 * True when this error is the server refusing the prompt for its size. The
 * shapes match the provider classes structurally
 * (`packages/providers/src/openai-provider.ts:78-111`) — a plain `Error` that
 * merely quotes the phrase is not a refusal.
 */
export function isContextRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const shape = error as {
    readonly name?: unknown;
    readonly status?: unknown;
    readonly body?: unknown;
    readonly serverMessage?: unknown;
    readonly serverType?: unknown;
    readonly serverCode?: unknown;
  };
  if (shape.name === "ModelServerError") {
    return (
      matchesPhrase(shape.serverMessage) ||
      matchesPhrase(shape.serverType) ||
      matchesPhrase(shape.serverCode)
    );
  }
  if (shape.name !== "ModelRequestError" || shape.status !== 400) {
    return false;
  }
  if (typeof shape.body !== "string") {
    return false;
  }
  // A 400 body that parses as JSON is read only at its diagnostic fields: a
  // body echoing the user's own input must never trigger a compaction.
  const parsed = parseJsonObject(shape.body);
  if (parsed === undefined) {
    return matchesPhrase(shape.body);
  }
  if (matchesPhrase(parsed.message) || matchesPhrase(parsed.code) || matchesPhrase(parsed.type)) {
    return true;
  }
  const inner: Record<string, unknown> = parseJsonObject(parsed.error) ?? { error: parsed.error };
  return (
    matchesPhrase(inner.error) ||
    matchesPhrase(inner.message) ||
    matchesPhrase(inner.code) ||
    matchesPhrase(inner.type)
  );
}

/** A JSON object as a bag of unknown fields, or `undefined` when it is not one. */
function parseJsonObject(value: unknown): Record<string, unknown> | undefined {
  let candidate = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  }
  return typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)
    ? (candidate as Record<string, unknown>)
    : undefined;
}

function matchesPhrase(value: unknown): boolean {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") {
    return false;
  }
  const lower = text.toLowerCase();
  return CONTEXT_PHRASES.some((phrase) => lower.includes(phrase));
}

/** True for the stops that mean "the prompt no longer fits": compact, don't retry. */
export function isContextFull(stop: StopClass | undefined): boolean {
  return stop === "context_full" || stop === "server_refused_context";
}
