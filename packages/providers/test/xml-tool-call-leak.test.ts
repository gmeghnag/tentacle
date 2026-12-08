/**
 * docs/fix/qwen-xml-toolcall-leak.md: a Qwen/Hermes `<tool_call>` arrived as
 * plain `content` (the engine refused a repeated parameter) and tentacle took
 * it as the final answer. The provider must refuse it instead — and only when
 * the reply ENDS with the call and streamed no real one.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { StreamEvent } from "@tentacle/core";
import { ToolCallLeakError } from "@tentacle/core";
import { OpenAIProvider } from "../src/index.ts";

/** The incident's shape (log line 572): prose, then the call with `path` twice. */
const LEAK = [
  "Ora il test principale.<tool_call>",
  "<function=fs_write>",
  "<parameter=path>",
  "app/test/library.test.ts",
  "</parameter>",
  "<parameter=content>",
  "test('x', () => {});",
  "</parameter>",
  "<parameter=path>",
  "app/test/library.test.ts",
  "</parameter>",
  "</function>",
  "</tool_call>",
].join("\n");

/** One SSE frame carrying a delta. */
function frame(delta: Record<string, unknown>, finish?: string): string {
  const choice = finish === undefined ? { delta } : { delta, finish_reason: finish };
  return `data: ${JSON.stringify({ choices: [choice] })}\n\n`;
}

let server: ReturnType<typeof Bun.serve>;
let baseURL: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string };
      let frames: string;
      if (body.model === "mixed") {
        // The SAME leaked text, but the server also streamed a real tool call.
        frames =
          frame({ content: LEAK }) +
          frame(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "c1",
                  type: "function",
                  function: { name: "fs_write", arguments: "{}" },
                },
              ],
            },
            "tool_calls",
          );
      } else {
        const answer =
          body.model === "leak"
            ? LEAK
            : [
                "A Hermes call looks like this:",
                "```",
                "<tool_call>",
                '<function=fs_write>{"path": "a"}</function>',
                "</tool_call>",
                "```",
                "That is all.",
              ].join("\n");
        frames = frame({ content: answer }) + frame({}, "stop");
      }
      return new Response(`${frames}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  baseURL = `http://localhost:${server.port}/v1`;
});

afterAll(() => {
  server.stop(true);
});

/** Drain a reply, returning the error it threw (or `undefined`). */
async function attempt(model: string): Promise<unknown> {
  const provider = new OpenAIProvider({ baseURL, model });
  const events: StreamEvent[] = [];
  try {
    for await (const event of provider.stream({
      messages: [{ role: "user", content: "go" }],
      tools: [{ name: "fs_write", description: "", parameters: {} }],
    })) {
      events.push(event);
    }
  } catch (error) {
    return error;
  }
  void events;
  return undefined;
}

describe("a Qwen/Hermes tool call leaked as text", () => {
  test("is refused, naming the tool and what was wrong", async () => {
    const error = await attempt("leak");
    expect(error).toBeInstanceOf(ToolCallLeakError);
    if (!(error instanceof ToolCallLeakError)) {
      throw new Error("expected a ToolCallLeakError");
    }
    expect(error.format).toBe("xml");
    expect(error.note).toContain("`fs_write`");
    expect(error.note).toContain("parameter `path` appears more than once");
    expect(error.note).toContain("NOT executed");
    // The failed turn's message (after the one re-ask is spent) names it too.
    expect(error.message).toContain("fs_write");
    expect(error.message).toContain("not accepted as an answer");
  });

  test("a reply that also streamed a real tool call is an answer", async () => {
    expect(await attempt("mixed")).toBeUndefined();
  });

  test("prose with a fenced example is still accepted", async () => {
    expect(await attempt("clean")).toBeUndefined();
  });
});
