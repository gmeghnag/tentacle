/**
 * docs/feat/decision-guard.md J2 (phone + `connect` TUI · `serve`): over the
 * REAL `startDaemon`, whose decision guard is a fake HTTP endpoint at its HTTP
 * boundary that never answers.
 *
 * 1. The phone (the app's client options, a WebSocket) sets `guarded` on a
 *    `serve` session.
 * 2. The `connect` TUI (the REAL `connectTui` over the real WebSocket factory,
 *    the REAL App rendered) attached to it sends a prompt; the model asks to run
 *    `shell`, and the daemon guards it before the emit.
 * 3. The endpoint times out: a block.
 * 4. Both clients receive the ordinary ask carrying `guard{blocked}`: the phone,
 *    and the TUI — which holds its OWN always-allow guard (the worst case: the
 *    real `connect` passes none) and draws «Guardrail: <reason>». NEITHER
 *    answers it: the ask stays pending, the tool does not run.
 * 5. The daemon's own log has the `guard` entry.
 *
 * Rules it crosses: forward-compat (`mode`, the marker on the wire), D3 (one
 * decider: the `serve`), the push of a blocked ask to every client, daemon
 * persistence.
 *
 * Non-vacuity (Execution): let the `connect` client re-guard (drop the TUI
 * requester's `held === undefined`) → its always-allow guard answers, the tool
 * runs (red).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteClient, webSocketChannelFactory } from "@tentacle/client";
import {
  type Guard,
  PermissionBroker,
  type PermissionRequest,
  type PermissionRequestOptions,
} from "@tentacle/core";
import { App, type TuiOptions } from "@tentacle/tui";
import { render } from "ink-testing-library";
import { poll, until } from "../../client/test/support/fakes.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { connectTui } from "../src/connect.ts";
import { startDaemon } from "../src/serve.ts";
import { sessionStoreDir } from "../src/session-dirs.ts";

const ENTER = "\r";
const SESSION = "S-guard";

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string }[];
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
/** Every model round that carried the tool's result: the tool ran. */
let toolRan = false;
let decideCalls = 0;
const hangs: (() => void)[] = [];

function modelReply(body: Wire): string {
  if (body.messages.some((m) => m.role === "tool")) toolRan = true;
  const asked = body.tools !== undefined && !body.messages.some((m) => m.role === "assistant");
  const delta = asked
    ? {
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name: "shell", arguments: JSON.stringify({ command: "echo hello" }) },
          },
        ],
      }
    : { content: "done" };
  return [{ delta }, { delta: {}, finish_reason: asked ? "tool_calls" : "stop" }]
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-dgj2-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/chat/completions")) {
        return new Response(modelReply((await req.json()) as Wire), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (path === "/decide") {
        // Never answers in time: the guard's own budget ends it (a block).
        decideCalls += 1;
        await new Promise<void>((r) => hangs.push(r));
        return new Response("late", { status: 503 });
      }
      return new Response("", { status: 404 });
    },
  });
  const cwd = join(dir, "project");
  await mkdir(cwd, { recursive: true });
  config = {
    ...(await loadConfig({ cwd })),
    configDir: join(dir, "config"),
    provider: "openai",
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "fake",
    apiKey: "k",
    decision: {
      url: `http://127.0.0.1:${server.port}/decide`,
      timeoutMs: 300,
      allowAt: 0.9,
      maxConcurrent: 4,
    },
  };
});

afterAll(async () => {
  for (const r of hangs.splice(0)) r();
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

test("J2: guarded on a `serve` — a timeout is a block, both clients get the held ask, nobody answers it", async () => {
  const handle = await startDaemon(config, { host: "127.0.0.1", port: 0 });
  // The `connect` TUI's own always-allow guard: it must never be asked (D3).
  let tuiGuardAsked = 0;
  const allowAll: Guard = {
    endpoint: "0123456789ab",
    check: async () => {
      tuiGuardAsked += 1;
      return { verdict: "allow", cause: "model", reason: "", pAllow: 1, latencyMs: 0 };
    },
  };
  // The phone: the app's client bits; its sheet holds every ask for the person.
  const phoneAsks: { req: PermissionRequest; options?: PermissionRequestOptions }[] = [];
  const phoneBroker = new PermissionBroker(
    (req, options) =>
      new Promise(() => {
        phoneAsks.push({ req, ...(options !== undefined ? { options } : {}) });
      }),
  );
  const dial = webSocketChannelFactory(handle.url, {});
  const phone = new RemoteClient(await dial(), phoneBroker, undefined, {
    sharedAutoAccept: true,
    daemonWakes: true,
    hostDesktop: true,
    clientInfo: { name: "tentacle-app", version: "0" },
    channelFactory: dial,
  });
  let quit: () => void = () => {};
  let frame = (): string => "";
  let typed: ((text: string) => void) | undefined;
  let connected: Promise<void> = Promise.resolve();
  try {
    await phone.initialize();
    // 1. The phone creates the session and sets it `guarded`.
    await phone.openSession(config.cwd, undefined, SESSION);
    const phoneSession = phone.newSession(undefined, SESSION, undefined, { attach: {} });
    await phoneSession.open();
    phoneSession.autoAccept.set("guarded");
    await until(() => phoneSession.autoAccept.current() === "guarded", 5_000);
    expect(phoneSession.hostGuards()).toBe(true);

    // 2. The `connect` TUI attaches to it (`--resume S-guard`).
    connected = connectTui(
      {
        url: handle.url,
        resume: { id: SESSION, resume: true, latest: false },
        configDir: config.configDir,
      },
      () => {},
      {
        dial: webSocketChannelFactory,
        startTui: async (_agent, o: TuiOptions) => {
          const app = render(
            <App
              {...(o.createSession ? { createSession: o.createSession } : {})}
              {...(o.permissions ? { permissions: o.permissions } : {})}
              {...(o.autoAccept ? { autoAccept: o.autoAccept } : {})}
              {...(o.autoAcceptShared ? { autoAcceptShared: o.autoAcceptShared } : {})}
              {...(o.link ? { link: o.link } : {})}
              guard={() => allowAll}
              guardState="ok"
              model={o.model}
              cwd={o.cwd}
            />,
          );
          frame = () => app.lastFrame() ?? "";
          typed = (text) => app.stdin.write(text);
          await new Promise<void>((r) => {
            quit = r;
          });
          app.unmount();
        },
      },
    );
    await until(() => frame().includes("auto-accept guarded"), 10_000).catch(() => {
      throw new Error(`the TUI never showed guarded:\n${frame()}`);
    });
    for (let i = 0; decideCalls === 0; i += 1) {
      if (i === 50) throw new Error(`never sent:\n${frame()}`);
      if (!frame().includes("Type a task")) {
        await poll(() => frame().includes("Type a task"), 500);
        continue;
      }
      typed?.("run the echo");
      if (!(await poll(() => frame().includes("❯ run the echo"), 500))) continue;
      await Bun.sleep(60);
      typed?.(ENTER);
      await poll(() => decideCalls > 0, 2_000);
    }

    // 3-4. The timeout is a block: the TUI draws the ordinary dialog with its line.
    await until(() => frame().includes("Guardrail:"), 10_000).catch(() => {
      throw new Error(`no guardrail line:\n${frame()}`);
    });
    expect(frame()).toContain("the guard did not answer in time");
    // …and the phone got the same ask, held, with the marker.
    await until(() => phoneAsks.length === 1, 5_000);
    expect(phoneAsks[0]?.options?.ask?.guard).toEqual({
      reason: "the guard did not answer in time",
    });
    // Nobody answers it: the TUI's own guard was never asked, the tool did not run.
    await poll(() => toolRan, 600);
    expect(tuiGuardAsked).toBe(0);
    expect(toolRan).toBe(false);
    expect(decideCalls).toBe(1);

    // 5. The daemon's own log has the verdict, tied to its call.
    const store = sessionStoreDir(config.configDir, config.cwd);
    const guardLines = async () => {
      const files = (await readdir(store).catch(() => [])).filter((f) => f.endsWith(".jsonl"));
      const text = (await Promise.all(files.map((f) => readFile(join(store, f), "utf8")))).join(
        "\n",
      );
      return text.split("\n").filter((line) => line.includes('"type":"guard"'));
    };
    let lines: string[] = [];
    for (let i = 0; i < 100 && lines.length === 0; i += 1) {
      lines = await guardLines();
      if (lines.length === 0) await Bun.sleep(50);
    }
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "guard",
      callId: "call_1",
      tool: "shell",
      verdict: "block",
      cause: "timeout",
    });
  } finally {
    quit();
    await connected.catch(() => {});
    phone.close();
    for (const r of hangs.splice(0)) r();
    await handle.stop();
  }
}, 60_000);
