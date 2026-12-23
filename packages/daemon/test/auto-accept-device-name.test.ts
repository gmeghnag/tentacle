/**
 * The setter's NAME on an `auto_accept` update (docs/fix/auto-accept-news-device.md):
 * a paired device is named from its registry entry, never from the `host` it
 * declares at `initialize` — the spoof this test kills — and a token peer on
 * this computer is named by the computer, not by its own declaration.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ExecutionEnvironment, PermissionBroker, type StreamEvent } from "@tentacle/core";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";

const SESSION = "auto-accept-setter-name";
const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await tick();
  }
}

const quiet = {
  id: "quiet",
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "done" };
  },
};

function host(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/auto-accept-setter-name",
    sharedAutoAccept: true,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const agent = new Agent({
        model: quiet,
        tools: new ToolRegistry(),
        env: {} as ExecutionEnvironment,
        requestPermission: (r, o) => permissions.request(r, o),
      });
      return { agent, permissions };
    },
  });
}

type Auto = { readonly type: string; readonly mode: string; readonly by?: string };

function lookups(updates: readonly Auto[]) {
  return updates.filter((u) => u.type === "auto_accept");
}

/** One client: a real `Connection` behind `options`, initialized and attached. */
async function dial(
  server: SessionHost,
  options: { readonly principal?: ConnectionPrincipal; readonly peerName?: string },
  clientInfo: { readonly name: string; readonly version: string; readonly host?: string },
) {
  const [daemonSide, clientSide] = createChannelPair();
  new Connection(daemonSide, server, undefined, options);
  const updates: Auto[] = [];
  const peer = new RpcPeer(clientSide, {
    onNotification: (method, params) => {
      if (method === "session/update") {
        updates.push((params as { update: Auto }).update);
      }
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo,
  });
  return { peer, updates };
}

describe("an auto_accept update names the AUTHENTICATED setter", () => {
  test("a device declaring another device's name is still itself (the spoof)", async () => {
    // Mutation: `setterNameOf` returns `declaredHost` for a device (today's
    // rule, `clientInfo.host ?? clientInfo.name`) → this reads «MacBook».
    const server = host();
    const tui = await dial(
      server,
      { peerName: "mac-hostname" },
      {
        name: "tentacle",
        version: "1.0.0",
        host: "mac-hostname",
      },
    );
    await tui.peer.request("session/open", { sessionId: SESSION, create: true });
    const phone = await dial(
      server,
      { principal: { kind: "device", id: "ab".repeat(16), name: "iPhone" } },
      { name: "tentacle-mobile", version: "1.0.0", host: "MacBook" },
    );
    await phone.peer.request("session/open", { sessionId: SESSION });
    await phone.peer.request("session/set_auto_accept", { sessionId: SESSION, mode: "on" });
    await until(() => lookups(tui.updates).length === 1);
    expect(lookups(tui.updates)).toEqual([{ type: "auto_accept", mode: "on", by: "iPhone" }]);

    // OFF is still emitted (every client follows), still named by the device —
    // only its NOTICE is gone, decided in `autoAcceptNotice`.
    await phone.peer.request("session/set_auto_accept", { sessionId: SESSION, mode: "off" });
    await until(() => lookups(tui.updates).length === 2);
    expect(lookups(tui.updates)[1]).toEqual({ type: "auto_accept", mode: "off", by: "iPhone" });
  });

  test("a token peer on this computer is named by the computer, not its declaration", async () => {
    const server = host();
    const tui = await dial(
      server,
      { peerName: "mac-hostname" },
      {
        name: "tentacle",
        version: "1.0.0",
        host: "spoof",
      },
    );
    await tui.peer.request("session/open", { sessionId: SESSION, create: true });
    const other = await dial(
      server,
      { peerName: "mac-hostname" },
      {
        name: "tentacle",
        version: "1.0.0",
        host: "spoof",
      },
    );
    await other.peer.request("session/open", { sessionId: SESSION });
    await other.peer.request("session/set_auto_accept", { sessionId: SESSION, mode: "on" });
    await until(() => lookups(tui.updates).length === 1);
    expect(lookups(tui.updates)[0]?.by).toBe("mac-hostname");
  });

  test("a token peer with no transport name and no declared host names nobody", async () => {
    // Today it was «tentacle» (the program name): a sentence about nothing the
    // person can recognise.
    const server = host();
    const tui = await dial(server, {}, { name: "tentacle", version: "1.0.0" });
    await tui.peer.request("session/open", { sessionId: SESSION, create: true });
    const other = await dial(server, {}, { name: "tentacle", version: "1.0.0" });
    await other.peer.request("session/open", { sessionId: SESSION });
    await other.peer.request("session/set_auto_accept", { sessionId: SESSION, mode: "on" });
    await until(() => lookups(tui.updates).length === 1);
    expect(lookups(tui.updates)).toEqual([{ type: "auto_accept", mode: "on" }]);
  });
});
