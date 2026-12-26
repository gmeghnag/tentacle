/**
 * A minimal SEQUENTIAL tool-round executor for the devkit's `runAgent`
 * (docs/feat/tentacle-devkit.md S2a). Temporary: S2b moves tentacle's round
 * executor (scheduling, lanes, authorize → execute → transform) into the
 * kernel and deletes this file. Never published (S3 is gated on S2b).
 *
 * Each call in order: `tool_start`, parse + validate + run (`runTool`: every
 * failure an error RESULT), the `tool` message pushed, `tool_result`. A call
 * reached after an abort is answered as cancelled without running, so every
 * assistant tool call stays answered in the history.
 */
import type { KernelMessage, ToolCall } from "./model.ts";
import { type KernelTool, runTool } from "./tool.ts";

export type MinToolEvent =
  | { readonly type: "tool_start"; readonly call: ToolCall }
  | {
      readonly type: "tool_result";
      readonly callId: string;
      readonly content: string;
      readonly isError: boolean;
    };

export const CANCELLED_CALL_NOTE = "Cancelled before this tool ran.";

/** A `runTools` hook over `tools`, appending results to `messages`. */
export function minimalExecutor<M extends KernelMessage>(
  tools: readonly KernelTool[],
  messages: M[],
  signal?: AbortSignal,
): (calls: readonly ToolCall[]) => AsyncGenerator<MinToolEvent, undefined> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return async function* (calls) {
    for (const call of calls) {
      if (signal?.aborted) {
        messages.push(toolMessage<M>(call.id, CANCELLED_CALL_NOTE, true));
        yield { type: "tool_result", callId: call.id, content: CANCELLED_CALL_NOTE, isError: true };
        continue;
      }
      yield { type: "tool_start", call };
      const tool = byName.get(call.name);
      const result = tool
        ? await runTool(tool, call.arguments, {
            signal: signal ?? new AbortController().signal,
            toolCallId: call.id,
          })
        : { content: `unknown tool: ${call.name}`, isError: true as const };
      const isError = result.isError === true;
      messages.push(toolMessage<M>(call.id, result.content, isError));
      yield { type: "tool_result", callId: call.id, content: result.content, isError };
    }
    return undefined;
  };
}

function toolMessage<M extends KernelMessage>(id: string, content: string, isError: boolean): M {
  return {
    role: "tool",
    toolCallId: id,
    content,
    ...(isError ? { isError: true as const } : {}),
  } as M;
}
