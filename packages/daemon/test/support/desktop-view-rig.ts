/**
 * The rig of the «watch a window» journeys (docs/feat/desktop-live-view-manual.md,
 * docs/feat/desktop-live-view-phone.md): the real daemon `Connection` +
 * `SessionHost` + the real desktop toolset over a FAKE HELPER at its real
 * boundary, on a fake clock. `connect` gives a raw peer, `dial` the bare channel
 * for a real client.
 */
import { Agent } from "@tentacle/agent";
import { PermissionBroker } from "@tentacle/core";
import type { ModelProvider, StreamEvent } from "@tentacle/core";
import { KNOWN_UPDATE_TYPES, PROTOCOL_VERSION } from "@tentacle/protocol";
import { DesktopLeases, ToolRegistry, createDesktopToolset } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../../src/connection.ts";
import type { DesktopPort } from "../../src/desktop-port.ts";
import { SessionHost } from "../../src/session-host.ts";
import { SessionPersister } from "../../src/session-persister.ts";
import { SpyDaemonStore } from "./daemon-store-spy.ts";

type Principal = { kind: "device"; id: string; name?: string } | { kind: "token" };

const connections: Connection[] = [];
/** Close every daemon connection a test opened (its `afterEach`). */
export function closeConnections(): void {
  for (const c of connections.splice(0)) c.close();
}

const WINDOWS = [
  {
    id: "w1",
    app: "Mail",
    title: "Inbox — private",
    bounds: { x: 0, y: 0, w: 900, h: 700 },
    focused: true,
  },
  { id: "w2", app: "1Password", title: "Vault", bounds: { x: 0, y: 0, w: 900, h: 700 } },
];

/** A browser window beside them, for the never-capture journey. */
const BROWSER = {
  id: "w3",
  app: "Google Chrome",
  title: "Bank statement",
  bounds: { x: 0, y: 0, w: 900, h: 700 },
};

/** `address`: what the browser window shows now; given → the helper can say it. */
export async function journey(phoneView = true, address?: () => string | undefined) {
  const clock = { t: 10_000 };
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const ticks: (() => void)[] = [];
  /** Helper ops whose next call waits: the gate is given the call's release. */
  const held = new Map<string, (release: () => void) => void>();
  /** Hold the helper's next `op`; resolves with its release once the call is in. */
  const holdNext = (op: string) =>
    new Promise<() => void>((reached) => {
      held.set(op, reached);
    });
  const watchers = new Set<(sessionId: string) => void>();
  const fan = (id: string) => {
    for (const w of watchers) w(id);
  };
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: async () => {},
    disarm: () => {},
    schedule: () => 1,
    unschedule: () => {},
    labelOf: () => "proj · S",
    onChange: fan,
    // A helper that can pause on the person's input (feat/browser-person-pause).
    pause: { show: () => {}, clear: () => {} },
    watch: { on: async () => {}, off: () => {} },
  });
  const toolset = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        const gate = held.get(op);
        if (gate !== undefined) {
          held.delete(op);
          await new Promise<void>((resolve) => gate(resolve));
        }
        if (op === "windows") {
          return { windows: address === undefined ? WINDOWS : [...WINDOWS, BROWSER] };
        }
        if (op === "page") {
          const at = address?.();
          return { window: args.window, app: BROWSER.app, pages: at === undefined ? [] : [at] };
        }
        if (op === "stream_start") return { answer: "v=0 answer" };
        return {};
      },
    },
    neverCapture: ["1Password"],
    ...(address === undefined ? {} : { page: true }),
    leases,
    actions: true,
    now: () => clock.t,
    liveVideo: true,
    phoneView: phoneView ? { available: true } : { available: false, why: "off" },
    viewEvery: (fn) => {
      ticks.push(fn);
      return () => ticks.splice(ticks.indexOf(fn), 1);
    },
    changed: fan,
    watch: (listener) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
  });

  const asked: unknown[] = [];
  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
  let modelCalls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      modelCalls += 1;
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
        requestPermission: (req, options) => {
          asked.push(req);
          return permissions.request(req, options);
        },
      });
      return { agent, permissions };
    },
  });
  const updates: Record<string, unknown>[] = [];
  /** The daemon's end of a new socket; the other end is the caller's client. */
  const dial = (principal: Principal) => {
    const [d, channel] = createChannelPair();
    const connection = new Connection(d, host, undefined, { principal });
    connections.push(connection);
    return { channel, connection };
  };
  const connect = async (principal: Principal) => {
    const { channel: c, connection } = dial(principal);
    const peer = new RpcPeer(c, {
      onRequest: async (method) => {
        throw new Error(`unexpected request ${method}`);
      },
      onNotification: (_method, params) => {
        const update = (params as { update?: Record<string, unknown> } | undefined)?.update;
        if (update?.type === "desktop_lease") updates.push(update);
      },
    });
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
    });
    await peer.request("session/open", { sessionId: "S", create: true });
    return { peer, connection };
  };
  const tick = (ms: number) => {
    clock.t += ms;
    for (const fn of [...ticks]) fn();
  };
  const ops = (op: string) => calls.filter((c) => c.op === op).map((c) => c.args);
  const lastPhoneView = () =>
    (updates.at(-1) as { phoneView?: Record<string, unknown> } | undefined)?.phoneView;
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return {
    dial,
    now: () => clock.t,
    store,
    connect,
    tick,
    ops,
    updates,
    lastPhoneView,
    settle,
    holdNext,
    toolset,
    asked: () => asked,
    modelCalls: () => modelCalls,
  };
}
