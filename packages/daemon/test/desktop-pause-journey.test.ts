/**
 * feat/desktop-person-pause — the core journeys (AGENTS §8), end to end: the
 * real daemon `Connection` + `SessionHost` + agent loop, the real desktop
 * toolset and lease store over a FAKE helper backend, the phone faked at its
 * real `initialize` capabilities over its real channel.
 *
 * J1: tentacle acts on Notes under auto-accept; the person moves the mouse on
 *     the computer → the phone sees `paused`, the turn waits → the phone taps
 *     Resume → the call returns «re-observe», the next action runs with no ask.
 * J2: same start, no answer → after the cap the phone sees
 *     `ended: "pause-timeout"` and the next action ASKS (the single broker).
 *
 * Mutation: `PERSON_STOPS` without "pause-timeout" → J2's next action is lent
 * with no ask → red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ModelProvider,
  PAUSE_CAP_MS,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  Method,
  PROTOCOL_VERSION,
} from "@tentacle/protocol";
import {
  DesktopHelperError,
  DesktopLeases,
  ToolRegistry,
  createDesktopToolset,
} from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

const WINDOW = {
  id: "w1",
  app: "Notes",
  title: "Scratch",
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: true,
  minimized: false,
};

async function journey() {
  const ops: { op: string; args: Record<string, unknown> }[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  let n = 0;
  const leases = new DesktopLeases({
    now: () => 10_000,
    arm: async () => {},
    disarm: () => {},
    token: () => `tok-${++n}`,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    unschedule: (handle) => {
      (handle as { live: boolean }).live = false;
    },
    labelOf: () => "proj · S",
    onChange: (sessionId) => {
      for (const listener of listeners) listener(sessionId);
    },
    pause: { show: () => {}, clear: () => {} },
  });
  /** The person's hand on the mouse, the FIRST time tentacle types. */
  let personMoves = true;
  const toolset = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        ops.push({ op, args });
        if (op === "windows") return { windows: [WINDOW], displays: [] };
        if (op === "input" && personMoves) {
          personMoves = false;
          toolset.onHelperEvent({
            event: "stopped",
            token: String(args.token),
            reason: "user-input",
            input: "pointer",
          });
          throw new DesktopHelperError("stopped", "");
        }
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => 10_000,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  // The person allowed Notes earlier in this session (auto-accept's grant).
  leases.remember("S", "app", "Notes");

  const seen: string[] = [];
  let call = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      seen.push(JSON.stringify(request.messages.at(-1) ?? null));
      const text = ["one", "two"][call];
      call += 1;
      if (text !== undefined) {
        yield {
          type: "tool_call",
          toolCall: {
            id: `c${call}`,
            name: "desktop_type",
            arguments: JSON.stringify({ window: "w1", text }),
          },
        };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    persister,
    desktop: toolset as unknown as DesktopPort,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      for (const tool of toolset.tools({
        maxEdge: 1568,
        maxImageBytes: 5_000_000,
        // The SINGLE broker: an ask goes to the phone.
        ask: (req, options) => permissions.request(req, options),
        auto: () => true,
      })) {
        tools.register(tool);
      }
      const agent = new Agent({
        model,
        tools,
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
  const updates: KnownSessionUpdateParams[] = [];
  const phone = new RpcPeer(c, {
    onNotification: (method, params) => {
      if (method === "session/update") updates.push(params as KnownSessionUpdateParams);
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await phone.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
  });
  await phone.request("session/open", { sessionId: "S", create: true });
  const leaseFrames = () =>
    updates.flatMap((u) => (u.update.type === "desktop_lease" ? [u.update] : []));
  const asks = () => updates.filter((u) => u.update.type === "permission_request");
  const inputs = () => ops.filter((o) => o.op === "input");
  const pausedFrame = () => leaseFrames().find((f) => f.paused !== undefined)?.paused;
  return { phone, updates, leaseFrames, asks, inputs, pausedFrame, timers, seen, leases };
}

describe("journey J1: the person moves the mouse, then taps Resume on the phone", () => {
  test("the turn waits; Resume → re-observe; the next action runs unasked", async () => {
    const j = await journey();
    void j.phone.request("session/prompt", {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "type" }],
    });
    await until(() => j.pausedFrame() !== undefined);
    const paused = j.pausedFrame();
    expect(paused?.input).toBe("pointer");
    expect(paused?.endsInMs).toBe(PAUSE_CAP_MS);
    // The turn WAITS: no second input while paused.
    expect(j.inputs().length).toBe(1);
    const answer = await j.phone.request(Method.DesktopPauseAnswer, {
      sessionId: "S",
      pauseId: paused?.pauseId ?? "",
      answer: "resume",
    });
    expect(answer).toEqual({ ok: true });
    await until(() => j.inputs().length === 2);
    await until(() => j.seen.length === 3);
    // The first call's result told the model to re-observe; the op was not retried.
    expect(j.seen[1]).toContain("chose Resume");
    expect(j.seen[1]).toContain("desktop_shot");
    expect(j.inputs().map((o) => (o.args.input as { text: string }).text)).toEqual(["one", "two"]);
    expect(j.asks()).toEqual([]);
  });
});

describe("journey J2: nobody answers", () => {
  test("after the cap the phone sees pause-timeout and the next action asks", async () => {
    const j = await journey();
    void j.phone.request("session/prompt", {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "type" }],
    });
    await until(() => j.pausedFrame() !== undefined);
    for (const t of j.timers.filter((x) => x.live && x.ms === PAUSE_CAP_MS)) {
      t.live = false;
      t.run();
    }
    await until(() => j.leaseFrames().some((f) => f.ended === "pause-timeout"));
    // The next action of this turn asks again, through the single broker.
    await until(() => j.asks().length === 1);
    expect(j.inputs().length).toBe(1);
  });
});
