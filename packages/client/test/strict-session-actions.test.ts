/**
 * The STRICT session actions (docs/feat/sessions-swipe.md D5): a person's
 * explicit Archive / Unarchive / Delete rejects while the link is down (nothing
 * sent, nothing queued) and propagates a daemon error — while `closeSession` /
 * `deleteSession` keep their never-reject contract (a quit path relies on it).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ExecutionEnvironment, PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import { DomainErrorCode, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcError, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

function host(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/strict-actions",
    createAgent: () => ({
      agent: new Agent({
        model: {
          id: "unused",
          stream: () => ({
            [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("unused")) }),
          }),
        },
        tools: new ToolRegistry(),
        env: {} as ExecutionEnvironment,
      }),
      permissions: new PermissionBroker(),
    }),
  });
}

/** A raw daemon: answers `initialize`, then refuses everything with `code`. */
function refusing(code: number): DuplexChannel {
  const [d, c] = createChannelPair();
  d.setOnMessage((data) => {
    const frame = JSON.parse(data) as { id?: number; method?: string };
    if (frame.id === undefined) return;
    const body =
      frame.method === "initialize"
        ? {
            result: {
              protocolVersion: PROTOCOL_VERSION,
              agentCapabilities: { tools: true, permissions: true },
            },
          }
        : { error: { code, message: "refused" } };
    d.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...body }));
  });
  return c;
}

describe("strict session actions", () => {
  test("S1 link down: archive / unarchive / remove reject at once and send NOTHING", async () => {
    // Mutation: route `archiveSession` / `removeSession` through the non-strict
    // `endSession` (strict = false) → they resolve instead of rejecting.
    const [d, c] = createChannelPair();
    new Connection(d, host());
    const sent: string[] = [];
    let down = false;
    const tapped: DuplexChannel = {
      send: (data) => {
        sent.push(data);
        c.send(data);
      },
      close: () => c.close(),
      setOnMessage: (h) => c.setOnMessage(h),
      sendBytes: (b) => c.sendBytes(b),
      setOnBytes: (h) => c.setOnBytes(h),
      setOnClose: (h) =>
        c.setOnClose(() => {
          h();
          down = true;
        }),
    };
    const client = new RemoteClient(tapped, new PermissionBroker(), undefined, {
      channelFactory: () => new Promise<DuplexChannel>(() => {}),
    });
    await client.initialize();
    const sessionId = await client.openSession("/tmp/strict-actions");
    d.close();
    await until(() => down);
    const before = sent.length;
    await expect(client.archiveSession(sessionId)).rejects.toThrow("not connected to the daemon");
    await expect(client.unarchiveSession(sessionId)).rejects.toThrow("not connected to the daemon");
    await expect(client.removeSession(sessionId)).rejects.toThrow("not connected to the daemon");
    expect(sent.length).toBe(before);
    // The lenient pair keeps its contract: resolves, never rejects.
    expect(await client.closeSession(sessionId)).toBe(false);
    await client.deleteSession(sessionId);
    client.close();
  });

  test("S2 a daemon refusal propagates (strict) — and is swallowed by close/delete", async () => {
    // Mutation: drop `strict ||` from `endSession`'s error branch → archive / remove resolve.
    const client = new RemoteClient(refusing(DomainErrorCode.Unauthorized), new PermissionBroker());
    await client.initialize();
    for (const call of [
      () => client.archiveSession("s1"),
      () => client.unarchiveSession("s1"),
      () => client.removeSession("s1"),
    ]) {
      const error = await call().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RpcError);
      expect((error as RpcError).code).toBe(DomainErrorCode.Unauthorized);
    }
    expect(await client.closeSession("s1")).toBe(false);
    await client.deleteSession("s1");
    client.close();
  });

  test("S3 connected: archive answers the daemon's `closed`; no archive here → UnknownSession", async () => {
    const [d, c] = createChannelPair();
    const daemon = host();
    new Connection(d, daemon);
    const client = new RemoteClient(c, new PermissionBroker());
    await client.initialize();
    const sessionId = await client.openSession("/tmp/strict-actions");
    expect(await client.archiveSession(sessionId)).toBe(true);
    expect(daemon.get(sessionId)).toBeUndefined();
    // Idempotent: a second archive is a success that closed nothing.
    expect(await client.archiveSession(sessionId)).toBe(false);
    // An in-memory host keeps no archive (F16).
    const error = await client.unarchiveSession(sessionId).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as RpcError).code).toBe(DomainErrorCode.UnknownSession);
    client.close();
  });
});
