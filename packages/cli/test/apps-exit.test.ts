/**
 * End to end (docs/fix/apps-down-on-exit.md): a REAL apps host on loopback, a
 * REAL publisher (the worker thread; a `serve` daemon), a scripted model that
 * presents a page and publishes it. However the publishing process leaves, the
 * host's record is offline BEFORE it is gone. The host takes 1.5 s to finish the
 * offline — longer than the old 1 s close bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RemoteClient,
  type SessionStreamListener,
  webSocketChannelFactory,
} from "@tentacle/client";
import { PermissionBroker, type PermissionResponse } from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { DOMAIN, startHost, stopAll } from "../../../apps/apps-host/test/support/host.ts";
import { type ProcessLike, installTerminalRestore } from "../../tui/src/terminal.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { createHopRuntime } from "../src/hop-runtime.ts";
import { type LocalRuntime, createLocalRuntime, startWorkerRuntime } from "../src/local-runtime.ts";
import { type SignalHost, awaitServeShutdown } from "../src/serve-signals.ts";
import { startDaemon } from "../src/serve.ts";
import { SessionSaver } from "../src/session-saver.ts";

const SLOW_HOST_MS = 1500;

const sse = (events: unknown[]): Response =>
  new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const call = (name: string, args: unknown): Response =>
  sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_${name}`,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ]);
const end = (): Response =>
  sse([{ choices: [{ delta: { content: "done" } }] }, { choices: [{ finish_reason: "stop" }] }]);

let model: ReturnType<typeof Bun.serve>;
let root = "";
const before = process.env.TENTACLE_APPS_URL;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "apps-exit-"));
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return new Response("not found", { status: 404 });
      const body = (await req.json()) as { tools?: unknown; messages: { role: string }[] };
      // A title (no tools) just ends; a turn presents, publishes, then ends.
      const results = body.messages.filter((m) => m.role === "tool").length;
      if (body.tools === undefined || results > 1) return end();
      return results === 0
        ? call("present", {
            title: "Demo",
            content: "<!doctype html><p>demo</p>",
            kind: "html",
            id: "page",
          })
        : call("app_publish", { artifact: "page" });
    },
  });
});

afterAll(async () => {
  model.stop(true);
  await stopAll();
  const key = "TENTACLE_APPS_URL";
  if (before === undefined) delete process.env[key];
  else process.env[key] = before;
  await rm(root, { recursive: true, force: true });
});

/** A fresh apps host and a config whose publisher dials it. */
async function rig(name: string) {
  const host = await startHost();
  process.env.TENTACLE_APPS_URL = host.server.url.replace(/\/$/, "");
  const base = await loadConfig({
    cwd: root,
    configDir: join(root, name),
    scaffold: false,
    env: {
      HOME: root,
      TENTACLE_MODEL_API_KEY: "k",
      TENTACLE_MODEL_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      TENTACLE_MODEL: "test",
    },
  });
  const config: TentacleConfig = { ...base, apps: { enabled: true, domain: DOMAIN } };
  const records = () => [...host.memory.records.values()].map((r) => r.state);
  /** From now on the host needs a while to finish taking a page down. */
  const slow = (): void => {
    setTimeout(host.memory.hold("removeContent"), SLOW_HOST_MS);
  };
  return { host, config, records, slow };
}

const allowing = (): PermissionBroker => {
  const broker = new PermissionBroker();
  broker.setRequester(async () => ({ allowed: true, scope: "once" }) as PermissionResponse);
  return broker;
};

async function publishThrough(runtime: LocalRuntime): Promise<string | null> {
  const session = runtime.createSession();
  for await (const _ of session.send("publish the demo")) {
    // consume
  }
  await session.flushed?.();
  return session.sessionId;
}

const SILENT: SessionStreamListener = {
  output: () => {},
  recovered: () => {},
  linkClosed: () => {},
};

async function worker(config: TentacleConfig, permissions: PermissionBroker) {
  const saver = new SessionSaver(new LogSessionStore(join(root, "sessions")), () => {});
  const runtime = await startWorkerRuntime(config, { permissions, saver, resume: null }, () => {});
  return { runtime, saver };
}

describe("a published page goes offline with its process", () => {
  test("the TUI's quit: offline before the worker is gone", async () => {
    const t = await rig("quit");
    const { runtime } = await worker(t.config, allowing());
    await publishThrough(runtime);
    expect(t.records()).toEqual(["live"]);
    t.slow();
    await runtime.dispose();
    expect(t.records()).toEqual(["expired"]);
  }, 60_000);

  test("a SIGHUP at the TUI: offline before `exit` is called", async () => {
    const t = await rig("signal");
    const permissions = allowing();
    const { runtime, saver } = await worker(t.config, permissions);
    const facade = createHopRuntime({
      initial: runtime,
      startup: { place: { kind: "local" }, daemonInPod: false },
      shared: { permissions, saver },
      build: async () => ({ kind: "failed", notice: "unused" }),
      load: async () => ({ status: "absent" }),
    });
    await publishThrough(runtime);
    expect(t.records()).toEqual(["live"]);
    t.slow();
    const listeners = new Map<string, () => void>();
    let atExit: string[] | undefined;
    let exited: (code: number | undefined) => void = () => {};
    const code = new Promise<number | undefined>((resolve) => {
      exited = resolve;
    });
    const proc: ProcessLike = {
      on: (event, listener) => listeners.set(event, listener),
      off: (event) => listeners.delete(event),
      exit: (status) => {
        atExit = t.records();
        exited(status);
      },
    };
    installTerminalRestore(
      proc,
      () => {},
      "darwin",
      () => facade.appsOffline(3500),
    );
    listeners.get("SIGHUP")?.();
    expect(await code).toBe(129);
    expect(atExit).toEqual(["expired"]);
    await facade.dispose();
  }, 60_000);

  test("`serve` on SIGTERM: offline before the shutdown is done", async () => {
    const t = await rig("serve");
    const daemon = await startDaemon(t.config, { host: "127.0.0.1", port: 0 });
    const permissions = allowing();
    const dial = webSocketChannelFactory(daemon.url, {});
    const client = await createLocalRuntime({
      channel: await dial(),
      disposeTransport: () => {},
      permissions,
      saver: new SessionSaver(new LogSessionStore(join(root, "client")), () => {}),
      cwd: root,
      model: "test",
      resume: null,
    });
    const session = await publishThrough(client);
    expect(t.records()).toEqual(["live"]);
    t.slow();
    const listeners = new Map<string | symbol, () => void>();
    const signals = {
      on: (event: string, listener: () => void) => listeners.set(event, listener),
      off: (event: string) => listeners.delete(event),
      exit: () => {
        throw new Error("a second signal was never sent");
      },
    } as unknown as SignalHost;
    const shutdown = awaitServeShutdown(signals, () => daemon.stop(), "darwin");
    listeners.get("SIGTERM")?.();
    await shutdown.done;
    expect(t.records()).toEqual(["expired"]);
    shutdown.dispose();
    const id = [...t.host.memory.records.keys()][0] ?? "";
    await client.release();

    // A restart publishes nothing by itself; the owner's one tap does, from the
    // bytes this `serve` kept, at the same address.
    const again = await startDaemon(t.config, { host: "127.0.0.1", port: 0 });
    const owner = new RemoteClient(
      await webSocketChannelFactory(again.url, {})(),
      new PermissionBroker(),
    );
    try {
      await owner.initialize();
      const sessionId = session ?? "";
      await owner.attachSession(sessionId, SILENT);
      expect(t.records()).toEqual(["expired"]);
      expect(await owner.republishApp(sessionId, id)).toMatchObject({
        ok: true,
        row: { app: id, state: "up" },
      });
      expect(t.records()).toEqual(["live"]);
    } finally {
      owner.close();
      await again.stop();
    }
    expect(t.records()).toEqual(["expired"]);
  }, 60_000);
});
