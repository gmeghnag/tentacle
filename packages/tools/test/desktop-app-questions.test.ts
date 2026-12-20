/**
 * feat/desktop-whole-pc P4 through the TOOLS: how many questions an app costs with
 * auto-accept on and off, with `desktop.autoAllowApps` and without, and whose turn may
 * use the option. The pure table is `core/test/desktop-app-asks.test.ts`; here it is
 * the context the toolset builds, the grants it keeps and the stops that take them back.
 */
import { describe, expect, test } from "bun:test";
import {
  type PermissionRequest,
  type PermissionResponse,
  type Tool,
  type ToolContext,
  askOptions,
} from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const win = (id: string, app: string) => ({
  id,
  app,
  title: `${app} window`,
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: false,
  minimized: false,
});
const WINDOWS = [
  win("w-notes", "Notes"),
  win("w-mail", "Mail"),
  win("w-term", "Terminal"),
  win("w-secret", "1Password"),
];

/** Who started the running turn, as the daemon says it. */
const PERSON = { auto: true, own: true } as const;
/** A person's turn somebody else wrote into: lent as before, never the option. */
const STEERED = { auto: true, own: false } as const;
/** A wake, a schedule, an external caller, a browser guest. */
const OTHERS = { auto: false, own: false } as const;

function harness(over: { readonly option?: boolean; readonly auto?: boolean } = {}) {
  const state = {
    now: 1_000_000,
    auto: over.auto !== false,
    epoch: 0,
    who: PERSON as { readonly auto: boolean; readonly own: boolean },
    turn: "t1",
    answer: (_: PermissionRequest): PermissionResponse => ({ allowed: true, scope: "once" }),
  };
  const asks: PermissionRequest[] = [];
  const armed: string[] = [];
  const tokens: string[] = [];
  const changed: string[] = [];
  let page = 0;
  const leases = new DesktopLeases({
    now: () => state.now,
    arm: async (arm) => {
      armed.push(arm.token);
      tokens.push(arm.token);
      return {};
    },
    disarm: (token) => {
      const at = armed.indexOf(token);
      if (at !== -1) armed.splice(at, 1);
    },
    schedule: () => 0,
    unschedule: () => {},
    onChange: (id) => void changed.push(id),
  });
  const set = createDesktopToolset({
    backend: {
      call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
        if (op === "windows") return { windows: WINDOWS, displays: [] };
        if (op === "page") {
          page += 20;
          const app = WINDOWS.find((w) => w.id === args.window)?.app;
          return { window: args.window, app, title: "", pages: [] };
        }
        if (op === "presence") return { onConsole: true, screenLocked: false, hidIdleMs: 1 };
        if (op === "clipboard_read") return { text: "copied" };
        return {};
      },
    },
    neverCapture: ["1Password"],
    leases,
    actions: true,
    ...(over.option === undefined ? {} : { autoAllowApps: over.option }),
    now: () => state.now,
    elapsed: () => page,
    sleep: async (ms) => {
      page += ms;
    },
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asks.push(req);
      return state.answer(req);
    },
    auto: () => state.auto && state.who.auto,
    own: () => state.who.own,
    autoEpoch: () => state.epoch,
    local: () => state.who.own,
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name) as Tool<never> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    state.now += 2_000;
    const before = asks.length;
    const ctx = {
      sessionId: "s1",
      turnId: state.turn,
      signal: new AbortController().signal,
      env: {},
      toolCallId: "c",
    } as unknown as ToolContext;
    const result = await tool.execute(args as never, ctx);
    return { asked: asks.length - before, error: result.isError === true };
  };
  return {
    ...{ state, asks, armed, tokens, changed, leases, set, call },
    focus: (window: string) => call("desktop_focus", { window }),
    flip: (on: boolean) => {
      state.auto = on;
      state.epoch += 1;
      if (!on) set.autoOff("s1");
    },
    kill: () => set.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" }),
    unasked: () => set.leaseView("s1").unasked,
  };
}
type H = ReturnType<typeof harness>;
const session = (): PermissionResponse => ({ allowed: true, scope: "session" });
const offered = (req: PermissionRequest | undefined) =>
  req === undefined
    ? undefined
    : askOptions(req)
        .filter((o) => o.role === "allow")
        .map((o) => o.id);

describe("the option (desktop.autoAllowApps)", () => {
  // Mutations: the option read without `own`, or without auto-accept → red.
  test.each([
    ["the person, option on", true, PERSON, true, 0],
    ["the person, option off", false, PERSON, true, 1],
    ["the person, option absent", undefined, PERSON, true, 1],
    ["the person, auto-accept off", true, PERSON, false, 1],
    ["somebody else wrote into the turn", true, STEERED, true, 1],
    ["a wake, a schedule, an external caller, a guest", true, OTHERS, true, 1],
  ] as const)("%s", async (_name, option, who, auto, asked) => {
    const h = harness({ auto, ...(option === undefined ? {} : { option }) });
    h.state.who = who;
    expect(await h.focus("w-notes")).toEqual({ asked, error: false });
  });

  test("a sub-agent, whose calls carry no turn, asks", async () => {
    const h = harness({ option: true });
    h.state.turn = "";
    expect((await h.focus("w-notes")).asked).toBe(1);
  });

  test("the clipboard goes alone; a terminal asks every time; a password app is refused", async () => {
    const h = harness({ option: true });
    expect((await h.call("desktop_clipboard", { action: "read" })).asked).toBe(0);
    h.state.answer = session;
    expect((await h.focus("w-term")).asked).toBe(1);
    expect((await h.focus("w-term")).asked).toBe(1);
    expect(await h.focus("w-secret")).toEqual({ asked: 0, error: true });
  });

  // «The touch pause, ctrl+option+esc, Stop and the lock work as before.»
  test("ctrl+option+esc brings the questions back until the switch goes off and on", async () => {
    const h = harness({ option: true });
    await h.focus("w-notes");
    expect(h.unasked()).toBe(true);
    h.kill();
    expect(h.unasked()).toBeUndefined();
    h.state.turn = "t2";
    expect((await h.focus("w-notes")).asked).toBe(1);
    expect((await h.focus("w-mail")).asked).toBe(1);
    h.changed.length = 0;
    h.flip(false);
    // The bar is told by the switch itself, not by the next act.
    expect(h.changed).toContain("s1");
    h.flip(true);
    expect(h.unasked()).toBe(true);
    expect((await h.focus("w-mail")).asked).toBe(0);
  });

  test("the stop of one armed window brings them back too", async () => {
    const h = harness({ option: true });
    await h.focus("w-notes");
    const token = h.leases.tokenOf("s1");
    if (token === null) throw new Error("no lease on the window");
    h.set.onHelperEvent({ event: "stopped", token, reason: "stop" });
    expect(h.unasked()).toBeUndefined();
    h.state.turn = "t2";
    expect((await h.focus("w-mail")).asked).toBe(1);
  });

  // Mutation: the one-shot's stop tells nobody → the bar goes on saying it → red.
  test("the stop of a single act brings them back, and the bar hears of it", async () => {
    const h = harness({ option: true });
    expect((await h.call("desktop_close", { window: "w-notes" })).asked).toBe(0);
    const [token] = h.tokens;
    if (token === undefined || token === h.leases.tokenOf("s1")) throw new Error("no one-shot");
    h.changed.length = 0;
    h.set.onHelperEvent({ event: "stopped", token, reason: "stop" });
    expect(h.unasked()).toBeUndefined();
    expect(h.changed).toContain("s1");
  });

  test("a window that closed, or a turn that ended, is nobody's stop", async () => {
    const h = harness({ option: true });
    await h.focus("w-notes");
    h.leases.close("s1", "window-closed");
    h.leases.turnFinished("s1", "t1");
    expect(h.unasked()).toBe(true);
  });

  test("the state says the option only where it is on", () => {
    expect(harness({ option: true }).unasked()).toBe(true);
    expect(harness({ option: false }).unasked()).toBeUndefined();
    expect(harness().unasked()).toBeUndefined();
  });
});

describe("the session's answer with auto-accept off (P4 b)", () => {
  const off = (): H => {
    const h = harness({ auto: false, option: true });
    h.state.answer = session;
    return h;
  };

  test("one question, then the app is allowed, in the next turn too; another app asks", async () => {
    const h = off();
    expect((await h.focus("w-notes")).asked).toBe(1);
    expect(offered(h.asks[0])).toEqual(["allow_once", "desktop_lease", "desktop_session"]);
    h.state.turn = "t2";
    expect((await h.focus("w-notes")).asked).toBe(0);
    expect((await h.focus("w-mail")).asked).toBe(1);
  });

  // Nothing wider than under auto-accept, and nothing auto-accept itself gives.
  test("it lends no clipboard and no terminal", async () => {
    const h = off();
    await h.focus("w-notes");
    for (let i = 0; i < 2; i++) {
      expect((await h.call("desktop_clipboard", { action: "read" })).asked).toBe(1);
      expect((await h.focus("w-term")).asked).toBe(1);
    }
  });

  test("the minutes still open the window's own lease", async () => {
    const h = off();
    h.state.answer = () => ({ allowed: true, scope: "once", choice: "lease", value: 5 });
    await h.focus("w-notes");
    expect(h.leases.record("s1")?.lease.implicit).not.toBe(true);
    expect((await h.focus("w-notes")).asked).toBe(0);
    h.leases.turnFinished("s1", "t1");
    h.state.turn = "t2";
    expect((await h.focus("w-notes")).asked).toBe(1);
  });

  test("«Allow once» remembers nothing", async () => {
    const h = off();
    h.state.answer = () => ({ allowed: true, scope: "once" });
    await h.focus("w-notes");
    expect((await h.focus("w-notes")).asked).toBe(1);
  });

  test.each([
    [
      "the switch moves",
      (h: H) => {
        h.flip(true);
        h.flip(false);
      },
    ],
    [
      "the person stops that app",
      (h: H) => {
        const token = h.leases.tokenOf("s1");
        if (token !== null) h.set.onHelperEvent({ event: "stopped", token, reason: "stop" });
        h.state.turn = "t2";
      },
    ],
  ])("it ends when %s", async (_name, end) => {
    const h = off();
    await h.focus("w-notes");
    expect((await h.focus("w-notes")).asked).toBe(0);
    end(h);
    expect((await h.focus("w-notes")).asked).toBe(1);
  });

  // Mutation: `own` kept after a stop → the other app goes on in the same turn → red.
  test("after a stop, the rest of that turn asks about every app", async () => {
    const h = off();
    await h.focus("w-mail");
    await h.focus("w-notes");
    // The second act on the window opens the session's lease on it.
    await h.focus("w-notes");
    const token = h.leases.tokenOf("s1");
    if (token === null) throw new Error("no lease on the window");
    h.set.onHelperEvent({ event: "stopped", token, reason: "stop" });
    expect((await h.focus("w-mail")).asked).toBe(1);
    expect(offered(h.asks.at(-1))).toEqual(["allow_once", "desktop_lease"]);
    h.state.turn = "t2";
    expect((await h.focus("w-mail")).asked).toBe(0);
  });

  test("a turn that is not the person's has no use of it, and ends it", async () => {
    const h = off();
    await h.focus("w-notes");
    h.state.turn = "t2";
    h.state.who = OTHERS;
    h.state.answer = () => ({ allowed: true, scope: "once" });
    expect((await h.focus("w-notes")).asked).toBe(1);
    expect(offered(h.asks.at(-1))).toEqual(["allow_once", "desktop_lease"]);
    h.state.who = PERSON;
    h.state.turn = "t3";
    expect((await h.focus("w-notes")).asked).toBe(1);
  });
});
