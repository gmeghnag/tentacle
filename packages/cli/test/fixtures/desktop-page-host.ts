/**
 * One turn through a REAL host (the worker thread, or a `startDaemon`), for
 * `desktop-page-hosts.test.ts`. Imported for the desktop rows; run as a CHILD for the
 * browser ones (`<host> <config as JSON>` → the asks, as JSON): whether the browser
 * tools are offered is read from the home, and only a child's `homedir()` is the one
 * its `HOME` names. In a test process it is the developer's own.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { webSocketChannelFactory } from "@tentacle/client";
import { PermissionBroker, type PermissionResponse } from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import type { TentacleConfig } from "../../src/config.ts";
import {
  type LocalRuntime,
  createLocalRuntime,
  startWorkerRuntime,
} from "../../src/local-runtime.ts";
import { startDaemon } from "../../src/serve.ts";
import { SessionSaver } from "../../src/session-saver.ts";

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

export const HOSTS = Object.keys(hosts);

/** One message to a fresh session; every ask is allowed. Returns the asks' kinds. */
export async function oneTurn(name: string, config: TentacleConfig): Promise<string[]> {
  const start = hosts[name];
  if (start === undefined) throw new Error(`no such host: ${name}`);
  const asked: string[] = [];
  const broker = new PermissionBroker();
  broker.setRequester(async (req) => {
    asked.push(req.kind ?? "");
    return { allowed: true, scope: "once" } as PermissionResponse;
  });
  const saver = new SessionSaver(new LogSessionStore(join(config.configDir, "copies")), () => {});
  const { runtime, stop } = await start(config, broker, saver);
  try {
    for await (const _ of runtime.createSession().send("look at my browser")) {
      // consume
    }
  } finally {
    await stop();
  }
  return asked;
}

if (import.meta.main) {
  const [name = "", config = ""] = process.argv.slice(2);
  if (homedir() !== process.env.HOME) throw new Error("this child has no home of its own");
  const asked = await oneTurn(name, JSON.parse(config) as TentacleConfig);
  process.stdout.write(`${JSON.stringify({ asked })}\n`, () => process.exit(0));
}
