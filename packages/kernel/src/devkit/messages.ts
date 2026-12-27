/**
 * Public `Message` ↔ `KernelMessage` (docs/feat/tentacle-devkit.md S3a, table
 * «Message ↔ KernelMessage»; R8). Pure but for the per-run image store.
 *
 * "Lossless" means THE REQUESTS ARE THE SAME: `runAgent(result.messages +
 * next)` sends exactly the bytes continuing the internal history would send.
 * Interleaving of text and image parts is not kept (the wire sends a
 * message's text and its images in the provider's own order). Out, every
 * value is JSON-safe: images as base64 strings, `reasoning` as the provider's
 * plain record (opaque by TYPE only).
 */
import type { ImageRef, KernelMessage, ReasoningRecord } from "../model.ts";
import { DevkitUsageError } from "./errors.ts";
import { type InlineImages, imageBytes } from "./images.ts";
import type { ContentPart, Message, Reasoning, ToolCall } from "./types.ts";

/** A public message → the kernel's (images into `images`). */
export async function toKernelMessage(
  message: Message,
  images: InlineImages,
): Promise<KernelMessage> {
  const role = (message as { role?: unknown } | null)?.role;
  switch (role) {
    case "system":
      if (typeof message.content !== "string") {
        throw new DevkitUsageError("a system message's content must be a string");
      }
      return { role: "system", content: message.content };
    case "user": {
      const m = message as Extract<Message, { role: "user" }>;
      return { role: "user", ...(await contentIn(m.content, images)) };
    }
    case "assistant": {
      const m = message as Extract<Message, { role: "assistant" }>;
      if (typeof m.content !== "string") {
        throw new DevkitUsageError("an assistant message's content must be a string");
      }
      const toolCalls = m.toolCalls ?? [];
      return {
        role: "assistant",
        content: m.content,
        ...(toolCalls.length > 0 ? { toolCalls: toolCalls.map(toolCallIn) } : {}),
        ...(m.reasoning !== undefined ? { reasoning: reasoningIn(m.reasoning) } : {}),
      };
    }
    case "tool": {
      const m = message as Extract<Message, { role: "tool" }>;
      if (typeof m.toolCallId !== "string") {
        throw new DevkitUsageError("a tool message needs its toolCallId");
      }
      return {
        role: "tool",
        toolCallId: m.toolCallId,
        ...(await contentIn(m.content, images)),
        ...(m.isError === true ? { isError: true as const } : {}),
      };
    }
    default:
      throw new DevkitUsageError(`unknown message role: ${String(role)}`);
  }
}

/** A kernel message → the public one (images as base64 from `images`). */
export function toPublicMessage(message: KernelMessage, images: InlineImages): Message {
  switch (message.role) {
    case "system":
      return { role: "system", content: message.content };
    case "user":
      return { role: "user", content: contentOut(message, images) };
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        ...(message.toolCalls !== undefined && message.toolCalls.length > 0
          ? { toolCalls: message.toolCalls.map(toolCallIn) }
          : {}),
        ...(message.reasoning !== undefined
          ? { reasoning: message.reasoning as unknown as Reasoning }
          : {}),
      };
    case "tool":
      return {
        role: "tool",
        toolCallId: message.toolCallId ?? "",
        content: contentOut(message, images),
        ...(message.isError === true ? { isError: true } : {}),
      };
  }
}

async function contentIn(
  content: string | readonly ContentPart[],
  images: InlineImages,
): Promise<{ content: string; attachments?: readonly ImageRef[] }> {
  if (typeof content === "string") {
    return { content };
  }
  if (!Array.isArray(content)) {
    throw new DevkitUsageError("a message's content must be a string or an array of parts");
  }
  const texts: string[] = [];
  const refs: ImageRef[] = [];
  for (const part of content as readonly ContentPart[]) {
    if (part?.type === "text" && typeof part.text === "string") {
      texts.push(part.text);
    } else if (part?.type === "image" && typeof part.mimeType === "string") {
      refs.push(await images.add(imageBytes(part.data), part.mimeType));
    } else {
      throw new DevkitUsageError(`unknown content part: ${JSON.stringify(part)?.slice(0, 80)}`);
    }
  }
  return { content: texts.join("\n"), ...(refs.length > 0 ? { attachments: refs } : {}) };
}

function contentOut(message: KernelMessage, images: InlineImages): string | ContentPart[] {
  const refs = message.attachments ?? [];
  if (refs.length === 0) {
    return message.content;
  }
  return [
    ...(message.content !== "" ? [{ type: "text" as const, text: message.content }] : []),
    ...refs.map((ref) => ({
      type: "image" as const,
      data: images.base64(ref),
      mimeType: ref.mimeType,
    })),
  ];
}

function toolCallIn(call: ToolCall): ToolCall {
  if (
    typeof call?.id !== "string" ||
    typeof call.name !== "string" ||
    typeof call.arguments !== "string"
  ) {
    throw new DevkitUsageError("a tool call needs a string id, name and arguments");
  }
  return { id: call.id, name: call.name, arguments: call.arguments };
}

const isString = (value: unknown): value is string => typeof value === "string";

/** The opaque value back to its record; a malformed one is refused, never dropped. */
function reasoningIn(value: Reasoning): ReasoningRecord {
  const record = value as unknown as {
    source?: unknown;
    body?: { format?: unknown; field?: unknown; text?: unknown; blocks?: unknown };
  };
  const body = record?.body;
  const ok =
    isString(record?.source) &&
    typeof body === "object" &&
    body !== null &&
    ((body.format === "openai" &&
      (body.field === "reasoning_content" || body.field === "reasoning") &&
      isString(body.text)) ||
      (body.format === "anthropic" &&
        Array.isArray(body.blocks) &&
        body.blocks.every(
          (b: { type?: unknown; thinking?: unknown; signature?: unknown; data?: unknown }) =>
            (b?.type === "thinking" && isString(b.thinking) && isString(b.signature)) ||
            (b?.type === "redacted_thinking" && isString(b.data)),
        )));
  if (!ok) {
    throw new DevkitUsageError(
      "an assistant message's reasoning is malformed: pass back the value runAgent returned, unchanged",
    );
  }
  return value as unknown as ReasoningRecord;
}
