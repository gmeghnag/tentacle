/**
 * feat/browser-person-pause — the core journeys (AGENTS §8), end to end: the
 * real daemon `Connection` + `SessionHost` + agent loop, the REAL browser tools
 * over a fake hub, the real desktop toolset + lease store over a watch-capable
 * fake helper, the phone faked at its real `initialize` over its real channel.
 *
 * J1: under the session's auto-accept (on a trusted daemon; since
 *     docs/feat/browser-asks-simplify.md it covers the browser) tentacle clicks
 *     in Chrome with no person asked; the person
 *     moves the mouse during it → the phone sees `paused` (Chrome · origin),
 *     the turn waits → Resume on the phone → the click's result says
 *     «re-observe», and the next click runs with no person asked.
 * J2: same start, no answer → after the cap (`pause-timeout`) the next
 *     `browser_scroll` raises an ask that reaches the phone UNANSWERED by any
 *     rule (the session's auto-accept is still on).
 * J3: the keys (⌃⌥⎋) while the model thinks, in a turn that only opened a page → its
 *     next read waits for the person on the phone; the keys again, over that question →
 *     it goes, the model hears it; one «yes» and the reads go on, the next act asks.
 *
 * Mutations: the question with no `withdraw` → J3 never goes on → red; drop the `isRevoked` check in the browser gate → J2's scroll asks
 * nothing → red; register the watch with `lent: false` → no pause → J1 red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { HubOp } from "@tentacle/browser";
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
  DesktopLeases,
  type DesktopWatch,
  ToolRegistry,
  createBrowserToolset,
  createDesktopToolset,
} from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { type BrowserHostPort, SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

const PORT: BrowserHostPort = {
  status: async () => ({ available: true, tabs: [] }),
  retitle: () => {},
};

const call = (id: string, name: string, args: unknown): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});

async function journey(
  script: readonly StreamEvent[],
  /** What happens while the model thinks about its n-th step. */
  thinking: (step: number, press: () => void) => void = () => {},
) {
  const acted: string[] = [];
  const ons: DesktopWatch[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  let n = 0;
  const leases = new DesktopLeases({
    now: () => 10_000,
    arm: async () => {},
    disarm: () => {},
    token: () => `w-${++n}`,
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
    watch: {
      on: async (w) => {
        ons.push(w);
      },
      off: () => {},
    },
  });
  const desktop = createDesktopToolset({
    backend: { call: async () => ({}) },
    neverCapture: [],
    leases,
    actions: true,
    now: () => 10_000,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  /** The person's hand on the mouse, the FIRST time tentacle clicks. */
  let personMoves = true;
  const browser = createBrowserToolset({
    backend: {
      call: async (op: HubOp) => {
        if (op.op === "claim") return {};
        if (op.op === "open") {
          acted.push("open");
          return { tab: 5, url: "https://a.test/page", title: "A", loading: false };
        }
        const facts = { tag: "button", name: "More" };
        if ((op.op === "click" || op.op === "type") && op.probe === true) return { facts };
        if (op.op === "read") {
          acted.push("read");
          return { url: "https://a.test/page", title: "A", text: "the page's text" };
        }
        if (op.op === "click" || op.op === "scroll") {
          acted.push(op.op);
          const live = ons.at(-1);
          if (op.op === "click" && personMoves && live !== undefined) {
            personMoves = false;
            desktop.onHelperEvent({
              event: "stopped",
              token: live.watch,
              reason: "user-input",
              input: "pointer",
            });
          }
          return op.op === "scroll" ? { y: 10, maxY: 100, moved: 10 } : { facts };
        }
        return {};
      },
    },
    pause: () => desktop.browserPause(),
  });

  /** ⌃⌥⎋, as the helper says it with nothing armed. */
  const press = () => desktop.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" });

  const seen: string[] = [];
  let turn = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      seen.push(JSON.stringify(request.messages.at(-1) ?? null));
      thinking(turn, press);
      const next = script[turn];
      turn += 1;
      yield next ?? { type: "text", delta: "ok" };
      yield { type: "done" };
    },
  };
  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    persister,
    sharedAutoAccept: true,
    answersAutoAccept: true,
    browser: PORT,
    desktop: desktop as unknown as DesktopPort,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      for (const tool of browser.tools({
        maxEdge: 1568,
        maxImageBytes: 5_000_000,
        // The SINGLE broker: an ask goes to the phone.
        ask: (req, options) => permissions.request(req, options),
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
  // The person turned the session's auto-accept on, from the phone.
  await phone.request(Method.SetAutoAccept, { sessionId: "S", on: true });
  const leaseFrames = () =>
    updates.flatMap((u) => (u.update.type === "desktop_lease" ? [u.update] : []));
  /** The asks a PERSON is shown: a rule's own (`autoAnswer`) is drawn by nobody. */
  const asks = () =>
    updates.flatMap((u) =>
      u.update.type === "permission_request" && u.update.autoAnswer === undefined ? [u.update] : [],
    );
  const resolved = () =>
    updates.flatMap((u) => (u.update.type === "permission_resolved" ? [u.update.requestId] : []));
  const pausedFrame = () => leaseFrames().find((f) => f.paused !== undefined)?.paused;
  const prompt = (): void => {
    void phone.request("session/prompt", {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "go" }],
    });
  };
  return {
    ...{ phone, prompt, press, leaseFrames, asks, resolved, pausedFrame },
    ...{ timers, seen, acted, ons },
  };
}

const OPEN = call("c1", "browser_open", { url: "https://a.test/page" });
const CLICK = call("c2", "browser_click", { tab: 5, ref: "more" });

describe("journey J1: the person moves the mouse during a click, then taps Resume", () => {
  test("the turn waits on Chrome · origin; Resume → re-observe; the next click runs, no person asked", async () => {
    const j = await journey([OPEN, CLICK, call("c3", "browser_click", { tab: 5, ref: "more" })]);
    j.prompt();
    await until(() => j.pausedFrame() !== undefined);
    const paused = j.pausedFrame();
    expect(paused?.app).toBe("Chrome");
    expect(paused?.title).toBe("https://a.test");
    expect(paused?.input).toBe("pointer");
    // Every act was answered by the auto-accept: no person was asked.
    expect(j.asks()).toHaveLength(0);
    // The turn WAITS: the first click ran, the second has not.
    expect(j.acted).toEqual(["open", "click"]);
    const answer = await j.phone.request(Method.DesktopPauseAnswer, {
      sessionId: "S",
      pauseId: paused?.pauseId ?? "",
      answer: "resume",
    });
    expect(answer).toEqual({ ok: true });
    await until(() => j.seen.length === 4);
    expect(j.seen[2]).toContain("while this action ran and then chose Resume");
    expect(j.seen[2]).toContain("read it again before the next step");
    expect(j.acted).toEqual(["open", "click", "click"]);
    expect(j.asks()).toHaveLength(0);
  });
});

describe("journey J2: nobody answers", () => {
  test("after the cap the next scroll asks the phone, answered by no rule", async () => {
    const j = await journey([OPEN, CLICK, call("c3", "browser_scroll", { tab: 5 })]);
    j.prompt();
    await until(() => j.pausedFrame() !== undefined);
    for (const t of j.timers.filter((x) => x.live && x.ms === PAUSE_CAP_MS)) {
      t.live = false;
      t.run();
    }
    await until(() => j.leaseFrames().some((f) => f.ended === "pause-timeout"));
    // The scroll's ask reaches the phone; the auto-accept is on and does not answer it.
    await until(() => j.asks().length === 1);
    const ask = j.asks()[0];
    expect(ask?.title).toBe("Scroll tab 5");
    // A round trip after the ask: any auto-answer would have been streamed first.
    await j.phone.request(Method.DesktopPauseAnswer, {
      sessionId: "S",
      pauseId: "stale",
      answer: "stop",
    });
    expect(j.resolved()).not.toContain(ask?.requestId);
    expect(j.acted).toEqual(["open", "click"]);
    expect(j.seen[2]).toContain("then chose Stop");
  });
});

describe("journey J3: ⌃⌥⎋ closes the browser too", () => {
  test("the next read waits for the phone; the keys over it take it back; one «yes» goes on", async () => {
    const READ = { tab: 5 };
    const j = await journey(
      [
        OPEN,
        call("c2", "browser_read", READ),
        call("c3", "browser_read", READ),
        call("c4", "browser_read", READ),
        call("c5", "browser_scroll", READ),
      ],
      (step, press) => {
        if (step === 1) press();
      },
    );
    j.prompt();
    // The auto-accept answered the open; it does not answer this.
    await until(() => j.asks().length === 1);
    const first = j.asks()[0];
    expect(first?.title).toBe("Read tab 5 on https://a.test");
    expect(first?.explanation).toContain("you stopped everything");
    expect(j.leaseFrames().at(-1)?.stopped?.by).toBe("kill-switch");
    j.press();
    await until(() => j.asks().length === 2);
    expect(j.resolved()).toContain(first?.requestId);
    expect(j.seen[2]).toContain("the person pressed ⌃⌥⎋");
    expect(j.acted).toEqual(["open"]);
    const again = j.asks()[1];
    await j.phone.request(Method.ResolvePermission, {
      sessionId: "S",
      requestId: again?.requestId ?? "",
      optionId: again?.options.find((o) => o.role === "allow")?.optionId ?? "",
    });
    // That yes opened reading only: the scroll asks on its own, whatever the switch says.
    await until(() => j.asks().length === 3);
    expect(again?.explanation).toContain("a yes opens reading only");
    const act = j.asks()[2];
    expect(act?.title).toBe("Scroll tab 5");
    expect(act?.explanation).toContain("a yes opens the browser again");
    expect(j.seen[3]).toContain("the page's text");
    expect(j.acted).toEqual(["open", "read", "read"]);
    await j.phone.request(Method.ResolvePermission, {
      sessionId: "S",
      requestId: act?.requestId ?? "",
      optionId: act?.options.find((o) => o.role === "allow")?.optionId ?? "",
    });
    await until(() => j.seen.length === 6);
    expect(j.acted).toEqual(["open", "read", "read", "scroll"]);
    expect(j.asks()).toHaveLength(3);
  });

  // Mutation: the daemon that does not say a session begins → the phone hears nothing, and
  // the session opened later is asked for an old press → red.
  test("pressed before the first call: that session asks, one opened later does not", async () => {
    const j = await journey([
      call("c1", "browser_tabs", {}),
      { type: "text", delta: "stopped" },
      call("c2", "browser_tabs", {}),
    ]);
    j.press();
    await until(() => j.leaseFrames().at(-1)?.stopped?.by === "kill-switch");
    j.prompt();
    await until(() => j.asks().length === 1);
    const ask = j.asks()[0];
    expect(ask?.title).toBe("List this session's browser tabs");
    await j.phone.request(Method.ResolvePermission, {
      sessionId: "S",
      requestId: ask?.requestId ?? "",
      optionId: ask?.options.find((o) => o.role === "deny")?.optionId ?? "",
    });
    await until(() => j.seen.length === 2);
    await j.phone.request("session/open", { sessionId: "later", create: true });
    await j.phone.request("session/prompt", {
      sessionId: "later",
      turnId: "u1",
      content: [{ type: "text", text: "go" }],
    });
    await until(() => j.seen.length === 4);
    expect(j.seen[3]).toContain("no tabs yet");
    expect(j.asks()).toHaveLength(1);
  });
});
