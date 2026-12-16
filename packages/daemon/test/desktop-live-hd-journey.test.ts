/**
 * CORE JOURNEY (docs/feat/live-video-hd.md, AGENTS §8): the phone picks «Alta
 * definizione» → the real daemon `Connection` + `SessionHost` → the real desktop
 * toolset → a FAKE HELPER at its real boundary (`stream_start`). The helper must
 * receive `quality:"hd"`, and the phone must read back the quality the helper
 * APPLIED. An old helper that drops the member answers without `quality`, and
 * the phone must read `auto`: the label never claims HD the helper did not apply.
 *
 * Mutations: drop `quality` in `Connection` → the helper never sees it (red);
 * report the REQUESTED quality instead of the helper's reply → the old-helper
 * variant is red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { PermissionBroker } from "@tentacle/core";
import type { ModelProvider, StreamEvent } from "@tentacle/core";
import { KNOWN_UPDATE_TYPES, Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { DesktopLeases, ToolRegistry, createDesktopToolset } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

async function journey(helper: (args: Record<string, unknown>) => unknown) {
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const leases = new DesktopLeases({
    now: () => 10_000,
    arm: async () => {},
    disarm: () => {},
    schedule: () => 1,
    unschedule: () => {},
    labelOf: () => "proj · S",
    onChange: () => {},
  });
  const toolset = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        return op === "stream_start" ? helper(args) : {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => 10_000,
    liveVideo: true,
    changed: () => {},
    watch: () => () => {},
  });
  const action: DesktopAction = { op: "type", window: { app: "Notes", id: "w1", title: "x" } };
  const ctx: DesktopContext = { sessionId: "S", turnId: "t", now: 10_000, neverCapture: [] };
  const lease = await leases.open(decideDesktopAction(null, action, ctx), action, ctx);
  if (lease === null) throw new Error("no lease");

  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    persister,
    desktop: toolset as unknown as DesktopPort,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const agent = new Agent({
        model,
        tools: new ToolRegistry(),
        env: {
          id: "noop",
          exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
          readFile: async () => "",
          writeFile: async () => {},
        },
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const [d, c] = createChannelPair();
  const connection = new Connection(d, host, undefined, {
    principal: { kind: "device", id: "phone" },
  });
  connections.push(connection);
  const phone = new RpcPeer(c, {
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await phone.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
  });
  await phone.request("session/open", { sessionId: "S", create: true });
  const start = (quality?: unknown) =>
    phone.request(Method.DesktopLiveStart, {
      sessionId: "S",
      leaseId: lease.id,
      offer: "v=0 offer",
      ...(quality === undefined ? {} : { quality }),
    }) as Promise<{ ok: boolean; answer?: string; quality?: string }>;
  const started = () => calls.filter((c) => c.op === "stream_start").map((c) => c.args);
  return { start, started, token: lease.token };
}

describe("journey: the phone chooses Alta definizione", () => {
  test("HD reaches the helper, and the phone reads back what the helper applied", async () => {
    const j = await journey((args) => ({ answer: "v=0 answer", quality: args.quality }));
    const result = await j.start("hd");
    expect(result).toMatchObject({ ok: true, answer: "v=0 answer", quality: "hd" });
    expect(j.started()).toEqual([{ token: j.token, offer: "v=0 offer", quality: "hd" }]);
    // Switching back to Automatica is a new start, with no member on the wire.
    const auto = await j.start("auto");
    expect(auto).toMatchObject({ ok: true, quality: "auto" });
    expect(j.started()[1]).toEqual({ token: j.token, offer: "v=0 offer" });
  });

  test("an old helper drops the member: the phone reads `auto`, never a claimed HD", async () => {
    const j = await journey(() => ({ answer: "v=0 answer" }));
    const result = await j.start("hd");
    expect(result).toMatchObject({ ok: true, quality: "auto" });
  });

  test("an unknown quality from a phone is auto end to end", async () => {
    const j = await journey((args) => ({ answer: "v=0 answer", quality: args.quality }));
    const result = await j.start("ultra");
    expect(result).toMatchObject({ ok: true, quality: "auto" });
    expect(j.started()).toEqual([{ token: j.token, offer: "v=0 offer" }]);
  });
});
