/**
 * feat/desktop-whole-pc — the core journey J1 (AGENTS §8), end to end: the real
 * daemon (`SessionHost`, `Connection`, the plain ws route), agent loop, desktop
 * toolset and lease store over a FAKE helper. The TUI is a token client on a
 * real loopback socket; the phone is a paired device on its own channel.
 *
 * The person at the Mac allows the whole computer on an app's first contact →
 * the phone sees it, a second app runs unasked → Chrome and Terminal still ask →
 * a turn started from the phone asks per app → back at the Mac it runs unasked.
 *
 * Mutations: `local: true` for every connection, no `local` on the ws route, no
 * `grantWholePc` in the gate, no browser exclusion in `wholePcCovers` → red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  DESKTOP_WHOLE_PC_OPTION,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { DesktopLeases, ToolRegistry, createDesktopToolset } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { connectWebSocket } from "../../client/src/ws-channel.ts";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";
import { startWsServer } from "../src/ws-server.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanups.splice(0).reverse()) run();
});

const APPS: Record<string, string> = {
  "w-notes": "Notes",
  "w-mail": "Mail",
  "w-chrome": "Google Chrome",
  "w-term": "Terminal",
  "w-pages": "Pages",
  "w-calendar": "Calendar",
};
const WINDOWS = Object.entries(APPS).map(([id, app]) => ({
  id,
  app,
  title: `${app} window`,
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: false,
  minimized: false,
}));

/** One client at its real boundary: its `initialize`, its updates, its answers. */
async function client(channel: DuplexChannel) {
  const updates: KnownSessionUpdateParams["update"][] = [];
  const peer = new RpcPeer(channel, {
    onNotification: (method, params) => {
      if (method === "session/update") updates.push((params as KnownSessionUpdateParams).update);
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  const request = (method: string, params: Record<string, unknown> = {}) =>
    peer.request(method, { sessionId: "S", ...params });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
  });
  await request("session/open", { create: true });
  const asks = (): PermissionRequestUpdate[] =>
    updates.flatMap((u) => (u.type === "permission_request" ? [u] : []));
  const ended = (turnId: string) =>
    updates.some((u) => u.type === "turn_end" && u.turnId === turnId);
  const wholePc = () =>
    updates.flatMap((u) => (u.type === "desktop_lease" ? [u.wholePc] : [])).at(-1);
  const prompt = (turnId: string) =>
    request("session/prompt", { turnId, content: [{ type: "text", text: "go" }] });
  const answer = (ask: PermissionRequestUpdate | undefined, optionId: string) =>
    request("session/resolve_permission", { requestId: ask?.requestId ?? "", optionId });
  return { request, asks, ended, wholePc, prompt, answer };
}

async function journey() {
  /** The windows the fake helper really focused, in order. */
  const focused: string[] = [];
  /** What the model does next: one window per call, `null` ends the turn. */
  const script: (string | null)[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  const leases = new DesktopLeases({
    now: () => 10_000,
    arm: async () => ({}),
    disarm: () => {},
    schedule: () => ({}),
    unschedule: () => {},
    onChange: (sessionId) => {
      for (const listener of listeners) listener(sessionId);
    },
  });
  const toolset = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        if (op === "windows") return { windows: WINDOWS, displays: [] };
        // The person is AT the Mac throughout: only the turn's origin changes.
        if (op === "presence") return { onConsole: true, screenLocked: false, hidIdleMs: 1_000 };
        if (op === "focus") focused.push(String(args.window));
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
  let call = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      const window = script.shift() ?? null;
      if (window === null) {
        yield { type: "text", delta: "ok" };
      } else {
        call += 1;
        const args = JSON.stringify({ window });
        yield {
          type: "tool_call",
          toolCall: { id: `c${call}`, name: "desktop_focus", arguments: args },
        };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/desktop-whole-pc",
    desktop: toolset as unknown as DesktopPort,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      // As `wiring.ts`: the daemon's own word on the lend and on the origin.
      for (const tool of toolset.tools({
        maxEdge: 1568,
        maxImageBytes: 5_000_000,
        ask: (req, options) => permissions.request(req, options),
        ...(context.desktopAuto !== undefined ? { auto: context.desktopAuto } : {}),
        ...(context.desktopLocal !== undefined ? { local: context.desktopLocal } : {}),
        ...(context.desktopAutoEpoch !== undefined ? { autoEpoch: context.desktopAutoEpoch } : {}),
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
  const server = startWsServer({ host: "127.0.0.1", port: 0, sessionHost: host, token: "tok" });
  cleanups.push(() => server.stop());
  const socket = await connectWebSocket(server.url, { token: "tok" });
  cleanups.push(() => socket.close());
  const tui = await client(socket);
  const [d, c] = createChannelPair();
  const device = new Connection(d, host, undefined, { principal: { kind: "device", id: "phone" } });
  cleanups.push(() => device.close());
  const phone = await client(c);
  await tui.request("session/set_auto_accept", { on: true });
  return { tui, phone, focused, script };
}

const offers = (ask: PermissionRequestUpdate | undefined) =>
  ask?.options.some((o) => o.optionId === DESKTOP_WHOLE_PC_OPTION) === true;

describe("journey J1: the whole computer at the Mac, per app from the phone", () => {
  test("one consent lends the next app; Chrome, Terminal and the phone's turn still ask", async () => {
    const { tui, phone, focused, script } = await journey();

    // The TUI's turn: Notes is a first contact, and both clients see the ONE ask.
    script.push("w-notes", "w-mail", "w-chrome", "w-term", null);
    await tui.prompt("t1");
    await until(() => tui.asks().length === 1 && phone.asks().length === 1);
    expect(phone.asks().map((a) => a.requestId)).toEqual(tui.asks().map((a) => a.requestId));
    expect(offers(tui.asks()[0])).toBe(true);
    expect(focused).toEqual([]);
    await tui.answer(tui.asks()[0], DESKTOP_WHOLE_PC_OPTION);

    // Mail ran with no ask: the SECOND ask is Chrome's, and it offers no consent.
    await until(() => tui.asks().length === 2);
    expect(focused).toEqual(["w-notes", "w-mail"]);
    expect(offers(tui.asks()[1])).toBe(false);
    await until(() => phone.wholePc() !== undefined);
    expect(phone.wholePc()?.suspended).toBeUndefined();
    await tui.answer(tui.asks()[1], "allow_once");

    await until(() => tui.asks().length === 3);
    expect(focused).toEqual(["w-notes", "w-mail", "w-chrome"]);
    expect(offers(tui.asks()[2])).toBe(false);
    await tui.answer(tui.asks()[2], "allow_once");
    await until(() => tui.ended("t1"));
    expect(focused).toEqual(["w-notes", "w-mail", "w-chrome", "w-term"]);

    // The phone's turn: Mail (only ever lent by the consent) and Pages both ask.
    script.push("w-mail", "w-pages", null);
    await phone.prompt("t2");
    await until(() => phone.asks().length === 4);
    expect(focused.length).toBe(4);
    expect(offers(phone.asks()[3])).toBe(false);
    await until(() => phone.wholePc()?.suspended === "remote");
    await phone.answer(phone.asks()[3], "reject_once");
    await until(() => phone.asks().length === 5 || phone.ended("t2"));
    expect(phone.asks().length).toBe(5);
    expect(focused.length).toBe(4);
    await phone.answer(phone.asks()[4], "reject_once");
    await until(() => phone.ended("t2") && tui.ended("t2"));
    expect(focused.length).toBe(4);

    // Back at the Mac, within the duration: the consent returns by itself.
    script.push("w-calendar", null);
    await tui.prompt("t3");
    await until(() => tui.ended("t3"));
    expect(focused.at(-1)).toBe("w-calendar");
    expect(tui.asks().length).toBe(5);
  });
});
