/**
 * The `/model` picker's lists through the REAL worker host + `createLocalRuntime`
 * (docs/fix/model-picker-list.md): `session.models({ wait: true })` must reach the
 * daemon, so each provider's group is filled (or `unreachable` after the 2 s
 * bound) in that one answer. The controller wrapper once dropped `wait`.
 * Fake loopback servers only.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionBroker } from "@tentacle/core";
import { Connection, LogSessionStore } from "@tentacle/daemon";
import { createChannelPair } from "@tentacle/transport";
import { App } from "@tentacle/tui";
import { render } from "ink-testing-library";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { WORKER_TRUST, createLocalRuntime } from "../src/local-runtime.ts";
import { SessionSaver } from "../src/session-saver.ts";
import { workerSessionHost } from "../src/worker.ts";

let dir: string;
let config: TentacleConfig;
let fast: ReturnType<typeof Bun.serve>;
let hung: ReturnType<typeof Bun.serve>;
const saved = process.env.TENTACLE_CONFIG_DIR;

beforeAll(async () => {
  fast = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) =>
      new URL(req.url).pathname.endsWith("/models")
        ? Response.json({ data: [{ id: "disc-one" }, { id: "disc-two" }] })
        : new Response("no", { status: 404 }),
  });
  hung = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Promise<Response>(() => {}),
  });
  dir = await mkdtemp(join(tmpdir(), "model-picker-list-"));
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
  await mkdir(process.env.TENTACLE_CONFIG_DIR, { recursive: true });
  await writeFile(
    join(process.env.TENTACLE_CONFIG_DIR, "config.jsonc"),
    JSON.stringify({
      model: "al",
      providers: {
        quick: {
          provider: "openai",
          baseURL: `http://127.0.0.1:${fast.port}/v1`,
          models: { al: { id: "alias-id" } },
        },
        stuck: {
          provider: "openai",
          baseURL: `http://127.0.0.1:${hung.port}/v1`,
          models: { st: { id: "stuck-id" } },
        },
      },
      profiles: { p: { model: "al" } },
    }),
  );
  config = await loadConfig({ cwd: dir, otherProviderKeys: true });
});

afterAll(async () => {
  fast.stop(true);
  hung.stop(true);
  if (saved === undefined) Reflect.deleteProperty(process.env, "TENTACLE_CONFIG_DIR");
  else process.env.TENTACLE_CONFIG_DIR = saved;
  await rm(dir, { recursive: true, force: true });
});

async function runtime() {
  // A fresh config object per runtime: the discovery cache is keyed by it, so
  // one test's answers never warm another's.
  const fresh = await loadConfig({ cwd: dir, otherProviderKeys: true });
  const host = workerSessionHost(fresh, { version: "test" });
  const [daemonCh, clientCh] = createChannelPair();
  new Connection(daemonCh, host);
  return createLocalRuntime({
    channel: clientCh,
    disposeTransport: () => {},
    permissions: new PermissionBroker(),
    saver: new SessionSaver(new LogSessionStore(join(dir, "store")), () => {}),
    cwd: dir,
    model: "al",
    resume: null,
    sessionId: "S",
    ...WORKER_TRUST,
  } as never);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string | undefined): string => (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function untilFrame(
  app: { lastFrame(): string | undefined },
  pred: (frame: string) => boolean,
  ms = 6000,
): Promise<string> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const frame = strip(app.lastFrame());
    if (pred(frame)) return frame;
    await delay(20);
  }
  throw new Error(`timed out; last frame:\n${strip(app.lastFrame())}`);
}

describe("the real TUI over the worker", () => {
  test("/model fills the servers' ids with no further key, and a filter finds one", async () => {
    const rt = await runtime();
    const app = render(
      <App createSession={() => rt.createSession()} model="al" cwd="/tmp/work" columns={100} />,
    );
    await delay(100);
    app.stdin.write("/model");
    await delay(60);
    app.stdin.write("\r");
    // No key after Enter: the discovered ids and the hung server's verdict appear.
    const frame = await untilFrame(
      app,
      (f) => f.includes("disc-one") && f.includes("not reachable"),
    );
    expect(frame).not.toContain("asking");
    expect(frame).not.toContain("127.0.0.1");
    app.stdin.write("disc-two");
    await untilFrame(app, (f) => f.includes("disc-two") && !f.includes("disc-one"));
    app.unmount();
  }, 15_000);

  test("/model <discovered id> is resolved against the lists, not sent as a bare word", async () => {
    const rt = await runtime();
    const app = render(
      <App createSession={() => rt.createSession()} model="al" cwd="/tmp/work" columns={100} />,
    );
    await delay(100);
    app.stdin.write("/model disc-one");
    await delay(60);
    app.stdin.write("\r");
    // The pick switches the session: the notice names the model now in use.
    const frame = await untilFrame(app, (f) => f.includes("al → disc-one"));
    expect(frame).toContain("disc-one");
    expect(frame).not.toMatch(/not (found|known)|unknown/i);
    app.unmount();
  }, 15_000);
});

describe("session.models through the worker wrapper", () => {
  test("wait:true reaches the daemon: ok ids, unreachable within the bound", async () => {
    const rt = await runtime();
    const session = rt.createSession();
    const started = Date.now();
    const result = await session.models({ wait: true });
    const group = (name: string) => result.groups?.find((g) => g.provider === name);
    expect(group("quick")?.state).toBe("ok");
    expect(group("quick")?.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(["disc-one", "disc-two"]),
    );
    expect(group("stuck")?.state).toBe("unreachable");
    expect(Date.now() - started).toBeLessThan(4000);
  }, 10_000);

  test("no wait answers at once from the cache (the opening answer)", async () => {
    const rt = await runtime();
    const started = Date.now();
    const result = await rt.createSession().models();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.groups?.find((g) => g.provider === "stuck")?.state).not.toBe("ok");
  });
});
