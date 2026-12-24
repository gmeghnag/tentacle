/**
 * docs/feat/protocol-n-minus-1.md D3 / T8: `RpcPeer`'s codec hook at the five
 * validated points, in both roles. A fake step renames `hooks/trust`'s `folder`
 * (old: `dir`) and its result's `trusted` (old: `ok`): the daemon → client
 * request goes out in the old shape and its answer comes back in ours, and a
 * newer client reads an older daemon's request the same way. Plus: a refused
 * outbound request sends nothing; an outbound notification the codec refuses
 * closes the link (never a silent drop); `initialize` is never translated; a
 * native link (no codec) is byte-identical.
 */
import { describe, expect, test } from "bun:test";
import {
  JSONRPC_VERSION,
  type WireCodec,
  type WireStep,
  codecFor,
  refusal,
} from "@tentacle/protocol";
import { createChannelPair } from "../src/channel.ts";
import { RpcPeer } from "../src/peer.ts";

type Any = Record<string, unknown>;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));

const renameTrust: WireStep = {
  slug: "rename-trust",
  methods: new Set(["hooks/trust"]),
  updates: new Set(["agent_message_chunk"]),
  upParams: (method, params) => {
    const { dir, ...rest } = params as Any;
    return { method, params: { ...rest, folder: dir } };
  },
  downParams: (method, params) => {
    const { folder, ...rest } = params as Any;
    return { method, params: { ...rest, dir: folder } };
  },
  upResult: (_m, result) => ({ trusted: (result as { ok: boolean }).ok }),
  downResult: (_m, result) => ({ ok: (result as { trusted: boolean }).trusted }),
  downUpdate: () => refusal(-32603, "this peer cannot show it"),
};
const CURRENT = 50;
const codec = (): WireCodec => {
  const c = codecFor(
    CURRENT - 1,
    {},
    { steps: { [CURRENT]: renameTrust }, min: 1, current: CURRENT },
  );
  if (c === undefined) throw new Error("no codec");
  return c;
};
const TRUST = {
  sessionId: "S",
  folder: "/repo",
  hash: "h",
  files: [],
  hooks: [{ event: "pre_tool", command: "true" }],
  canAllow: true,
};

/** A raw end that records frames and answers requests with `answer`. */
function raw(answer: (frame: Any) => unknown) {
  const [mine, theirs] = createChannelPair();
  const frames: Any[] = [];
  theirs.setOnMessage((data) => {
    const frame = JSON.parse(data) as Any;
    frames.push(frame);
    if (frame.method !== undefined && frame.id !== undefined) {
      theirs.send(
        JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: frame.id, result: answer(frame) }),
      );
    }
  });
  return { channel: mine, frames, send: (frame: Any) => theirs.send(JSON.stringify(frame)) };
}

describe("T8: the codec on daemon → client requests", () => {
  test("daemon role: hooks/trust goes out OLD (`dir`), its old answer (`ok`) comes back as ours", async () => {
    // Mutation: skip `outRequest` in `request` → the wire carries `folder` (red).
    const end = raw(() => ({ ok: true }));
    const daemon = new RpcPeer(end.channel, { codec: codec() });
    const result = await daemon.request("hooks/trust", TRUST);
    expect(result).toEqual({ trusted: true });
    expect(end.frames[0]?.method).toBe("hooks/trust");
    expect((end.frames[0]?.params as Any).dir).toBe("/repo");
    expect((end.frames[0]?.params as Any).folder).toBeUndefined();
  });

  test("client role: an older daemon's hooks/trust is read as ours, our answer goes back old", async () => {
    // Mutation: skip `inRequest` in `handleRequest` → InvalidParams (no `folder`) (red).
    const end = raw(() => null);
    const seen: unknown[] = [];
    new RpcPeer(end.channel, {
      codec: codec(),
      onRequest: (_m, params) => {
        seen.push(params);
        return { trusted: false };
      },
    });
    const { folder: _f, ...rest } = TRUST;
    end.send({
      jsonrpc: JSONRPC_VERSION,
      id: 7,
      method: "hooks/trust",
      params: { ...rest, dir: "/r" },
    });
    await tick();
    expect(seen).toEqual([{ ...TRUST, folder: "/r" }]);
    expect(end.frames.find((f) => f.id === 7)?.result).toEqual({ ok: false });
  });

  test("a native link (no codec) is untouched", async () => {
    const end = raw(() => ({ trusted: true }));
    const daemon = new RpcPeer(end.channel);
    expect(await daemon.request("hooks/trust", TRUST)).toEqual({ trusted: true });
    expect(end.frames[0]?.params).toEqual(TRUST);
  });
});

describe("the hook's other edges", () => {
  test("a refused outbound request sends no frame", async () => {
    const end = raw(() => null);
    const peer = new RpcPeer(end.channel, { codec: codecFor(44) });
    await expect(peer.request("session/hold", { sessionId: "S", on: true })).rejects.toMatchObject({
      data: { reason: "same_build_only" },
    });
    await tick();
    expect(end.frames).toEqual([]);
  });

  test("an outbound notification the codec refuses closes the link and is reported", async () => {
    const end = raw(() => null);
    const errors: string[] = [];
    const peer = new RpcPeer(end.channel, {
      codec: codec(),
      onError: (e) => errors.push(e.message),
    });
    peer.notify("session/update", {
      sessionId: "S",
      seq: 1,
      update: { type: "agent_message_chunk" },
    });
    await tick();
    expect(end.frames).toEqual([]);
    expect(peer.isClosed).toBe(true);
    expect(errors[0]).toContain("connection closed");
  });

  test("initialize is never translated, either way", async () => {
    const translating: WireStep = {
      ...renameTrust,
      methods: new Set(["initialize"]),
      upParams: () => refusal(-32603, "must not run"),
      downParams: () => refusal(-32603, "must not run"),
    };
    const c = codecFor(
      CURRENT - 1,
      {},
      { steps: { [CURRENT]: translating }, min: 1, current: CURRENT },
    );
    const end = raw(() => ({ protocolVersion: 1, agentCapabilities: {} }));
    const peer = new RpcPeer(end.channel, { codec: c });
    await expect(
      peer.request("initialize", { protocolVersion: 1, clientCapabilities: {} }),
    ).resolves.toBeDefined();
  });
});
