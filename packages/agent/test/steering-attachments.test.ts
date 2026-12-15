/** docs/feat/attachments-mid-turn.md T2: a steer carries refs into the next round. */
import { describe, expect, test } from "bun:test";
import type {
  AttachmentRef,
  ChatMessage,
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  StreamEvent,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { Agent } from "../src/agent.ts";
import { Session } from "../src/session.ts";

class RecordingProvider implements ModelProvider {
  readonly id = "rec";
  readonly seen: ChatMessage[][] = [];
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request.messages.map((m) => ({ ...m })));
    for (const event of this.script[this.turn++] ?? [{ type: "done" }]) {
      yield event;
    }
  }
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

const ref: AttachmentRef = { id: "a".repeat(64), mimeType: "image/png", size: 3, name: "shot.png" };

const twoRounds = () =>
  new RecordingProvider([
    [{ type: "text", delta: "step one" }, { type: "done" }],
    [{ type: "text", delta: "saw it" }, { type: "done" }],
  ]);

describe("a steer carries attachments (mid-turn)", () => {
  test("the next round's request has the user message with the ref, and the steer event names it", async () => {
    const model = twoRounds();
    const session = new Session(new Agent({ model, tools: new ToolRegistry(), env: noopEnv }));
    const events = [];
    for await (const event of session.send("start")) {
      if (event.type === "text" && event.delta === "step one") {
        session.enqueue({ text: "what is this?", attachments: [ref] });
      }
      events.push(event);
    }
    const round2 = model.seen[1] ?? [];
    const msg = round2.find((m) => m.role === "user" && m.content === "what is this?");
    expect(msg?.attachments).toEqual([ref]);
    expect(events.find((e) => e.type === "steer")).toMatchObject({
      type: "steer",
      text: "what is this?",
      attachments: [ref],
    });
  });

  test("an image-only steer (empty text) still reaches the model", async () => {
    const model = twoRounds();
    const session = new Session(new Agent({ model, tools: new ToolRegistry(), env: noopEnv }));
    for await (const event of session.send("start")) {
      if (event.type === "text" && event.delta === "step one") {
        session.enqueue({ text: "", attachments: [ref] });
      }
    }
    expect(
      (model.seen[1] ?? []).some((m) => m.role === "user" && m.attachments?.length === 1),
    ).toBe(true);
  });

  test("a refused ref is never queued; a plain string steer is unchanged", () => {
    const session = new Session(
      new Agent({ model: twoRounds(), tools: new ToolRegistry(), env: noopEnv }),
    );
    expect(() => session.enqueue({ text: "x", attachments: [{ ...ref, id: "nope" }] })).toThrow();
    expect(session.pendingSteering()).toEqual([]);
    session.enqueue("plain");
    expect(session.pendingSteering()).toEqual(["plain"]);
  });
});
