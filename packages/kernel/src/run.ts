/**
 * `runAgent` — the kernel's round loop as one call (docs/feat/tentacle-devkit.md).
 *
 * A minimal INTERNAL `runAgent` over the kernel's round loop (`loop.ts`, the
 * same loop tentacle runs), the round executor (`executor.ts`, the same
 * executor tentacle runs — S2b; no `authorize` is passed, so the built-in
 * allow-all) and `inline-images.ts` (image bytes → refs + an in-memory
 * source). S3 wraps it in the public façade.
 */
import { type ExecutorEvent, kernelToolRound } from "./executor.ts";
import { InlineImages } from "./inline-images.ts";
import { type LoopStopReason, runLoop } from "./loop.ts";
import type { ImageRef, KernelMessage, ModelProvider, ToolCall } from "./model.ts";
import { type KernelTool, type KernelToolResult, toolDefinition } from "./tool.ts";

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

/**
 * Run one agent turn: model rounds until the model stops calling tools, the
 * round cap, or the caller's abort. Iterate it for the events; `result`
 * settles when the iteration ends (rejects with the turn's error, as the
 * iteration does). Errors are thrown, never turned into a stop reason.
 */
export function runAgent(options: RunAgentOptions): AgentRun {
  const settled = Promise.withResolvers<RunAgentResult>();
  settled.promise.catch(() => undefined);
  const events = async function* (): AsyncGenerator<RunAgentEvent, void> {
    try {
      const images = new InlineImages();
      const messages: KernelMessage[] = [];
      if (options.system !== undefined) {
        messages.push({ role: "system", content: options.system });
      }
      for (const message of options.messages) {
        messages.push(await toKernelMessage(message, images));
      }
      let stop: RunStopReason = "end_turn";
      const tools = options.tools ?? [];
      for await (const event of runLoop<KernelMessage, ExecutorEvent<KernelToolResult>>({
        model: options.model,
        messages,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
        tools: tools.map(toolDefinition),
        attachments: images,
        hooks: { runTools: kernelToolRound(tools, messages, options.signal) },
      })) {
        switch (event.type) {
          case "text":
          case "reasoning":
            yield { type: event.type, delta: event.delta };
            break;
          case "tool_start":
            yield {
              type: "tool_start",
              call: { id: event.id, name: event.name, arguments: event.arguments },
            };
            break;
          case "tool_result":
            yield {
              type: "tool_result",
              callId: event.id,
              content: event.result.content,
              isError: event.result.isError === true,
            };
            break;
          case "turn_end":
            stop = stopOf(event.reason);
            yield { type: "turn_end", stop };
            break;
          // usage, commits, phases, notices: not part of the devkit's event stream (yet).
        }
      }
      settled.resolve({ messages, stop });
    } catch (error) {
      settled.reject(error);
      throw error;
    }
  };
  const run = events();
  return { result: settled.promise, [Symbol.asyncIterator]: () => run };
}

function stopOf(reason: LoopStopReason): RunStopReason {
  switch (reason) {
    case "end_turn":
    case "cancelled":
      return reason;
    case "max_iterations":
      return "max_rounds";
    case "max_token_budget":
      // Unreachable: runAgent sets no token budget.
      return "max_rounds";
  }
}

async function toKernelMessage(message: RunMessage, images: InlineImages): Promise<KernelMessage> {
  if (message.role === "assistant") {
    return message.toolCalls !== undefined && message.toolCalls.length > 0
      ? { role: "assistant", content: message.content, toolCalls: message.toolCalls }
      : { role: "assistant", content: message.content };
  }
  if (message.role === "tool") {
    return {
      role: "tool",
      toolCallId: message.toolCallId,
      content: message.content,
      ...(message.isError === true ? { isError: true as const } : {}),
    };
  }
  if (typeof message.content === "string") {
    return { role: message.role, content: message.content };
  }
  const texts: string[] = [];
  const refs: ImageRef[] = [];
  for (const part of message.content) {
    if (part.type === "text") {
      texts.push(part.text);
    } else {
      refs.push(await images.add(part.data, part.mimeType));
    }
  }
  return {
    role: message.role,
    content: texts.join("\n"),
    ...(refs.length > 0 ? { attachments: refs } : {}),
  };
}
