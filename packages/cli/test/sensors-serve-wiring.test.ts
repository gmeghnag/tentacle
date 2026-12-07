/**
 * `serve`'s PRODUCTION wiring (docs/feat/mobile-sensors-tools.md T6, fix round 1
 * finding 4): the daemon's ONE sensor window reaches the agent its sessions get.
 * The T6 test calls `createServeAgent` directly, so the call site inside
 * `startDaemon` was untested: dropping its `sensors` argument left every test
 * green. Mutation: remove `sensors` from `serve.ts`'s `createServeAgent` call →
 * `session/tools` lists neither sensor tool → red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteClient, connectWebSocket } from "@tentacle/client";
import { loadConfig } from "@tentacle/config";
import { PermissionBroker } from "@tentacle/core";
import { SENSOR_TOOL_NAMES } from "@tentacle/tools";
import { startDaemon } from "../src/serve.ts";

const dirs: string[] = [];
const stops: { stop(): unknown }[] = [];

afterEach(async () => {
  for (const s of stops.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("sensors T6: `serve`'s own agent factory passes the daemon's window", () => {
  test("a session this daemon would create now has the sensor tools, OFF", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sensors-serve-wiring-"));
    dirs.push(dir);
    const config = await loadConfig({
      configDir: join(dir, "config"),
      cwd: dir,
      scaffold: false,
      env: { HOME: dir, TENTACLE_MODEL_API_KEY: "k" },
    });
    const server = await startDaemon(config, {
      host: "127.0.0.1",
      port: 0,
      relay: { noRelay: true },
    });
    stops.push(server);
    const channel = await connectWebSocket(`ws://127.0.0.1:${server.port}`);
    const laptop = new RemoteClient(channel, new PermissionBroker());
    stops.push({ stop: () => laptop.close() });
    await laptop.initialize();
    // No session id: the throwaway agent `createAgent` builds for exactly this
    // question — the same factory a real session gets.
    const listed = await laptop.sessionTools();
    const sensors = listed.tools.filter((tool) => SENSOR_TOOL_NAMES.includes(tool.name));
    expect(sensors.map((tool) => tool.name).sort()).toEqual([...SENSOR_TOOL_NAMES].sort());
    for (const tool of sensors) {
      expect(tool.group).toBe("sensors");
      // Registered, and OFF by default (owner Q6).
      expect(tool.disabled).toBe(true);
    }
  });
});
