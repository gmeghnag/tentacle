/**
 * An attached photo is also a file the model can open
 * (docs/fix/image-attachment-file.md, T3–T7): a real Agent, a real
 * HostExecution on a temp folder, a fake model that records each request.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttachmentRef,
  type ChatMessage,
  type ChatRequest,
  type ExecutionEnvironment,
  HeuristicTokenCounter,
  type ModelProvider,
  type StreamEvent,
  type TokenCounter,
  type ToolImageStore,
} from "@tentacle/core";
import { HostExecution } from "@tentacle/exec";
import { ToolRegistry, createImageViewTool } from "@tentacle/tools";
import { Agent } from "../src/agent.ts";
import { Session } from "../src/session.ts";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "saved-images-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function image(seed: number, name?: string): { ref: AttachmentRef; bytes: Uint8Array } {
  const bytes = new Uint8Array([137, 80, 78, 71, seed, 1, 2, 3]);
  const id = createHash("sha256").update(bytes).digest("hex");
  return {
    bytes,
    ref: { id, mimeType: "image/png", size: bytes.length, ...(name ? { name } : {}) },
  };
}

function spyModel(promptTokens = 0): { model: ModelProvider; requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const model: ModelProvider = {
    id: "spy",
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      requests.push(request);
      yield { type: "text", delta: "ok" };
      yield promptTokens > 0
        ? { type: "done", usage: { promptTokens, completionTokens: 5 } }
        : { type: "done" };
    },
  };
  return { model, requests };
}

/** Holds everything: with `image_view` registered, it turns image ageing on. */
const toolImages: ToolImageStore = {
  putTool: async () => ({ refused: "not used" }),
  resolve: () => ({ kind: "none" }),
  holds: () => true,
  read: async () => null,
};

function build(
  images: ReadonlyArray<{ ref: AttachmentRef; bytes: Uint8Array }>,
  options: {
    env?: ExecutionEnvironment;
    model?: ModelProvider;
    counter?: TokenCounter;
    ageing?: boolean;
  } = {},
): { agent: Agent; requests: ChatRequest[] } {
  const spy = spyModel(options.counter ? 1000 : 0);
  const byId = new Map(images.map((i) => [i.ref.id, i.bytes]));
  const tools = new ToolRegistry();
  if (options.ageing) {
    tools.register(createImageViewTool());
  }
  const agent = new Agent({
    model: options.model ?? spy.model,
    tools,
    ...(options.ageing ? { toolImages } : {}),
    env: options.env ?? new HostExecution({ cwd, root: cwd }),
    systemPrompt: "sys",
    attachments: { read: async (ref) => byId.get(ref.id) ?? null },
    ...(options.counter
      ? { contextAwareness: { window: 100000, stepPercent: 1, counter: options.counter } }
      : {}),
  });
  return { agent, requests: spy.requests };
}

async function turn(
  session: Session,
  text: string,
  refs: readonly AttachmentRef[] = [],
): Promise<void> {
  for await (const _ of session.send(text, undefined, { attachments: [...refs] })) {
    // drain
  }
}

function userContents(request: ChatRequest | undefined): string[] {
  return (request?.messages ?? [])
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : ""));
}

const dir = ".tentacle/attachments";

describe("saved images", () => {
  test("T3: the first request names the file, the file has the exact bytes, the stored message is unchanged", async () => {
    const img = image(1, "../me.png");
    const { agent, requests } = build([img]);
    const session = new Session(agent, "s");
    await turn(session, "outline my face", [img.ref]);
    const file = img.ref.id.slice(0, 12);
    const [content] = userContents(requests[0]);
    expect(content).toBe(
      `[image saved at ${dir}/${img.ref.id.slice(0, 12)}-me.png]\noutline my face`,
    );
    expect([...readFileSync(join(cwd, dir, `${file}-me.png`))]).toEqual([...img.bytes]);
    expect(readFileSync(join(cwd, dir, ".gitignore"), "utf8")).toBe("*\n");
    const stored = session.messages.find((m) => m.role === "user");
    expect(stored?.content).toBe("outline my face");
    expect(requests[0]?.messages.find((m) => m.role === "user")?.attachments?.length).toBe(1);
  });

  test("T4: wrong hash, missing bytes, no placeFile, throwing placeFile, .gitignore failure → no line, turn ends", async () => {
    const img = image(2);
    const wrong = { ref: img.ref, bytes: new Uint8Array([1, 2, 3]) };
    const real = new HostExecution({ cwd, root: cwd });
    const cases: Array<[string, ExecutionEnvironment, Uint8Array | null]> = [
      ["wrong hash", real, wrong.bytes],
      ["no bytes", real, null],
      ["no placeFile", { ...stub(real), placeFile: undefined }, img.bytes],
      [
        "throwing placeFile",
        {
          ...stub(real),
          placeFile: async () => {
            throw new Error("disk full");
          },
        },
        img.bytes,
      ],
      [
        "gitignore fails",
        {
          ...stub(real),
          placeFile: async (path: string, bytes: Uint8Array) => {
            if (path.endsWith(".gitignore")) {
              throw new Error("no");
            }
            return real.placeFile(path, bytes);
          },
        },
        img.bytes,
      ],
    ];
    for (const [label, env, bytes] of cases) {
      const spy = spyModel();
      const agent = new Agent({
        model: spy.model,
        tools: new ToolRegistry(),
        env,
        systemPrompt: "sys",
        attachments: { read: async () => bytes },
      });
      const session = new Session(agent, "s");
      await turn(session, "hi", [img.ref]);
      expect([label, userContents(spy.requests[0])]).toEqual([label, ["hi"]]);
      expect(spy.requests.length).toBe(1);
    }
    expect(existsSync(join(cwd, dir, `${img.ref.id.slice(0, 12)}.png`))).toBe(false);
  });

  test("T5: later rounds and turns send identical earlier text; an aged image keeps its path line", async () => {
    const first = image(3, "a.png");
    const { agent, requests } = build([first], { ageing: true });
    const session = new Session(agent, "s");
    await turn(session, "one", [first.ref]);
    await turn(session, "two");
    await turn(session, "three");
    await turn(session, "four");
    const line = `[image saved at ${dir}/${first.ref.id.slice(0, 12)}-a.png]`;
    expect(userContents(requests[1])[0]).toBe(`${line}\none`);
    expect(userContents(requests[1])[0]).toBe(userContents(requests[0])[0] ?? "");
    // After enough answered turns the picture itself is not resent, the path stays.
    const last = requests[requests.length - 1];
    const aged = last?.messages.find((m) => m.role === "user");
    expect(aged?.attachments).toBeUndefined();
    // Placeholder first (the picture is gone), then the path line and the text.
    expect(userContents(last)[0]?.endsWith(`\n${line}\none`)).toBe(true);
    expect(userContents(last)[0]).toContain(`image_view ${first.ref.id.slice(0, 12)}`);
  });

  test("T6: after a one-round image turn the next count still uses the anchor", async () => {
    const img = image(4);
    const sizes: number[] = [];
    const base = new HeuristicTokenCounter();
    const counter: TokenCounter = {
      id: "spy",
      countText: (t) => base.countText(t),
      countMessages: (m) => {
        sizes.push(m.length);
        return base.countMessages(m);
      },
    };
    const { agent } = build([img], { counter });
    const session = new Session(agent, "s");
    await turn(session, "look", [img.ref]);
    sizes.length = 0;
    await turn(session, "again");
    // With a valid anchor only the messages after it are counted (not the whole history).
    expect(sizes[0]).toBeLessThanOrEqual(3);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(3);
  });

  test("T7: a new agent: file deleted → back; bytes gone → no line; edited file → untouched, no line", async () => {
    const img = image(5, "p.png");
    const path = join(cwd, dir, `${img.ref.id.slice(0, 12)}-p.png`);
    const seed = (): ChatMessage[] => [
      { role: "system", content: "sys" },
      { role: "user", content: "old", attachments: [img.ref] },
      { role: "assistant", content: "ok" },
    ];
    const run = async (bytes: Uint8Array | null): Promise<string[]> => {
      const spy = spyModel();
      const agent = new Agent({
        model: spy.model,
        tools: new ToolRegistry(),
        env: new HostExecution({ cwd, root: cwd }),
        systemPrompt: "sys",
        attachments: { read: async () => bytes },
      });
      const session = new Session(agent, "s", { messages: seed() });
      await turn(session, "next");
      return userContents(spy.requests[0]);
    };
    const line = `[image saved at ${dir}/${img.ref.id.slice(0, 12)}-p.png]`;
    expect((await run(img.bytes))[0]).toBe(`${line}\nold`);
    expect(existsSync(path)).toBe(true);
    // The file is gone: written again.
    await rm(path);
    expect((await run(img.bytes))[0]).toBe(`${line}\nold`);
    expect([...readFileSync(path)]).toEqual([...img.bytes]);
    // Edited by the model: left alone, no line.
    writeFileSync(path, "edited");
    expect((await run(img.bytes))[0]).toBe("old");
    expect(readFileSync(path, "utf8")).toBe("edited");
    // Bytes gone too.
    await rm(path);
    mkdirSync(join(cwd, dir), { recursive: true });
    expect((await run(null))[0]).toBe("old");
    expect(existsSync(path)).toBe(false);
  });
  /**
   * docs/fix/image-attachment-pod.md: a `--model-proxy` pod has no provider-side
   * source (the model's images are the laptop's), yet the save step must still
   * write the file — from `attachmentFiles`, which nothing else reads.
   */
  test("B7: attachmentFiles alone writes the file and the line; the provider carries no source", async () => {
    const img = image(9, "pod.png");
    const spy = spyModel();
    const agent = new Agent({
      model: spy.model,
      tools: new ToolRegistry(),
      env: new HostExecution({ cwd, root: cwd }),
      systemPrompt: "sys",
      attachmentFiles: { read: async () => img.bytes },
    });
    await turn(new Session(agent, "s"), "look", [img.ref]);
    const name = `${img.ref.id.slice(0, 12)}-pod.png`;
    expect(userContents(spy.requests[0])).toEqual([`[image saved at ${dir}/${name}]\nlook`]);
    expect([...readFileSync(join(cwd, dir, name))]).toEqual([...img.bytes]);
    // The property that keeps the model's bytes on the laptop: this source never
    // reaches a provider's request.
    expect(spy.requests[0]?.attachments).toBeUndefined();
  });
});

describe("saved images: retries", () => {
  test("T10: a photo that failed is tried again when attached again; sent messages keep their bytes", async () => {
    const img = image(6, "r.png");
    let available = false;
    const spy = spyModel();
    const agent = new Agent({
      model: spy.model,
      tools: new ToolRegistry(),
      env: new HostExecution({ cwd, root: cwd }),
      systemPrompt: "sys",
      attachments: { read: async () => (available ? img.bytes : null) },
    });
    const session = new Session(agent, "s");
    await turn(session, "one", [img.ref]);
    expect(userContents(spy.requests[0])).toEqual(["one"]);
    available = true;
    // No new attach: the message already sent is not touched.
    await turn(session, "two");
    expect(userContents(spy.requests[1])).toEqual(["one", "two"]);
    // A copy of the sent message (as compaction makes) is still that message.
    const index = session.messages.findIndex((m) => m.role === "user");
    const sent = session.messages[index];
    if (sent !== undefined) {
      session.messages[index] = { ...sent };
    }
    await turn(session, "three", [img.ref]);
    const line = `[image saved at ${dir}/${img.ref.id.slice(0, 12)}-r.png]`;
    expect(userContents(spy.requests[2])).toEqual(["one", "two", `${line}\nthree`]);
    expect([...readFileSync(join(cwd, dir, `${img.ref.id.slice(0, 12)}-r.png`))]).toEqual([
      ...img.bytes,
    ]);
    await turn(session, "four");
    expect(userContents(spy.requests[3])).toEqual(["one", "two", `${line}\nthree`, "four"]);
  });

  test("T11: a new agent finds the file already there with the same bytes: the line is there", async () => {
    const img = image(7, "s.png");
    const line = `[image saved at ${dir}/${img.ref.id.slice(0, 12)}-s.png]`;
    for (const text of ["first", "again"]) {
      const { agent, requests } = build([img]);
      await turn(new Session(agent, "s"), text, [img.ref]);
      expect(userContents(requests[0])).toEqual([`${line}\n${text}`]);
    }
  });

  test("T12: a cancel during the save leaves the image for the next turn", async () => {
    const img = image(8, "c.png");
    const controller = new AbortController();
    const spy = spyModel();
    const agent = new Agent({
      model: spy.model,
      tools: new ToolRegistry(),
      env: new HostExecution({ cwd, root: cwd }),
      systemPrompt: "sys",
      attachments: {
        read: async () => {
          if (!controller.signal.aborted) {
            controller.abort();
            throw new Error("aborted");
          }
          return img.bytes;
        },
      },
    });
    const session = new Session(agent, "s");
    for await (const _ of session.send("look", controller.signal, { attachments: [img.ref] })) {
      // drain
    }
    expect(spy.requests.length).toBe(0);
    await turn(session, "next");
    const line = `[image saved at ${dir}/${img.ref.id.slice(0, 12)}-c.png]`;
    expect(userContents(spy.requests[0])).toEqual([`${line}\nlook`, "next"]);
  });
});

/** An environment that delegates everything but `placeFile` to `real`. */
function stub(real: HostExecution): ExecutionEnvironment {
  return {
    id: "stub",
    exec: (c, o) => real.exec(c, o),
    readFile: (p) => real.readFile(p),
    writeFile: (p, c) => real.writeFile(p, c),
  };
}
