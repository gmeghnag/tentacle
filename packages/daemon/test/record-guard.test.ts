/**
 * docs/feat/decision-guard.md R5.1 (owner choice A): the laptop hands each
 * guard verdict to its OWN worker, which logs it like its `apps` record, tied to
 * the call it decided. Only the worker shape records it; a `serve` (it guards
 * and logs its own) and a pod (the trust bit off) refuse, and log nothing.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ExecutionEnvironment, type ModelProvider, PermissionBroker } from "@tentacle/core";
import { KNOWN_UPDATE_TYPES, type LogResult, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

const model: ModelProvider = {
  id: "m",
  async *stream() {
    yield { type: "done" };
  },
};

const ENTRY = {
  turnId: "t1",
  callId: "c-7",
  kind: "tool",
  tool: "shell",
  verdict: "block",
  cause: "timeout",
  latencyMs: 2001,
  endpoint: "0123456789ab",
} as const;

async function connect(shape: "worker" | "serve" | "pod") {
  const host = new SessionHost({
    defaultCwd: "/tmp/record-guard",
    ...(shape !== "pod" ? { sharedAutoAccept: true } : {}),
    ...(shape === "serve" ? { answersAutoAccept: true } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const agent = new Agent({
        model,
        tools: new ToolRegistry(),
        env: {} as ExecutionEnvironment,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const [d, c] = createChannelPair();
  connections.push(new Connection(d, host));
  const client = new RpcPeer(c, {
    onNotification: () => {},
    onRequest: async (method) => {
      throw new Error(`unexpected ${method}`);
    },
  });
  await client.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
  });
  await client.request("session/open", { sessionId: "S", create: true });
  const guards = () =>
    (host.get("S")?.logRead() as LogResult).entries.filter((e) => e.type === "guard");
  return { client, guards };
}

describe("session/record_guard", () => {
  test("the worker logs the verdict as a non-critical `guard` entry, tied to its call", async () => {
    // Mutation: drop `this.log.guard(entry)` → no entry (red).
    const w = await connect("worker");
    expect(
      await w.client.request("session/record_guard", { sessionId: "S", entry: ENTRY }),
    ).toEqual({});
    expect(w.guards()).toEqual([
      expect.objectContaining({ type: "guard", critical: false, ...ENTRY }),
    ]);
  });

  test("a `serve` and a pod refuse it and log nothing", async () => {
    // Mutation: drop the shape check in `Connection` → logged (red).
    for (const shape of ["serve", "pod"] as const) {
      const h = await connect(shape);
      await expect(
        h.client.request("session/record_guard", { sessionId: "S", entry: ENTRY }),
      ).rejects.toThrow(/does not record/);
      expect(h.guards()).toEqual([]);
    }
  });

  test("an entry the schema refuses (an endpoint that is not a 12-hex hash) is InvalidParams", async () => {
    const w = await connect("worker");
    await expect(
      w.client.request("session/record_guard", {
        sessionId: "S",
        entry: { ...ENTRY, endpoint: "https://gpu.example/v1" },
      }),
    ).rejects.toThrow();
    expect(w.guards()).toEqual([]);
  });
});
