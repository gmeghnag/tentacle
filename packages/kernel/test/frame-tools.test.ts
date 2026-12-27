/**
 * `frameTools` reaches the frame budget on every path (S0 review nit; plan
 * review round 2 nit 2): `resolveImages` and `buildImageOptions` pass it to the
 * selection, each provider passes its config's, the kernel's default is none,
 * and tentacle's `@tentacle/providers` binds its desktop frame tools — on the
 * barrel AND on the old-path shims.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { DESKTOP_FRAME_TOOL_NAMES } from "@tentacle/core";
import * as providers from "@tentacle/providers";
import * as oldAnthropic from "../../providers/src/anthropic-provider.ts";
import * as oldImages from "../../providers/src/images.ts";
import * as oldOpenAI from "../../providers/src/openai-provider.ts";
import * as kernel from "../src/internal.ts";

const FRAMES = 6;
const KEEP = kernel.MAX_FRAMES;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** FRAMES `tool` calls, each answered by a tool result carrying one image. */
async function frames(
  tool = "desktop_shot",
): Promise<{ request: kernel.ChatRequest; ids: string[] }> {
  const messages: kernel.KernelMessage[] = [];
  const bytes = new Map<string, Uint8Array>();
  const ids: string[] = [];
  for (let i = 0; i < FRAMES; i++) {
    const data = new TextEncoder().encode(`frame-${i}`);
    const id = await sha256Hex(data);
    bytes.set(id, data);
    ids.push(id);
    messages.push(
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: `c${i}`, name: tool, arguments: "{}" }],
      },
      {
        role: "tool",
        content: "shot",
        toolCallId: `c${i}`,
        attachments: [{ id, mimeType: "image/png", size: data.length }],
      },
    );
  }
  messages.push({ role: "user", content: "what changed?" });
  const attachments: kernel.AttachmentSource = { read: async (ref) => bytes.get(ref.id) ?? null };
  return { request: { messages, attachments }, ids };
}

const LIMITS = { vision: true, maxBytes: kernel.MAX_IMAGE_BYTES };

describe("kernel: frameTools is passed through", () => {
  test("resolveImages: [] (default) reads every frame, a frame tool caps them", async () => {
    const { request } = await frames();
    const all = await kernel.resolveImages(request, undefined, undefined, 20);
    const capped = await kernel.resolveImages(request, undefined, undefined, 20, undefined, [
      "desktop_shot",
    ]);
    expect(all.size).toBe(FRAMES);
    expect(capped.size).toBe(KEEP);
  });

  test("buildImageOptions: [] (default) omits nothing, a frame tool omits the old frames", async () => {
    const { request, ids } = await frames();
    const all = await kernel.buildImageOptions(request, LIMITS, 20);
    const capped = await kernel.buildImageOptions(request, LIMITS, 20, undefined, ["desktop_shot"]);
    expect(all.images.size).toBe(FRAMES);
    expect(all.framesOmitted?.size ?? 0).toBe(0);
    expect(capped.images.size).toBe(KEEP);
    expect([...capped.images.keys()].sort()).toEqual(ids.slice(-KEEP).sort());
    expect(capped.framesOmitted?.size).toBe(FRAMES - KEEP);
  });
});

describe("tentacle binds its desktop frame tools", () => {
  test("barrel and old-path shim: resolveImages / buildImageOptions / selectToolImages", async () => {
    expect(DESKTOP_FRAME_TOOL_NAMES).toContain("desktop_shot");
    const { request } = await frames();
    for (const mod of [providers, oldImages]) {
      expect((await mod.resolveImages(request, undefined, undefined, 20)).size).toBe(KEEP);
      expect((await mod.buildImageOptions(request, LIMITS, 20)).images.size).toBe(KEEP);
      expect(mod.selectToolImages(request.messages, 20).framesOmitted.size).toBe(FRAMES - KEEP);
      expect(mod.selectToolImageIds(request.messages, 20).size).toBe(KEEP);
      expect(
        mod.selectRequestImages(request.messages, 5, 20, kernel.MAX_IMAGE_BYTES).desktopOmitted
          .size,
      ).toBe(FRAMES - KEEP);
    }
  });
});

/** The images one request body carries, counted by their base64 payloads. */
function imagesIn(body: string): number {
  return (body.match(/ZnJhbWUt/g) ?? []).length; // base64 of "frame-"
}

function capture(sse: string): { fetch: typeof fetch; bodies: string[] } {
  const bodies: string[] = [];
  const f = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: f, bodies };
}

const OPENAI_SSE =
  'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const ANTHROPIC_SSE = [
  { type: "message_start", message: { usage: { input_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]
  .map((e) => `data: ${JSON.stringify(e)}\n\n`)
  .join("");

type Make = (cfg: {
  fetch: typeof fetch;
  frameTools?: readonly string[];
  frameNote?: (label: string) => string;
}) => kernel.ModelProvider;
const openai =
  (cls: typeof kernel.OpenAIProvider): Make =>
  (cfg) =>
    new cls({ baseURL: "http://m/v1", model: "m", images: true, ...cfg });
const anthropic =
  (cls: typeof kernel.AnthropicProvider): Make =>
  (cfg) =>
    new cls({ baseURL: "http://m/v1", model: "m", ...cfg });

async function sent(make: Make, sse: string, frameTools?: readonly string[]): Promise<number> {
  const { request } = await frames();
  const cap = capture(sse);
  const provider = make(
    frameTools === undefined ? { fetch: cap.fetch } : { fetch: cap.fetch, frameTools },
  );
  for await (const _ of provider.stream(request)) {
    // drain
  }
  return imagesIn(cap.bodies[0] ?? "");
}

describe("each provider passes its config's frameTools", () => {
  const cases: [string, string, Make, Make, Make][] = [
    [
      "openai",
      OPENAI_SSE,
      openai(kernel.OpenAIProvider),
      openai(providers.OpenAIProvider),
      openai(oldOpenAI.OpenAIProvider),
    ],
    [
      "anthropic",
      ANTHROPIC_SSE,
      anthropic(kernel.AnthropicProvider),
      anthropic(providers.AnthropicProvider),
      anthropic(oldAnthropic.AnthropicProvider),
    ],
  ];
  for (const [name, sse, kernelMake, barrelMake, shimMake] of cases) {
    test(`${name}: kernel default sends every frame; configured frame tools cap them`, async () => {
      expect(await sent(kernelMake, sse)).toBe(FRAMES);
      expect(await sent(kernelMake, sse, ["desktop_shot"])).toBe(KEEP);
    });
    test(`${name}: tentacle's provider (barrel and shim) caps desktop frames by default`, async () => {
      expect(await sent(barrelMake, sse)).toBe(KEEP);
      expect(await sent(shimMake, sse)).toBe(KEEP);
      expect(await sent(barrelMake, sse, [])).toBe(FRAMES);
    });
  }
});

/** The first request body for `frames(tool)` through `make(cfg)`. */
async function bodyOf(
  make: Make,
  sse: string,
  cfg: { frameTools?: readonly string[]; frameNote?: (label: string) => string },
  tool?: string,
): Promise<string> {
  const { request } = await frames(tool);
  const cap = capture(sse);
  for await (const _ of make({ fetch: cap.fetch, ...cfg }).stream(request)) {
    // drain
  }
  return cap.bodies[0] ?? "";
}

/** Tentacle's note, byte for byte as before S1 (the desktop scope's own words). */
const DESKTOP_NOTE =
  "[image omitted: only the newest 2 desktop frames are sent — take a new desktop_shot if you need one — ";

describe("the omitted-frame note (S1 review finding 2: no desktop semantics in the kernel)", () => {
  const cases: [string, string, Make, Make, Make][] = [
    [
      "openai",
      OPENAI_SSE,
      openai(kernel.OpenAIProvider),
      openai(providers.OpenAIProvider),
      openai(oldOpenAI.OpenAIProvider),
    ],
    [
      "anthropic",
      ANTHROPIC_SSE,
      anthropic(kernel.AnthropicProvider),
      anthropic(providers.AnthropicProvider),
      anthropic(oldAnthropic.AnthropicProvider),
    ],
  ];
  for (const [name, sse, kernelMake, barrelMake, shimMake] of cases) {
    test(`${name}: a kernel frame tool's omitted frames get a generic note naming no desktop tool`, async () => {
      const body = await bodyOf(kernelMake, sse, { frameTools: ["screenshot"] }, "screenshot");
      expect(body).toContain(
        `[image omitted: only the newest ${KEEP} frames of this tool are sent`,
      );
      expect(body).not.toContain("desktop");
    });
    test(`${name}: the kernel provider's frameNote replaces the note`, async () => {
      const body = await bodyOf(
        kernelMake,
        sse,
        { frameTools: ["screenshot"], frameNote: (l) => `[old frame ${l}]` },
        "screenshot",
      );
      expect(body).toContain("[old frame image/png sha256:");
      expect(body).not.toContain("frames of this tool are sent");
    });
    test(`${name}: tentacle's provider (barrel and shim) keeps the desktop note verbatim`, async () => {
      for (const make of [barrelMake, shimMake]) {
        const body = await bodyOf(make, sse, {});
        expect(body.split(DESKTOP_NOTE).length - 1).toBe(FRAMES - KEEP);
      }
    });
  }

  test("toolResultImages: the kernel default is generic, tentacle's barrel and shim keep the desktop note", async () => {
    const { request } = await frames();
    const selection = kernel.selectRequestImages(
      request.messages,
      5,
      20,
      kernel.MAX_IMAGE_BYTES,
      undefined,
      ["desktop_shot"],
    );
    const oldest = request.messages[1];
    expect(oldest).toBeDefined();
    if (oldest === undefined) return;
    const base = { ...kernel.NO_IMAGES, toolInlined: selection.tool, toolKeep: 20 };
    const options = { ...base, framesOmitted: selection.framesOmitted };
    expect(kernel.toolResultImages(oldest, options).lines[0]).toStartWith(
      `[image omitted: only the newest ${KEEP} frames of this tool are sent`,
    );
    for (const mod of [providers, oldImages]) {
      expect(mod.toolResultImages(oldest, options).lines[0]).toStartWith(DESKTOP_NOTE);
      // tentacle's pre-kernel field name still works on its side
      const legacy = { ...base, desktopOmitted: selection.framesOmitted };
      expect(mod.toolResultImages(oldest, legacy).lines[0]).toStartWith(DESKTOP_NOTE);
    }
  });

  test("grep guard: no desktop tool name and no desktop wording in the kernel's strings", () => {
    const src = resolve(import.meta.dir, "../src");
    const hits: string[] = [];
    for (const rel of readdirSync(src, { recursive: true }) as string[]) {
      if (!rel.endsWith(".ts")) continue;
      const code = readFileSync(resolve(src, rel), "utf8");
      for (const m of code.matchAll(/desktop_(?:shot|do)|["'`][^"'`\n]*desktop[^"'`\n]*["'`]/gi)) {
        hits.push(`${rel}: ${m[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
