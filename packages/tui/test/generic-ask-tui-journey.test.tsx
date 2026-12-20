/**
 * THE JOURNEY (AGENTS §8, docs/feat/generic-ask-tui.md "Tests"): a tool asks
 * something risky → the person confirms it in the terminal by typing the word →
 * the tool runs; the other device's prompt closes.
 *
 * The real App over the real RPC stack (`createLocalRuntime` → RemoteClient ↔
 * Connection → SessionHost); the other device is a token `RemoteClient` on the
 * same session. Cross-cutting rules crossed: the single broker, auto-accept
 * (ON), routing by explicit option id.
 *
 * Mutations that must turn this red: danger options laid out as normal rows
 * (step 1); the word check removed, the step-2 re-arm removed (step 4).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  DISMISSED,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { createLocalRuntime } from "../../cli/src/local-runtime.ts";
import { SessionSaver } from "../../cli/src/session-saver.ts";
import { RemoteClient } from "../../client/src/remote-client.ts";
import { z } from "../../core/node_modules/zod/index.js";
import { Connection, LogSessionStore, SessionHost } from "../../daemon/src/index.ts";
import { type DuplexChannel, createChannelPair } from "../../transport/src/index.ts";
import { App } from "../src/App.tsx";
import { ARM_MS } from "../src/permission-reply.ts";

const SESSION = "S";

/** docs/feat/generic-ask.md D9's set: no quick allow, a reply, one danger allow. */
const RISKY_SHARE: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put port 80 on the INTERNET behind a secret link?",
  input: {},
  reply: { maxChars: 2000 },
  options: [
    { id: "deny", role: "deny", label: "Don't share", quick: true, response: { allowed: false } },
    { id: "talk", role: "reply", label: "No, let's talk about it", response: { allowed: false } },
    {
      id: "link-risky",
      role: "allow",
      label: "Share anyway with a secret link…",
      danger: { risk: "This container is privileged", confirm: "Hold to share anyway" },
      response: { allowed: true, scope: "once" },
    },
  ],
};

let dir: string;
const cleanups: (() => void)[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "generic-ask-tui-"));
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) c();
  await rm(dir, { recursive: true, force: true });
});

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: () => string, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out: ${String(cond)}\n${what()}`);
    }
    await delay(10);
  }
}

/** Calls the asking tool once per «share it» the person sends. */
// zod resolved by path is a second copy to tsc (not core's): bridge by type.
const NO_ARGS = z.object({}) as unknown as Tool<Record<string, never>>["inputSchema"];

function talker(): ModelProvider {
  let n = 0;
  return {
    id: "model",
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      const last = request.messages.at(-1);
      if (last?.role === "user" && JSON.stringify(last.content).includes("share it")) {
        n += 1;
        yield { type: "tool_call", toolCall: { id: `c${n}`, name: "share", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
}

function shareTool(
  permissions: PermissionBroker,
  answers: PermissionResponse[],
): Tool<Record<string, never>> {
  return {
    name: "share",
    description: "asks like a risky container share",
    inputSchema: NO_ARGS,
    permission: "none",
    execute: async (_input, ctx) => {
      answers.push(
        await permissions.request(RISKY_SHARE, {
          toolCallId: ctx.toolCallId ?? "c1",
          origin: "call",
          signal: ctx.signal,
        }),
      );
      return { content: "done" };
    },
  };
}

async function rig() {
  const answers: PermissionResponse[] = [];
  const host = new SessionHost({
    defaultCwd: dir,
    sharedAutoAccept: true,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register(shareTool(permissions, answers));
      const agent = new Agent({
        model: talker(),
        tools,
        env: {
          id: "noop",
          exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
          readFile: async () => "",
          writeFile: async () => {},
        },
        systemPrompt: "sys",
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const link = async (): Promise<DuplexChannel> => {
    const [daemonCh, clientCh] = createChannelPair();
    const connection = new Connection(daemonCh, host);
    cleanups.push(() => connection.close());
    return clientCh;
  };
  const broker = new PermissionBroker();
  const runtime = await createLocalRuntime({
    channel: await link(),
    disposeTransport: () => {},
    permissions: broker,
    saver: new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {}),
    cwd: dir,
    model: "m",
    resume: null,
    sessionId: SESSION,
  });
  cleanups.push(() => runtime.dispose());
  const app = render(
    <App createSession={runtime.createSession} model="m" cwd={dir} permissions={broker} />,
  );
  cleanups.push(() => app.unmount());
  const frame = () => app.lastFrame() ?? "";
  const see = (text: string) => until(() => frame().includes(text), frame);
  const press = async (keys: string) => {
    app.stdin.write(keys);
    await delay(40);
  };
  const type = async (text: string) => {
    for (const ch of text) await press(ch);
  };
  const say = async (text: string) => {
    app.stdin.write(text);
    await delay(60);
    await press("\r");
  };

  await delay(150);
  await say("hi");
  await see("ok");

  // The other device: its broker holds each prompt until it is withdrawn or answered.
  const other: { signal?: AbortSignal; answer: (r: PermissionResponse) => void }[] = [];
  const otherBroker = new PermissionBroker(
    (_req, options) =>
      new Promise((resolve) => {
        const signal = options?.signal;
        other.push({ ...(signal ? { signal } : {}), answer: resolve });
        signal?.addEventListener("abort", () => resolve(DISMISSED), { once: true });
      }),
  );
  const client = new RemoteClient(await link(), otherBroker, undefined, {
    channelFactory: link,
    random: () => 0,
    sharedAutoAccept: true,
  });
  cleanups.push(() => client.close());
  await client.initialize();
  await client.newSession(undefined, SESSION, undefined, { attach: {} }).open();
  return { answers, other, frame, see, press, type, say };
}

const ENTER = "\r";
const DOWN = "\u001b[B";

test("journey: a danger option runs only after the typed word; the other device's prompt closes", async () => {
  const r = await rig();
  await r.say("share it");
  await r.see("Don't share");
  await until(() => r.other.length === 1, r.frame);

  // 1. The daemon's own options, the danger one below a separator.
  const lines = r.frame().split("\n");
  const at = (text: string) => lines.findIndex((l) => l.includes(text));
  expect(r.frame()).toContain("⚠ RISK  Share anyway with a secret link…");
  expect(at("No, let's talk about it")).toBeGreaterThan(at("Don't share"));
  expect(at("──")).toBeGreaterThanOrEqual(0);
  expect(at("⚠ RISK")).toBeGreaterThan(at("No, let's talk about it"));
  expect(lines[at("⚠ RISK") - 1]).toContain("──");
  expect(r.frame()).not.toContain("Share with a secret link");
  expect(r.frame()).not.toContain("Share PUBLICLY");

  // 2. Auto-accept ON; no quick key reaches the danger option.
  await delay(ARM_MS + 60);
  await r.press("\u001b[Z");
  await r.see("auto-accept on");
  await r.press("y");
  await r.press("a");
  // Letters that answer nothing here are typing: the wait starts again at each.
  await delay(ARM_MS + 60);
  expect(r.answers).toEqual([]);

  // 3. ↓ to the danger row (the reply is preselected: no safe allow), Enter.
  await r.press(DOWN);
  await r.press(ENTER);
  await r.see("Type share");
  expect(r.frame()).toContain("This container is privileged");
  expect(r.frame()).toContain("Asked every time, never remembered");
  expect(r.frame()).toContain("Never auto-accepted, never from the lock screen");
  expect(r.frame()).toContain("Esc to cancel");
  expect(r.answers).toEqual([]);

  // 4a. The word + Enter before the step has armed.
  await r.type("share");
  await r.press(ENTER);
  await delay(200);
  expect(r.answers).toEqual([]);
  expect(r.frame()).toContain("Type share");
  // 4b. Armed, a partial word.
  await delay(ARM_MS + 60);
  await r.press("\u007f");
  await r.press(ENTER);
  await delay(200);
  expect(r.answers).toEqual([]);
  // 4c. The missing letter PASTED is not typed.
  await r.press("\u001b[200~e\u001b[201~");
  await r.press(ENTER);
  await delay(200);
  expect(r.answers).toEqual([]);
  expect(r.frame()).toContain("Type share");

  // 5. Typed: the tool gets the declared response, the other prompt closes.
  await r.press("e");
  await r.press(ENTER);
  await until(() => r.answers.length === 1, r.frame);
  expect(r.answers).toEqual([{ allowed: true, scope: "once" }]);
  await until(() => r.other[0]?.signal?.aborted === true, r.frame);
  await until(() => !r.frame().includes("⚠ RISK"), r.frame);
}, 40_000);

test("journey: the other device answers while the terminal is in step 2", async () => {
  const r = await rig();
  await r.say("share it");
  await r.see("⚠ RISK");
  await until(() => r.other.length === 1, r.frame);
  await delay(ARM_MS + 60);
  await r.press(DOWN);
  await r.press(ENTER);
  await r.see("Type share");
  await r.type("sha");

  r.other[0]?.answer({ allowed: false, optionId: "deny" });
  await until(() => r.answers.length === 1, r.frame);
  await until(() => !r.frame().includes("Type share"), r.frame);
  await delay(300);
  expect(r.answers).toEqual([{ allowed: false }]);

  // The next ask opens in menu mode (once the first turn has ended).
  await r.see("Ran 1 tool");
  await r.see("Type a task or /command");
  await r.say("share it");
  await r.see("⚠ RISK");
  expect(r.frame()).toContain("Don't share");
  expect(r.frame()).not.toContain("Type share");
}, 40_000);
