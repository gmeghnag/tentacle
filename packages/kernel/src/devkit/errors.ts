import type { Usage } from "./types.ts";

/** Misuse of the devkit API (docs/feat/tentacle-devkit.md S3a), thrown before any request. */
export class DevkitUsageError extends Error {
  override name = "DevkitUsageError";
}

/**
 * The conversation does not fit the model's context window, and the run could
 * not make room (docs/feat/tentacle-devkit.md S3c): no `compact`, a second
 * fill in one run, or a summary that failed (`cause`). The history is left as
 * it was before the failed step.
 */
export class ContextWindowFullError extends Error {
  override name = "ContextWindowFullError";
  /** Where it was found: before sending, a server refusal, or a reply cut at a full window. */
  readonly stage: "preflight" | "refused" | "length";
  /** The prompt size in tokens, when known. */
  readonly used: number | undefined;
  /** The window it was measured against, when known. */
  readonly window: number | undefined;
  /** The run's tokens so far (a compaction's summary included); set when the run ends. */
  usage: Usage | undefined;

  constructor(
    stage: "preflight" | "refused" | "length",
    detail: { readonly used?: number; readonly window?: number; readonly cause?: unknown } = {},
  ) {
    const size =
      detail.used !== undefined && detail.window !== undefined
        ? ` (${detail.used} tokens, window ${detail.window})`
        : "";
    const why = detail.cause instanceof Error ? `: ${detail.cause.message}` : "";
    super(`the conversation does not fit the context window${size} [${stage}]${why}`, {
      ...(detail.cause !== undefined ? { cause: detail.cause } : {}),
    });
    this.stage = stage;
    this.used = detail.used;
    this.window = detail.window;
    this.usage = undefined;
  }
}
