/**
 * Heuristic token counter — the fallback used when no model-specific tokenizer
 * is available (ADR-006) — and a bounded exact count. Moved from
 * `@tentacle/core` (`token-counter.ts`, `context.ts`) into the kernel
 * (docs/feat/tentacle-devkit.md S3c-1); core re-exports both.
 *
 * Approximates ~4 characters per token (a widely-used rule of thumb) plus a
 * small structural overhead per message. It rounds UP so the budget never
 * *underestimates* real usage, which would risk overflowing the context window.
 *
 * `TokenCounter` is pluggable: exact tokenizers per model, with a heuristic
 * fallback. Deciding what fits the window, and why a round stopped, is
 * `context-budget.ts` (docs/feat/context-exhaustion-s1.md).
 */
import type { ChatRequest, KernelMessage, ModelProvider } from "./model.ts";

/**
 * What one image costs the context window, per ref, when counted heuristically:
 * about a 1568-px image, rounded UP so a budget never underestimates
 * (this module's contract). The real provider counts its own way
 * (`countTokens`); this is the fallback.
 */
export const IMAGE_TOKEN_ESTIMATE = 1600;

export interface HeuristicOptions {
  readonly charsPerToken?: number;
  readonly perMessageOverhead?: number;
  /**
   * Tokens charged per image ref (default `IMAGE_TOKEN_ESTIMATE`): the
   * provider's estimate or `model.imageTokens` (docs/feat/image-view.md D7).
   */
  readonly imageTokens?: number;
}

/** The heuristic's default ratio (chars per token); the TUI's tok/s estimate reuses it. */
export const DEFAULT_CHARS_PER_TOKEN = 4;

export class HeuristicTokenCounter implements TokenCounter {
  readonly id = "heuristic";
  private readonly charsPerToken: number;
  private readonly perMessageOverhead: number;

  constructor(options?: HeuristicOptions) {
    const charsPerToken = options?.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
    if (charsPerToken <= 0) {
      throw new RangeError("charsPerToken must be > 0");
    }
    this.charsPerToken = charsPerToken;
    this.perMessageOverhead = options?.perMessageOverhead ?? 4;
    this.imageTokens = options?.imageTokens ?? IMAGE_TOKEN_ESTIMATE;
  }

  /** What one image ref costs in this counter. */
  readonly imageTokens: number;

  countText(text: string): number {
    if (text.length === 0) {
      return 0;
    }
    return Math.ceil(text.length / this.charsPerToken);
  }

  countMessages(messages: readonly KernelMessage[]): number {
    let total = 0;
    for (const message of messages) {
      total += this.perMessageOverhead + this.countText(message.content);
      // An inline image is not text: it has no characters to divide. Charged per
      // ref, so a budget that ignores images never underestimates the prompt.
      total += (message.attachments?.length ?? 0) * this.imageTokens;
      if (message.toolCalls) {
        for (const call of message.toolCalls) {
          total += this.countText(call.name) + this.countText(call.arguments);
        }
      }
      // The model's own reasoning is echoed on every request (docs/fix/reasoning-echo.md
      // D7): counted, so prune and compaction fire on the real size. Anthropic's
      // signature is opaque transport, not prompt text: not counted.
      total += this.countReasoning(message.reasoning);
    }
    return total;
  }

  private countReasoning(record: KernelMessage["reasoning"]): number {
    if (!record) return 0;
    if (record.body.format === "openai") return this.countText(record.body.text);
    let total = 0;
    for (const block of record.body.blocks) {
      total += this.countText(block.type === "thinking" ? block.thinking : block.data);
    }
    return total;
  }
}

/** The bound on any exact token count made for a meter (docs/feat/tui-target-badge.md). */
export const COUNT_TOKENS_CAP_MS = 2000;

/**
 * `model.countTokens(request)` under a deadline: the provider's exact count, or
 * `undefined` when it cannot, fails, is slower than `timeoutMs` or `signal`
 * aborts — never throws (the caller estimates, silently). The provider's own
 * signal is aborted on the way out, so a still-pending fetch (or tunnelled
 * request) is dropped instead of left hanging.
 */
export async function countTokensBounded<R extends ChatRequest>(
  model: Pick<ModelProvider<R>, "countTokens">,
  request: R,
  signal?: AbortSignal,
  timeoutMs: number = COUNT_TOKENS_CAP_MS,
): Promise<number | undefined> {
  if (model.countTokens === undefined) {
    return undefined;
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const stop = (): void => deadline.abort();
  if (signal?.aborted) {
    stop();
  }
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const cut = new Promise<undefined>((resolve) => {
      deadline.signal.addEventListener("abort", () => resolve(undefined), { once: true });
      if (deadline.signal.aborted) {
        resolve(undefined);
      }
    });
    return await Promise.race([
      model.countTokens({ ...request, signal: deadline.signal } as R).catch(() => undefined),
      cut,
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    deadline.abort();
  }
}

export interface TokenCounter {
  readonly id: string;
  countText(text: string): number;
  countMessages(messages: readonly KernelMessage[]): number;
}
