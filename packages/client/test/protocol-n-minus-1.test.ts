/**
 * docs/feat/protocol-n-minus-1.md — the client side (D7). J2: a 45
 * `RemoteClient` with `acceptOlderDaemon` against a daemon one version back
 * (the REAL 0.16 `RpcPeer`, so every frame it receives is validated as 44):
 * the retry is on the same socket, auto-accept round-trips through the mirror,
 * `guarded` is not offered; then the link drops with a keyed prompt in flight and
 * the next daemon is native — every frame from then on is 45, the re-sent
 * prompt included. T5c: below N the client refuses the same-build paths with no
 * frame sent, and without the bit (the default, `createLocalRuntime`) a
 * `VersionMismatch{44}` is not retried.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { DomainErrorCode, MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from "@tentacle/protocol";
import { type DuplexChannel, RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import type { LocalRuntimeDeps } from "../../cli/src/local-runtime.ts";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

type Any = Record<string, unknown>;
type Handler = (method: string, params: unknown) => unknown;

// The 0.16 peer and its error class (vendored; computed paths, never typechecked).
const V = "../../daemon/test/compat/v0.16.0/packages/transport/src";
const { RpcPeer: RpcPeer016 } = (await import(`${V}/peer.ts`)) as {
  RpcPeer: new (
    channel: DuplexChannel,
    opts: { onRequest: Handler; onNotification?: Handler },
  ) => { notify(method: string, params: unknown): void; close(): void };
};
const { RpcError: RpcError016 } = (await import(`${V}/errors.ts`)) as {
  RpcError: new (code: number, message: string, data?: unknown) => Error;
};

const clients: RemoteClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});

const SESSION = "S";
const openResult = (autoAccept: unknown) => ({
  sessionId: SESSION,
  epoch: "e1",
  created: false,
  resync: false,
  messages: [],
  times: [],
  since: { epoch: "e1", seq: 0 },
  title: { text: "(empty)", source: "auto" },
  queued: { entries: [], returned: [] },
  subagents: [],
  jobs: [],
  autoAccept,
});

/** A daemon at protocol 44, on the real 0.16 peer: it validates every frame as 44. */
function daemon44(frames: Any[]) {
  const [daemonSide, clientSide] = createChannelPair();
  let seq = 0;
  const peer: { notify(m: string, p: unknown): void; close(): void } = new RpcPeer016(daemonSide, {
    onRequest: (method, params) => {
      frames.push({ method, params });
      const p = params as Any;
      if (method === "initialize") {
        if (p.protocolVersion !== 44) {
          throw new RpcError016(DomainErrorCode.VersionMismatch, "protocol version mismatch", {
            client: { protocol: p.protocolVersion },
            daemon: { protocol: 44 },
            update: "daemon",
          });
        }
        return { protocolVersion: 44, agentCapabilities: { tools: true, permissions: true } };
      }
      if (method === "session/open") return openResult(false);
      if (method === "session/set_auto_accept") {
        peer.notify("session/update", {
          sessionId: SESSION,
          seq: ++seq,
          update: { type: "auto_accept", on: p.on },
        });
        return { on: p.on };
      }
      if (method === "session/prompt") return new Promise(() => {}); // in flight
      if (method === "session/snapshot") return { messages: [], since: { epoch: "e1", seq: 0 } };
      throw new RpcError016(-32601, `unknown method: ${method}`);
    },
  });
  return { channel: clientSide, close: () => peer.close() };
}

/** A native daemon (today's peer, today's schemas). */
function daemon45(frames: Any[]) {
  const [daemonSide, clientSide] = createChannelPair();
  new RpcPeer(daemonSide, {
    onRequest: (method, params) => {
      frames.push({ method, params });
      if (method === "initialize") {
        return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} };
      }
      if (method === "session/open") return openResult("off");
      if (method === "session/set_auto_accept") return { mode: (params as Any).mode };
      if (method === "session/prompt") return { stopReason: "end_turn" };
      if (method === "session/snapshot") return { messages: [], since: { epoch: "e1", seq: 0 } };
      throw new RpcError(-32601, `unknown method: ${method}`);
    },
  });
  return clientSide;
}

function client(first: DuplexChannel, factory: () => Promise<DuplexChannel>, older = true) {
  const c = new RemoteClient(first, new PermissionBroker(), undefined, {
    channelFactory: factory,
    random: () => 0,
    sharedAutoAccept: true,
    ...(older ? { acceptOlderDaemon: true } : {}),
  });
  clients.push(c);
  return c;
}

describe("J2: a 45 client on a 44 daemon, then on a native one", () => {
  test("retry on the same socket, the mirror both ways, then a reconnect renegotiates", async () => {
    const old: Any[] = [];
    const native: Any[] = [];
    const first = daemon44(old);
    let dials = 0;
    const factory = async () => (++dials === 1 ? daemon45(native) : daemon45(native));
    const c = client(first.channel, factory);

    // 1. The retry: two initialize frames on the SAME (first) socket, 45 then 44.
    // Mutation: drop the retry (`acceptOlderDaemon` ignored) → initialize rejects (red).
    const init = await c.initialize();
    expect(init.protocolVersion).toBe(44);
    expect(
      old.filter((f) => f.method === "initialize").map((f) => (f.params as Any).protocolVersion),
    ).toEqual([PROTOCOL_VERSION, 44]);

    // 2. Auto-accept through the mirror: `{mode}` goes out as `{on}`, `{on}` reads as a mode.
    const session = c.newSession(undefined, SESSION, undefined, { attach: {} });
    await session.open();
    expect(session.autoAccept.current()).toBe("off");
    expect(session.hostGuards()).toBe(false); // `guarded` is not offered
    await session.autoAccept.set("on");
    expect(old.find((f) => f.method === "session/set_auto_accept")?.params).toEqual({
      sessionId: SESSION,
      on: true,
    });
    await until(() => session.autoAccept.current() === "on");
    // `guarded` to a 44 daemon is refused locally, never downgraded, nothing sent.
    const sent = old.length;
    await expect(session.autoAccept.set("guarded")).rejects.toMatchObject({ code: -32602 });
    expect(old.length).toBe(sent);

    // 3. A keyed prompt in flight, the link drops, the next daemon is native.
    const turn = c.prompt(SESSION, "T1", "hello").catch(() => {});
    await until(() => old.some((f) => f.method === "session/prompt"));
    first.close();
    await until(() => native.some((f) => f.method === "session/prompt"), 5000);
    await turn;
    // The re-sent prompt is the same keyed command; the new link spoke 45 natively.
    const resent = native.find((f) => f.method === "session/prompt")?.params as Any;
    expect(resent.turnId).toBe("T1");
    expect(native.find((f) => f.method === "initialize")?.params).toMatchObject({
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(native.filter((f) => f.method === "initialize")).toHaveLength(1);
    // A later command goes out in 45 shape: the old link's codec did not survive.
    await session.autoAccept.set("off");
    // (The refused `guarded` stayed the 45 link's pending decision and is re-sent
    // to the native daemon, which validates it itself — in 45 shape too.)
    const sets = native.filter((f) => f.method === "session/set_auto_accept");
    expect(sets.every((f) => typeof (f.params as Any).mode === "string")).toBe(true);
    expect(sets.at(-1)?.params).toEqual({
      sessionId: SESSION,
      mode: "off",
    });
  });
});

describe("T5c: the client side of the window", () => {
  test("below N, adopt / release / hold / record_guard are refused with NO frame sent", async () => {
    // Mutation: drop the step's `downParams` refusals → the frames reach the 44 daemon (red).
    const old: Any[] = [];
    const first = daemon44(old);
    const c = client(first.channel, async () => daemon44(old).channel);
    await c.initialize();
    const before = old.length;
    await expect(c.holdSession(SESSION, true)).rejects.toMatchObject({
      code: DomainErrorCode.ProtocolSkew,
      data: { reason: "same_build_only" },
    });
    await expect(c.adoptSession("A")).rejects.toMatchObject({ code: DomainErrorCode.ProtocolSkew });
    await expect(c.releaseSession(SESSION)).rejects.toMatchObject({
      code: DomainErrorCode.ReleaseRefused,
      data: { reason: "protocol_skew" },
    });
    expect(old.slice(before).map((f) => f.method)).toEqual([]);
  });

  test("without the bit (the default) a VersionMismatch{44} is NOT retried", async () => {
    // Mutation: default `acceptOlderDaemon` to on → it retries and connects (red).
    const old: Any[] = [];
    const first = daemon44(old);
    const c = client(first.channel, async () => daemon44(old).channel, false);
    await expect(c.initialize()).rejects.toMatchObject({ code: DomainErrorCode.VersionMismatch });
    expect(old.filter((f) => f.method === "initialize")).toHaveLength(1);
  });

  test("a daemon below the client's own window is not retried either", async () => {
    const [daemonSide, clientSide] = createChannelPair();
    const frames: Any[] = [];
    new RpcPeer(daemonSide, {
      onRequest: (method, params) => {
        frames.push({ method, params });
        throw new RpcError(DomainErrorCode.VersionMismatch, "mismatch", {
          client: { protocol: PROTOCOL_VERSION },
          daemon: { protocol: MIN_PROTOCOL_VERSION - 1 },
          update: "daemon",
        });
      },
    });
    const c = client(clientSide, async () => clientSide);
    await expect(c.initialize()).rejects.toMatchObject({ code: DomainErrorCode.VersionMismatch });
    expect(frames).toHaveLength(1);
  });

  test("createLocalRuntime cannot be given the bit (worker, pods, hop, ACP)", () => {
    // Type-level: `acceptOlderDaemon` is not a key of its options.
    type Has = "acceptOlderDaemon" extends keyof LocalRuntimeDeps ? true : false;
    const has: Has = false;
    expect(has).toBe(false);
  });
});
