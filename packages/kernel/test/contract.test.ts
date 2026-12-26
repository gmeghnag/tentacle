/**
 * S1 (docs/feat/tentacle-devkit.md): the provider contract has ONE definition,
 * in the kernel. Tentacle's names are re-exports of the same symbols (never a
 * second copy), its types stay assignable to the kernel's (the pod tunnel's
 * `ModelProvider` seam), and the two image constants the kernel mirrors equal
 * the protocol's.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import * as core from "@tentacle/core";
import * as protocol from "@tentacle/protocol";
import * as providers from "@tentacle/providers";
import * as coreDsml from "../../core/src/dsml.ts";
import * as coreLeak from "../../core/src/tool-call-leak.ts";
import * as oldImages from "../../providers/src/images.ts";
import * as oldOpenAI from "../../providers/src/openai-provider.ts";
import * as oldSse from "../../providers/src/sse.ts";
import * as kernel from "../src/index.ts";

// ---- type-level: a mismatch fails `bun run typecheck` ----
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const imageRefIsAttachmentRef: Same<kernel.ImageRef, core.AttachmentRef> = true;
// …with the same keys (an extra OPTIONAL field would still be assignable both ways).
const imageRefKeys: Same<keyof kernel.ImageRef, keyof core.AttachmentRef> = true;
const chatMessageIsKernelMessage: core.ChatMessage extends kernel.KernelMessage ? true : false =
  true;
const chatRequestIsKernelRequest: core.ChatRequest extends kernel.ChatRequest ? true : false = true;
const usageSame: Same<core.Usage, kernel.Usage> = true;
const streamEventSame: Same<core.StreamEvent, kernel.StreamEvent> = true;
const toolCallSame: Same<core.ToolCall, kernel.ToolCall> = true;
const sourceSame: Same<core.AttachmentSource, kernel.AttachmentSource> = true;
// A kernel provider is a tentacle provider (wiring, the pod's `ProxyModelProvider`), and back.
const kernelToCore: core.ModelProvider = new kernel.OpenAIProvider({ baseURL: "x", model: "m" });
const coreToKernel: kernel.ModelProvider = kernelToCore;

describe("one definition", () => {
  test("type identities hold (compile-time; values only keep them referenced)", () => {
    expect([
      imageRefIsAttachmentRef,
      imageRefKeys,
      chatMessageIsKernelMessage,
      chatRequestIsKernelRequest,
      usageSame,
      streamEventSame,
      toolCallSame,
      sourceSame,
    ]).toEqual([true, true, true, true, true, true, true, true]);
    expect(coreToKernel.id).toBe("openai:m");
  });

  test("core's moved helpers are the kernel's own functions", () => {
    expect(core.tokenCount).toBe(kernel.tokenCount);
    expect(core.wireArguments).toBe(kernel.wireArguments);
    expect(core.invalidArgumentsMarker).toBe(kernel.invalidArgumentsMarker);
    expect(core.attachmentLabel).toBe(kernel.attachmentLabel);
    expect(core.formatBytes).toBe(kernel.formatBytes);
    expect(core.imageOverCapReason).toBe(kernel.imageOverCapReason);
    expect(core.hasDsmlToolCallMarkup).toBe(kernel.hasDsmlToolCallMarkup);
    expect(core.ToolCallLeakError).toBe(kernel.ToolCallLeakError);
    expect(coreDsml.DSML_REASK_NOTE).toBe(kernel.DSML_REASK_NOTE);
    expect(coreLeak.findTrailingToolCallMarkup).toBe(kernel.findTrailingToolCallMarkup);
  });

  test("providers' names are the kernel's, except the frame-bound wrappers", () => {
    expect(providers.parseSSE).toBe(kernel.parseSSE);
    expect(oldSse.parseSSE).toBe(kernel.parseSSE);
    expect(providers.ModelRequestError).toBe(kernel.ModelRequestError);
    expect(providers.RetryingModelProvider).toBe(kernel.RetryingModelProvider);
    expect(kernel.RetryingModelProvider).toBeFunction();
    expect(providers.userParts).toBe(kernel.userParts);
    // Bound: same behaviour, tentacle's default frame tools (frame-tools.test.ts).
    expect(providers.selectToolImages).toBe(oldImages.selectToolImages);
    expect(providers.selectToolImages).not.toBe(kernel.selectToolImages);
    expect(providers.OpenAIProvider).toBe(oldOpenAI.OpenAIProvider);
    const p = new providers.OpenAIProvider({ baseURL: "x", model: "m" });
    expect(p).toBeInstanceOf(kernel.OpenAIProvider);
    expect(new providers.AnthropicProvider({ baseURL: "x", model: "m" })).toBeInstanceOf(
      kernel.AnthropicProvider,
    );
  });

  test("the mirrored image constants equal the protocol's", () => {
    expect(kernel.MAX_IMAGE_BYTES).toBe(protocol.MAX_IMAGE_BYTES);
    expect([...kernel.IMAGE_MIME_TYPES]).toEqual([...protocol.IMAGE_MIME_TYPES]);
    for (const t of ["image/png", "image/heic", "text/plain", ""]) {
      expect(kernel.isKnownImageType(t)).toBe(protocol.isKnownImageType(t));
    }
  });

  test("grep guard: the moved functions are defined only in the kernel", () => {
    const moved = [
      "tokenCount",
      "wireArguments",
      "classifyArguments",
      "invalidArgumentsMarker",
      "attachmentLabel",
      "formatBytes",
      "imageOverCapReason",
      "hasDsmlToolCallMarkup",
      "findTrailingToolCallMarkup",
      "parseSSE",
      "selectInlineIds",
      "toDraft2020",
    ];
    const defs = new RegExp(`\\b(?:function|const|class)\\s+(${moved.join("|")})\\b`, "g");
    const hits: string[] = [];
    for (const pkg of ["core", "providers", "protocol", "agent", "tools"]) {
      const dir = resolve(import.meta.dir, `../../${pkg}/src`);
      for (const file of readdirSync(dir, { recursive: true }) as string[]) {
        if (!file.endsWith(".ts")) {
          continue;
        }
        for (const m of readFileSync(resolve(dir, file), "utf8").matchAll(defs)) {
          hits.push(`${pkg}/src/${file}: ${m[1]}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
