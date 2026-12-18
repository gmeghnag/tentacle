import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { ChatRequest, ExecutionEnvironment, ModelProvider, StreamEvent } from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import { VOICE_DEFAULTS, type VoiceConfig } from "../src/voice-session.ts";
import type { VoiceChild, VoiceSpawnSpec } from "../src/voice-spawn.ts";
import { inertSession } from "./session-stub.ts";

/**
 * T10-d — the voice CONVERSATION mode through the App, with a FAKE helper
 * (docs/feat/voice-tui-conversation.md): `/voice` opens a continuous listen, a
 * spoken turn is sent by itself, the reply is spoken, Esc stops the speech only.
 */

/** Answers every turn with one sentence; records what it was asked. */
class TalkProvider implements ModelProvider {
  readonly id = "talk";
  turns = 0;
  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    this.turns++;
    yield { type: "text", delta: "Ciao a te. " };
    yield { type: "done" };
  }
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec() {
    throw new Error("unused");
  },
  readFile() {
    throw new Error("unused");
  },
  writeFile() {
    throw new Error("unused");
  },
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls the very condition the next assertion reads; throws on timeout. */
async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("until: timed out");
    await delay(5);
  }
}

function fakeHelper(v = 4) {
  const sent: Record<string, unknown>[] = [];
  let push: (line: string) => void = () => {};
  let markEnded: () => void = () => {};
  const specs: VoiceSpawnSpec[] = [];
  const child: VoiceChild = {
    stdin: {
      write: (chunk: string | Uint8Array) => {
        const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
        for (const line of text.split("\n")) {
          if (line.trim() !== "") sent.push(JSON.parse(line));
        }
      },
      end: () => markEnded(),
    },
    stdout: new ReadableStream<Uint8Array>({
      start(controller) {
        push = (line: string) => controller.enqueue(new TextEncoder().encode(line));
      },
    }),
    stderr: null,
    exited: new Promise<number>((resolve) => {
      markEnded = () => resolve(0);
    }),
    kill: () => markEnded(),
  };
  const spawner = (spec: VoiceSpawnSpec): VoiceChild => {
    specs.push(spec);
    queueMicrotask(() =>
      push(`${JSON.stringify({ t: "ready", v, engine: "apple", device: "fake" })}\n`),
    );
    return child;
  };
  return { sent, spawner, specs, say: (msg: unknown) => push(`${JSON.stringify(msg)}\n`) };
}

const ON: VoiceConfig = { ...VOICE_DEFAULTS, enabled: true };

function renderApp(helper: ReturnType<typeof fakeHelper>, config: VoiceConfig = ON) {
  const provider = new TalkProvider();
  const agent = new Agent({ model: provider, tools: new ToolRegistry(), env: noopEnv });
  const rendered = render(
    <App
      agent={agent}
      model="qwen3"
      cwd="/tmp/work"
      voice={config}
      voiceSpawner={helper.spawner}
      voiceHost={{ platform: "darwin", env: {} }}
    />,
  );
  return { ...rendered, provider };
}

const sentTags = (helper: ReturnType<typeof fakeHelper>): unknown[] => helper.sent.map((m) => m.t);

describe("T10-d: /voice opens the conversation, a spoken turn is sent and its reply spoken", () => {
  test("/voice → listen; utter+final → one turn; the reply → speak; the bar says voice", async () => {
    const helper = fakeHelper();
    const { stdin, frames, provider, unmount } = renderApp(helper);
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await delay(150);
    expect(helper.sent).toContainEqual({ t: "listen", id: 1, mode: "continuous", lang: "auto" });
    helper.say({ t: "listening", id: 1, device: "fake", duplex: "half" });
    await delay(60);
    expect(frames.at(-1) ?? "").toContain("voice");

    helper.say({ t: "utter", id: 1 });
    await delay(30);
    helper.say({ t: "final", id: 1, text: "ciao", lang: "it", audioMs: 500, sttMs: 40 });
    await delay(300);
    expect(provider.turns).toBe(1);
    // The reply is spoken: the adapter turned the streamed text into `speak`.
    expect(sentTags(helper)).toContain("speak");
    unmount();
  });

  test("voice.language reaches the helper: `it` on any Mac listens in Italian", async () => {
    const helper = fakeHelper();
    const { stdin, unmount } = renderApp(helper, { ...ON, language: "it" });
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await delay(150);
    expect(helper.sent.filter((m) => m.t === "listen")).toEqual([
      { t: "listen", id: 1, mode: "continuous", lang: "it" },
    ]);
    unmount();
  });

  test("voice.conversationSilenceMs reaches the endpoint: the take closes after that silence", async () => {
    // Mutation: a constant 1500 in `adapterSettings` => red.
    const helper = fakeHelper();
    const { stdin, unmount } = renderApp(helper, { ...ON, conversationSilenceMs: 700 });
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await until(() => sentTags(helper).includes("listen"));
    helper.say({ t: "listening", id: 1, device: "fake", duplex: "half" });
    helper.say({ t: "utter", id: 1 });
    helper.say({ t: "vad", id: 1, ms: 500, p: 0.98 });
    helper.say({ t: "vad", id: 1, ms: 1100, p: 0.02 });
    await delay(60);
    expect(sentTags(helper)).not.toContain("stop");
    helper.say({ t: "vad", id: 1, ms: 1200, p: 0.02 });
    await until(() => sentTags(helper).includes("stop"));
    unmount();
  });

  test("the second half of a sentence steers a turn that has not streamed anything yet", async () => {
    // A slow model: the mode hears of the turn only at its first event, so it asks
    // for a send. A second prompt would be refused (a turn is already running).
    const helper = fakeHelper();
    const prompts: string[] = [];
    const steers: string[] = [];
    let release: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { stdin, unmount } = render(
      <App
        createSession={() => ({
          ...inertSession(),
          async *send(prompt: string) {
            prompts.push(prompt);
            await answered;
            yield { type: "text" as const, delta: "Ok. " };
          },
          enqueue: async (text: string) => {
            steers.push(text);
          },
        })}
        model="qwen3"
        cwd="/tmp/work"
        voice={ON}
        voiceSpawner={helper.spawner}
        voiceHost={{ platform: "darwin", env: {} }}
      />,
    );
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await until(() => sentTags(helper).includes("listen"));
    helper.say({ t: "listening", id: 1, device: "fake", duplex: "half" });
    helper.say({ t: "utter", id: 1 });
    helper.say({ t: "final", id: 1, text: "chiudi TextEdit", lang: "it" });
    await until(() => prompts.length === 1);
    helper.say({ t: "utter", id: 1 });
    helper.say({ t: "final", id: 1, text: "senza salvare", lang: "it" });
    await until(() => steers.length + prompts.length === 2);
    expect(prompts).toEqual(["chiudi TextEdit"]);
    expect(steers).toEqual(["senza salvare"]);
    release();
    unmount();
  });

  test("/voice with an older helper says so and never listens", async () => {
    const helper = fakeHelper(3);
    const { stdin, frames, unmount } = renderApp(helper, { ...ON, language: "it" });
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await delay(150);
    expect(sentTags(helper)).not.toContain("listen");
    const screen = frames.at(-1) ?? "";
    expect(screen).toContain("voice helper speaks protocol 3, this TUI speaks 4");
    unmount();
  });

  test("Esc while speaking hushes the speech and does not touch the turn", async () => {
    const helper = fakeHelper();
    const { stdin, unmount } = renderApp(helper);
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await delay(150);
    helper.say({ t: "listening", id: 1, device: "fake", duplex: "half" });
    await delay(40);
    helper.say({ t: "utter", id: 1 });
    await delay(30);
    helper.say({ t: "final", id: 1, text: "ciao", lang: "it", audioMs: 500, sttMs: 40 });
    await delay(300);
    const speak = helper.sent.find((m) => m.t === "speak");
    expect(speak).toBeDefined();
    helper.say({ t: "speaking", seq: speak?.seq });
    await delay(60);
    const hushesBefore = helper.sent.filter((m) => m.t === "hush").length;
    stdin.write("\u001b");
    await delay(150);
    expect(helper.sent.filter((m) => m.t === "hush").length).toBeGreaterThan(hushesBefore);
    unmount();
  });

  test("Ctrl+R twice in one chunk opens the conversation (not a dictation); one press while on closes it", async () => {
    const helper = fakeHelper();
    const { stdin, unmount } = renderApp(helper);
    await delay(40);
    stdin.write("\u0012\u0012");
    await delay(200);
    expect(helper.sent).toContainEqual({ t: "listen", id: 1, mode: "continuous", lang: "auto" });
    expect(sentTags(helper)).not.toContain("start");
    helper.say({ t: "listening", id: 1, device: "fake", duplex: "half" });
    await delay(40);
    stdin.write("\u0012");
    await delay(150);
    expect(helper.sent).toContainEqual({ t: "unlisten", id: 1 });
    unmount();
  });

  test("a second Ctrl+R inside the window upgrades the dictation: cancel, then the mode listens", async () => {
    // Decision 4's OTHER half (Review round 2, MEDIUM 2): the first press starts a
    // dictation, a second one within the window cancels it and turns the mode on.
    // Only the pure fold pinned this; App's execution of the verdict (cancel THEN
    // toggleConversation on the same child) was untested.
    // Mutation: the upgrade branch calls `voice.toggle()` (a finish) => red.
    const helper = fakeHelper();
    const { stdin, unmount } = renderApp(helper);
    await delay(40);
    stdin.write("\u0012");
    await delay(80);
    expect(helper.sent).toContainEqual({ t: "start", id: 1, lang: "auto" });
    stdin.write("\u0012"); // inside DOUBLE_PRESS_MS of the first press
    await delay(200);
    expect(helper.sent).toContainEqual({ t: "cancel", id: 1 });
    expect(helper.sent).toContainEqual({ t: "listen", id: 1, mode: "continuous", lang: "auto" });
    // Upgraded, not finished: no `stop`, and no second dictation started.
    expect(sentTags(helper)).not.toContain("stop");
    expect(helper.sent.filter((m) => m.t === "start")).toHaveLength(1);
    unmount();
  });

  test("voice disabled: /voice says how to turn it on and spawns nothing", async () => {
    const helper = fakeHelper();
    const { stdin, frames, unmount } = renderApp(helper, VOICE_DEFAULTS);
    await delay(40);
    stdin.write("/voice");
    await delay(40);
    stdin.write("\r");
    await delay(150);
    expect(helper.specs.length).toBe(0);
    expect(frames.join("\n")).toContain("voice is off");
    unmount();
  });
});
