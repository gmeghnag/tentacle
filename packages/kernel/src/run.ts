/**
 * `runAgent` — the kernel's round loop as one call (docs/feat/tentacle-devkit.md).
 *
 * S1 ships the CONTRACT only: the types the journey test drives
 * (`test/journey.test.ts`) and a stub that rejects. The loop itself moves here
 * from `@tentacle/agent` in S2a (with `inline-images.ts`, which turns image
 * bytes into refs + an in-memory source); S3 wraps it in the public façade.
 */
import type { KernelMessage, ModelProvider, ToolCall } from "./model.ts";
import type { KernelTool } from "./tool.ts";

export type RunContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: Uint8Array; readonly mimeType: string };

export type RunMessage =
  | { readonly role: "system" | "user"; readonly content: string | readonly RunContentPart[] }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly content: string;
      readonly isError?: boolean;
    };

export type RunStopReason = "end_turn" | "max_rounds" | "cancelled" | "length" | "error";

export type RunAgentEvent =
  | { readonly type: "text" | "reasoning"; readonly delta: string }
  | { readonly type: "tool_start"; readonly call: ToolCall }
  | {
      readonly type: "tool_result";
      readonly callId: string;
      readonly content: string;
      readonly isError: boolean;
    }
  | { readonly type: "turn_end"; readonly stop: RunStopReason };

export interface RunAgentOptions {
  readonly model: ModelProvider;
  readonly messages: readonly RunMessage[];
  readonly tools?: readonly KernelTool[];
  readonly system?: string;
  /** Stop after this many model rounds; −1 (the default) = unlimited. */
  readonly maxRounds?: number;
  readonly signal?: AbortSignal;
}

export interface RunAgentResult {
  readonly messages: readonly KernelMessage[];
  readonly stop: RunStopReason;
}

export interface AgentRun extends AsyncIterable<RunAgentEvent> {
  readonly result: Promise<RunAgentResult>;
}

/** Not implemented until S2a: iterating it and its `result` both reject. */
export function runAgent(_options: RunAgentOptions): AgentRun {
  const error = (): Error => new Error("runAgent: not implemented (S2a)");
  const result = Promise.reject(error());
  result.catch(() => undefined);
  return {
    result,
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(error()),
    }),
  };
}
