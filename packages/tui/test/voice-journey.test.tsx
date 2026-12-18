import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  VOICE_SPOKEN_LINE,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { createLocalRuntime } from "../../cli/src/local-runtime.ts";
import { SessionSaver } from "../../cli/src/session-saver.ts";
import { Connection, LogSessionStore, SessionHost } from "../../daemon/src/index.ts";
import { createChannelPair } from "../../transport/src/index.ts";
import { App } from "../src/App.tsx";
import { VOICE_DEFAULTS, type VoiceConfig } from "../src/voice-session.ts";
import type { VoiceChild, VoiceSpawnSpec } from "../src/voice-spawn.ts";

/**
 * THE JOURNEY (AGENTS §8, docs/feat/voice-tui-conversation.md "Tests"): "the
 * person speaks in the TUI → the daemon's turn carries `voice:{reasoning:"off"}`
 * → the reply is spoken".
 *
 * The real App over the real RPC stack — `createLocalRuntime` → RemoteClient ↔
 * Connection → SessionHost — with a fake model and the fake helper, so what is
 * asserted is the request the MODEL received (the reasoning-off window plus the
 * transient spoken-style line, C3) and the `speak` lines the HELPER received.
 * Cross-cutting rules it crosses: the single broker (no ask here, but the turn
 * runs daemon-side on the laptop's provider) and forward-compat (`voice` is a
 * strip field on `session/prompt`).
 *
 * Mutations that must turn this red: App's `conversation.send` drops the voice
 * profile (no `voice` on the wire) → the model request loses both; the adapter's
 * `speak` is not sent → no `speak` line.
 */

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "voice-journey-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 6000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out: ${String(cond)}`);
    }
    await tick();
  }
}

/** Answers every turn with one sentence; records what it was asked. */
class Talk implements ModelProvider {
  readonly id = "talk";
  readonly calls: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.calls.push({ ...request, messages: [...request.messages] });
    yield { type: "text", delta: "Ciao a te. " };
    yield { type: "done" };
  }
}

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

/** The helper stand-in (`voice-conversation-app.test.tsx`'s): records its lines. */
function fakeHelper() {
  const sent: Record<string, unknown>[] = [];
  let push: (line: string) => void = () => {};
  let markEnded: () => void = () => {};
  const specs: VoiceSpawnSpec[] = [];
  const child: VoiceChild = {
    stdin: {
      write: (chunk: string | Uint8Array) => {
        const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
        for (const line of text.split("\n")) {
          if (line.trim() !== "") {
            sent.push(JSON.parse(line));
          }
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
      push(`${JSON.stringify({ t: "ready", v: 4, engine: "apple", device: "fake" })}\n`),
    );
    return child;
  };
  return {
    sent,
    spawner,
    specs,
    tags: () => sent.map((m) => m.t),
    say: (msg: unknown) => push(`${JSON.stringify(msg)}\n`),
  };
}

const ON: VoiceConfig = { ...VOICE_DEFAULTS, enabled: true };

/** One frontend on an in-process daemon, on the laptop's own provider. */
async function rig(model: Talk) {
  const host = new SessionHost({
    defaultCwd: dir,
    createAgent: () => {
      const agent = new Agent({ model, tools: new ToolRegistry(), env, systemPrompt: "sys" });
      return { agent, permissions: new PermissionBroker() };
    },
  });
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, host);
  const saver = new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {});
  const runtime = await createLocalRuntime({
    channel: clientCh,
    disposeTransport: () => connection.close(),
    permissions: new PermissionBroker(),
    saver,
    cwd: dir,
    model: "m",
    resume: null,
  });
  return { host, runtime };
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function type(stdin: { write(d: string): void }, text: string) {
  stdin.write(text);
  await delay(20);
  stdin.write("\r");
}

test("journey: a spoken turn reaches the daemon's model with voice off, and the reply is spoken", async () => {
  const model = new Talk();
  const helper = fakeHelper();
  const r = await rig(model);
  const app = render(
    <App
      createSession={r.runtime.createSession}
      model="m"
      cwd={dir}
      voice={ON}
      voiceSpawner={helper.spawner}
      voiceHost={{ platform: "darwin", env: {} }}
    />,
  );
  try {
    await delay(80);
    await type(app.stdin, "/voice");
    await until(() => helper.tags().includes("listen"));
    helper.say({ t: "listening", id: 1, device: "fake", duplex: "half" });

    // The person speaks: the helper's final utterance is SENT by itself.
    helper.say({ t: "utter", id: 1 });
    helper.say({ t: "final", id: 1, text: "ciao", lang: "it", audioMs: 500, sttMs: 40 });

    // The daemon's turn reached the MODEL as a voice turn (C3): reasoning off
    // and the transient spoken-style line on the request only.
    await until(() => model.calls.length > 0);
    const call = model.calls[0];
    expect(call?.reasoning).toBe("off");
    expect(call?.messages.some((m) => m.role === "system" && m.content === VOICE_SPOKEN_LINE)).toBe(
      true,
    );

    // ...and the streamed reply was spoken back through the helper, in order.
    await until(() => helper.tags().includes("speak"));
    expect(helper.tags()).toContain("speak");
  } finally {
    app.unmount();
    await r.runtime.dispose();
  }
});
