/**
 * feat/never-capture-origins, review round 5 finding 1: the two HOSTS hand the
 * helper's `page` fact and the person's sites to the desktop tools. A real
 * `startDaemon` and a real worker thread, a scripted model that asks for the
 * browser window's tree, and the fake helper installed where a real one is. With
 * either line removed from `serve.ts` or `worker.ts` every other test stayed green.
 *
 * Mutations, per host: no `page:` → the ordinary page is refused → red; no
 * `neverCaptureOrigins:` → the person's own site is read → red.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webSocketChannelFactory } from "@tentacle/client";
import { NEVER_PAGE_MESSAGE, OLD_HELPER_PAGE_MESSAGE, PermissionBroker } from "@tentacle/core";
import type { PermissionResponse } from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { type LocalRuntime, createLocalRuntime, startWorkerRuntime } from "../src/local-runtime.ts";
import { startDaemon } from "../src/serve.ts";
import { SessionSaver } from "../src/session-saver.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const ORDINARY = "https://notes.example/page";
/** A site only the PERSON listed: no default covers it. */
const OWN_SITE = "https://bank.example/accounts";

const sse = (events: unknown[]): Response =>
  new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });

let model: ReturnType<typeof Bun.serve>;
let root = "";
/** The installed helper is a `#!/bin/sh` wrapper (win32 wants an `.exe`). */
const onSh = posixOnly("bin");
/** What the tool answered, as the model was told it. */
let told: string[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "desktop-page-"));
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return new Response("not found", { status: 404 });
      const body = (await req.json()) as {
        tools?: unknown;
        messages: { role: string; content?: unknown }[];
      };
      const results = body.messages.filter((m) => m.role === "tool");
      if (body.tools === undefined || results.length > 0) {
        told.push(...results.map((m) => JSON.stringify(m.content)));
        return sse([
          { choices: [{ delta: { content: "done" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
      }
      const call = { name: "desktop_tree", arguments: JSON.stringify({ window: "w-chrome" }) };
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: call }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ]);
    },
  });
});

afterAll(async () => {
  model.stop(true);
  await rm(root, { recursive: true, force: true });
});

let count = 0;
/** A config whose desktop helper is the fake one, showing `env`'s page. */
async function configWith(env: Record<string, string>): Promise<TentacleConfig> {
  count += 1;
  const cwd = join(root, `p${count}`);
  const bin = join(cwd, "config", "desktop", "bin");
  await mkdir(bin, { recursive: true });
  const helper = join(bin, "tentacle-desktop");
  const vars = Object.entries(env).map(([key, value]) => `${key}='${value}'`);
  await writeFile(helper, `#!/bin/sh\n${vars.join(" ")} exec '${process.execPath}' '${FIXTURE}'\n`);
  await chmod(helper, 0o755);
  const base = await loadConfig({
    cwd,
    configDir: join(cwd, "config"),
    scaffold: false,
    env: {
      HOME: cwd,
      TENTACLE_MODEL_API_KEY: "k",
      TENTACLE_MODEL_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      TENTACLE_MODEL: "test",
    },
  });
  return {
    ...base,
    toolsEnabled: { desktop: true },
    desktop: { ...base.desktop, neverCaptureOrigins: ["bank.example"] },
  };
}

type Host = (
  config: TentacleConfig,
  permissions: PermissionBroker,
  saver: SessionSaver,
) => Promise<{ readonly runtime: LocalRuntime; readonly stop: () => Promise<void> }>;

const hosts: Record<string, Host> = {
  worker: async (config, permissions, saver) => {
    const runtime = await startWorkerRuntime(
      config,
      { permissions, saver, resume: null },
      () => {},
    );
    return { runtime, stop: () => runtime.dispose() };
  },
  serve: async (config, permissions, saver) => {
    const daemon = await startDaemon(config, { host: "127.0.0.1", port: 0 });
    const runtime = await createLocalRuntime({
      channel: await webSocketChannelFactory(daemon.url, {})(),
      disposeTransport: () => {},
      permissions,
      saver,
      cwd: config.cwd,
      model: "test",
      resume: null,
    });
    return {
      runtime,
      stop: async () => {
        await runtime.release();
        await daemon.stop();
      },
    };
  },
};

describe("the page rule, through each real host", () => {
  for (const [name, start] of Object.entries(hosts)) {
    /** One turn that looks at the browser window: what the model was told, and the asks. */
    const look = async (env: Record<string, string>) => {
      const config = await configWith(env);
      const asked: string[] = [];
      const broker = new PermissionBroker();
      broker.setRequester(async (req) => {
        asked.push(req.kind ?? "");
        return { allowed: true, scope: "once" } as PermissionResponse;
      });
      const saver = new SessionSaver(
        new LogSessionStore(join(config.configDir, "copies")),
        () => {},
      );
      const { runtime, stop } = await start(config, broker, saver);
      told = [];
      try {
        for await (const _ of runtime.createSession().send("look at my browser")) {
          // consume
        }
      } finally {
        await stop();
      }
      return { told: told.join("\n"), asked };
    };

    onSh(
      `${name}: an ordinary page is read, the person's own site is not`,
      async () => {
        const ordinary = await look({ FAKE_DESKTOP_URL: ORDINARY });
        expect(ordinary.told).toContain("AXSecureTextField");
        expect(ordinary.asked).toEqual(["desktop_action"]);
        const own = await look({ FAKE_DESKTOP_URL: OWN_SITE });
        expect(own.told).toContain(NEVER_PAGE_MESSAGE);
        expect(own.told).not.toContain("AXSecureTextField");
        expect(own.asked).toEqual([]);
      },
      60_000,
    );

    onSh(
      `${name}: a helper that cannot report pages reads no browser`,
      async () => {
        const old = await look({ FAKE_DESKTOP_URL: ORDINARY, FAKE_DESKTOP_NO_PAGE: "1" });
        expect(old.told).toContain(OLD_HELPER_PAGE_MESSAGE);
        expect(old.asked).toEqual([]);
      },
      60_000,
    );
  }
});
