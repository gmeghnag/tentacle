/**
 * Public `Message` ↔ `KernelMessage` (docs/feat/tentacle-devkit.md «Design —
 * S3a» 3, R8): the mapping row by row, and the property it stands on — the
 * REQUESTS ARE THE SAME: a run continued from `result.messages`, even through
 * `JSON.parse(JSON.stringify(…))`, sends exactly the bytes that continuing the
 * internal history sends, on both providers, with a reasoning round and an
 * image.
 */
import { describe, expect, test } from "bun:test";
import { InlineImages } from "../src/devkit/images.ts";
import { toKernelMessage, toPublicMessage } from "../src/devkit/messages.ts";
import { providerOf } from "../src/devkit/registry.ts";
import {
  DevkitUsageError,
  type Message,
  type Model,
  createAnthropic,
  createOpenAICompatible,
  defineTool,
  runAgent,
} from "../src/index.ts";
import {
  type ExecutorEvent,
  type KernelMessage,
  type KernelToolResult,
  kernelToolRound,
  runLoop,
} from "../src/internal.ts";

const sse = (events: readonly unknown[]): string =>
  events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");

const IMAGE = new TextEncoder().encode("PNG-bytes");

describe("the mapping, row by row", () => {
  test("system / user string / assistant / tool pass through; empty toolCalls are dropped", async () => {
    const images = new InlineImages();
    expect(await toKernelMessage({ role: "system", content: "s" }, images)).toEqual({
      role: "system",
      content: "s",
    });
    expect(await toKernelMessage({ role: "user", content: "u" }, images)).toEqual({
      role: "user",
      content: "u",
    });
    expect(
      await toKernelMessage({ role: "assistant", content: "a", toolCalls: [] }, images),
    ).toEqual({ role: "assistant", content: "a" });
    expect(
      await toKernelMessage(
        { role: "tool", toolCallId: "c1", content: "r", isError: false },
        images,
      ),
    ).toEqual({ role: "tool", toolCallId: "c1", content: "r" });
    expect(
      await toKernelMessage(
        { role: "tool", toolCallId: "c1", content: "r", isError: true },
        images,
      ),
    ).toEqual({ role: "tool", toolCallId: "c1", content: "r", isError: true });
  });

  test("parts: text joined with \\n, images as sha-256 refs; out: text first, then base64 images", async () => {
    const images = new InlineImages();
    const kernel = await toKernelMessage(
      {
        role: "user",
        content: [
          { type: "text", text: "one" },
          { type: "image", data: IMAGE, mimeType: "image/png" },
          { type: "text", text: "two" },
        ],
      },
      images,
    );
    expect(kernel.content).toBe("one\ntwo");
    expect(kernel.attachments?.map((a) => [a.mimeType, a.size, a.id.length])).toEqual([
      ["image/png", IMAGE.byteLength, 64],
    ]);
    const out = toPublicMessage(kernel, images);
    expect(out).toEqual({
      role: "user",
      content: [
        { type: "text", text: "one\ntwo" },
        { type: "image", data: btoa("PNG-bytes"), mimeType: "image/png" },
      ],
    });
    // base64 in → the same ref as the bytes
    const again = await toKernelMessage(out, images);
    expect(again).toEqual(kernel);
  });

  test("misuse is refused, never dropped: a parts system, an unknown role/part, malformed reasoning", async () => {
    const images = new InlineImages();
    const bad: unknown[] = [
      { role: "system", content: [{ type: "text", text: "x" }] },
      { role: "developer", content: "x" },
      { role: "user", content: [{ type: "video", url: "x" }] },
      { role: "assistant", content: "x", reasoning: { source: "openai:m" } },
      { role: "assistant", content: "x", reasoning: Symbol("r") },
      { role: "tool", content: "x" },
    ];
    for (const message of bad) {
      await expect(toKernelMessage(message as Message, images)).rejects.toBeInstanceOf(
        DevkitUsageError,
      );
    }
  });
});

// ---- the round-trip property, both providers ----

interface Api {
  readonly name: string;
  readonly rounds: readonly string[];
  readonly make: (f: typeof fetch) => Model;
}

const APIS: readonly Api[] = [
  {
    name: "openai-compatible",
    rounds: [
      `${sse([
        { choices: [{ delta: { reasoning_content: "Look the order up first." } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "get_order", arguments: '{"id":"42"}' },
                  },
                ],
              },
            },
          ],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ])}data: [DONE]\n\n`,
      `${sse([{ choices: [{ delta: { content: "Shipped." }, finish_reason: "stop" }] }])}data: [DONE]\n\n`,
    ],
    make: (f) =>
      createOpenAICompatible({ baseURL: "http://m/v1", model: "m", fetch: f, retry: false }),
  },
  {
    name: "anthropic",
    rounds: [
      sse([
        { type: "message_start", message: { usage: { input_tokens: 10 } } },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "Look the order up first." },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "sig-1" },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "call_1", name: "get_order" },
        },
        {
          type: "content_block_delta",
          index: 1,
          delta: { type: "input_json_delta", partial_json: '{"id":"42"}' },
        },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]),
      sse([
        { type: "message_start", message: { usage: { input_tokens: 20 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Shipped." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
        { type: "message_stop" },
      ]),
    ],
    make: (f) =>
      createAnthropic({ baseURL: "http://m/v1", model: "m", apiKey: "k", fetch: f, retry: false }),
  },
];

function server(rounds: readonly string[]): { fetch: typeof fetch; bodies: string[] } {
  const bodies: string[] = [];
  const f = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    const body = rounds[bodies.length - 1] ?? rounds[rounds.length - 1] ?? "";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: f, bodies };
}

const SPEC = {
  name: "get_order",
  description: "Look up an order by id",
  parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
} as const;
const tool = defineTool({ ...SPEC, run: async () => "order 42: shipped" });
const SYSTEM = "You are the shop's support assistant.";
const FIRST: Message = {
  role: "user",
  content: [
    { type: "text", text: "Where is this order?" },
    { type: "image", data: IMAGE, mimeType: "image/png" },
  ],
};
const NEXT: Message = { role: "user", content: "And when does it arrive?" };

/** The internal path: the kernel loop on kernel messages, no façade mapping at all. */
async function internalRun(
  model: Model,
  messages: KernelMessage[],
  images: InlineImages,
): Promise<void> {
  const kernelTool = {
    ...SPEC,
    execute: async () => "order 42: shipped",
  };
  for await (const _ of runLoop<KernelMessage, ExecutorEvent<KernelToolResult>>({
    model: providerOf(model),
    messages,
    tools: [SPEC],
    attachments: images,
    hooks: { runTools: kernelToolRound([kernelTool], messages) },
  })) {
    // drain
  }
}

for (const api of APIS) {
  describe(`round-trip — ${api.name}`, () => {
    test("result.messages through JSON → the next run sends the internal continuation's bytes", async () => {
      // Run 1 through the façade.
      const r1 = await runAgent({
        model: api.make(server(api.rounds).fetch),
        system: SYSTEM,
        messages: [FIRST],
        tools: [tool],
      }).result;
      expect(r1.stop).toBe("end_turn");
      expect(r1.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
      const reasoned = r1.messages[1];
      expect(reasoned?.role === "assistant" && reasoned.reasoning !== undefined).toBe(true);
      // Continue mid-turn (after the tool result), where the reasoning is echoed.
      const prefix = r1.messages.slice(0, 3);
      const viaJson = JSON.parse(JSON.stringify([...prefix, NEXT])) as Message[];
      const facade = server(api.rounds);
      await runAgent({
        model: api.make(facade.fetch),
        system: SYSTEM,
        messages: viaJson,
        tools: [tool],
      }).result;

      // The same history on the internal path.
      const images = new InlineImages();
      const internal: KernelMessage[] = [
        { role: "system", content: SYSTEM },
        await toKernelMessage(FIRST, images),
      ];
      await internalRun(api.make(server(api.rounds).fetch), internal, images);
      const continued = [...internal.slice(0, 4), await toKernelMessage(NEXT, images)];
      const reference = server(api.rounds);
      await internalRun(api.make(reference.fetch), continued, images);

      expect(facade.bodies[0]).toBeDefined();
      expect(facade.bodies[0]).toBe(reference.bodies[0] ?? "");
      // Non-vacuous: the echoed reasoning and the image are in those bytes.
      expect(reference.bodies[0]).toContain("Look the order up first.");
      expect(reference.bodies[0]).toContain(btoa("PNG-bytes"));
    });
  });
}
