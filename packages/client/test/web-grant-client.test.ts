/**
 * `RemoteClient.webGrant / webRevoke / webGrants` (docs/feat/web-grant-pairing.md
 * §4): the `pushRegister` shape — params pass through verbatim, a refusal
 * resolves, an older daemon's `MethodNotFound` rejects, and a link that is down
 * rejects at once with nothing sent.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { JsonRpcErrorCode, Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

const GRANT = {
  browserKey: "k".repeat(43),
  browserPqId: "q".repeat(43),
  label: "Firefox",
  origin: "https://app.tentacle.so",
  sessionId: "s1",
  scope: "chat" as const,
  ttlMs: 28_800_000,
};

/** A raw daemon: answers `initialize`, records every other request, replies `reply(method)`. */
function rawDaemon(reply: (method: string) => Record<string, unknown>) {
  const [d, c] = createChannelPair();
  const seen: { method: string; params: unknown }[] = [];
  d.setOnMessage((data) => {
    const frame = JSON.parse(data) as { id?: number; method?: string; params?: unknown };
    if (frame.id === undefined || frame.method === undefined) return;
    if (frame.method !== "initialize") seen.push({ method: frame.method, params: frame.params });
    const body =
      frame.method === "initialize"
        ? {
            result: {
              protocolVersion: PROTOCOL_VERSION,
              agentCapabilities: { tools: true, permissions: true },
            },
          }
        : reply(frame.method);
    d.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...body }));
  });
  d.setOnClose(() => {});
  return { daemonEnd: d, channel: c, seen };
}

describe("RemoteClient browser grants", () => {
  test("the three methods send their params verbatim and resolve the result", async () => {
    const daemon = rawDaemon((method) =>
      method === Method.DeviceWebGrant
        ? { result: { status: "granted", grantId: "g1", expiresAt: 9 } }
        : method === Method.DeviceWebRevoke
          ? { result: { revoked: true } }
          : { result: { grants: [] } },
    );
    const client = new RemoteClient(daemon.channel, new PermissionBroker());
    expect(await client.webGrant(GRANT)).toEqual({
      status: "granted",
      grantId: "g1",
      expiresAt: 9,
    });
    expect(await client.webRevoke("g1")).toEqual({ revoked: true });
    expect(await client.webGrants()).toEqual({ grants: [] });
    expect(daemon.seen).toEqual([
      { method: "device/web_grant", params: GRANT },
      { method: "device/web_revoke", params: { grantId: "g1" } },
      { method: "device/web_grants", params: {} },
    ]);
    client.close();
  });

  test("a refusal resolves; an older daemon's MethodNotFound rejects", async () => {
    const refusing = rawDaemon(() => ({ result: { status: "refused", reason: "a-new-reason" } }));
    const a = new RemoteClient(refusing.channel, new PermissionBroker());
    expect(await a.webGrant(GRANT)).toEqual({ status: "refused", reason: "a-new-reason" });
    a.close();
    const old = rawDaemon(() => ({
      error: { code: JsonRpcErrorCode.MethodNotFound, message: "no such method" },
    }));
    const b = new RemoteClient(old.channel, new PermissionBroker());
    const code = await b.webGrants().then(
      () => undefined,
      (e: { code?: number }) => e.code,
    );
    expect(code).toBe(JsonRpcErrorCode.MethodNotFound);
    b.close();
  });

  test("link down (reconnecting): all three reject at once, nothing sent", async () => {
    const daemon = rawDaemon(() => ({ result: {} }));
    const client = new RemoteClient(daemon.channel, new PermissionBroker(), undefined, {
      channelFactory: () => new Promise<DuplexChannel>(() => {}),
    });
    await client.initialize();
    daemon.daemonEnd.close();
    await until(() => (client as unknown as { up: boolean }).up === false);
    for (const call of [
      () => client.webGrant(GRANT),
      () => client.webRevoke("g1"),
      () => client.webGrants(),
    ]) {
      await expect(call()).rejects.toThrow("not connected to the daemon");
    }
    expect(daemon.seen).toEqual([]);
    client.close();
  });
});
