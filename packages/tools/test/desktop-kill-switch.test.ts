/**
 * ⌃⌥⎋ closes everything, at every instant (owner 2026-12-19). One table: the instant the
 * person presses it × what the desktop was going on with × auto mode × the option
 * (`desktop.autoAllowApps`). After it nothing more reaches the helper, the running call
 * says the person stopped it, and every app asks again, in this turn and in the next.
 *
 * Mutations: the kill that leaves the other apps' grants, that does not know the turn
 * between two steps, that does not end the running call, or a helper's death that leaves
 * the grants → red.
 */
import { describe, expect, test } from "bun:test";
import type {
  PermissionRequest,
  PermissionResponse,
  Tool,
  ToolContext,
  ToolResult,
} from "@tentacle/core";
import { until } from "../../client/test/support/fakes.ts";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const PHONE = { kind: "device", deviceId: "d1" } as const;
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
  win("w-cal", "Calendar"),
  win("w-term", "Terminal"),
  win("w-web", "Safari"),
];
const NODE = {
  i: 0,
  depth: 0,
  role: "text",
  name: "a secret of theirs",
  bounds: { x: 0, y: 0, w: 10, h: 10 },
};
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const ACTS: readonly string[] = ["input", "focus", "launch", "close", "clipboard_write"];
const SEES: readonly string[] = ["shot", "tree", "windows", "clipboard_read"];

function harness(over: { readonly auto: boolean; readonly option: boolean }) {
  const state = {
    turn: "t1",
    answer: { allowed: true, scope: "session" } as PermissionResponse,
    /** Runs once, inside the helper's next call of that op (or `ask`), before it answers. */
    at: undefined as undefined | { readonly op: string; readonly run: () => void | Promise<void> },
    typed: undefined as number | undefined,
    /** Runs at every news of the store. */
    news: undefined as undefined | (() => void),
    /** What the helper throws for the next `input`, instead of doing it. */
    refuses: undefined as Error | undefined,
    /** The «yes» was already on its way when the question was withdrawn. */
    crossed: false,
  };
  const clock = { at: 0 };
  const ops: string[] = [];
  /** The acts the helper did: one on a token it dropped is refused. */
  const did: string[] = [];
  const asks: PermissionRequest[] = [];
  const live = new Set<string>();
  const arming = { token: "" };
  const changed: string[] = [];
  const hook = async (op: string) => {
    if (state.at?.op !== op) return;
    const { run } = state.at;
    state.at = undefined;
    await run();
  };
  const leases = new DesktopLeases({
    now: () => 1_000,
    arm: async (arm: DesktopArm) => {
      live.add(arm.token);
      arming.token = arm.token;
      await hook("arm");
      return {};
    },
    disarm: (token) => void live.delete(token),
    schedule: (run, ms) => (ms > 20 ? 0 : setTimeout(run, ms)),
    unschedule: (timer) => clearTimeout(timer as Timer),
    stopCauseMs: 20,
    onChange: (id) => {
      changed.push(id);
      state.news?.();
    },
    pause: { show: () => {}, clear: () => {} },
  });
  const set = createDesktopToolset({
    backend: {
      // As the real link: a call already aborted is never written, one in flight rejects.
      call: async (op: DesktopHelperOp, args: Record<string, unknown>, signal?: AbortSignal) => {
        const gone = () => {
          if (signal?.aborted === true) throw new Error("the desktop call was aborted");
        };
        gone();
        ops.push(op);
        await hook(op);
        gone();
        if (ACTS.includes(op) && !live.has(String(args.token))) {
          throw new DesktopHelperError("stopped", "", undefined, state.typed);
        }
        if (op === "input" && state.refuses !== undefined) {
          const refused = state.refuses;
          state.refuses = undefined;
          throw refused;
        }
        if (ACTS.includes(op)) did.push(op);
        await hook(`${op} done`);
        const app = WINDOWS.find((w) => w.id === args.window)?.app;
        if (op === "shot") return { window: args.window, app, data: PNG, width: 1, height: 1 };
        if (op === "tree") return { window: args.window, app, pid: 1, nodes: [NODE] };
        if (op === "windows") return { windows: WINDOWS, displays: [] };
        if (op === "page") {
          return { window: args.window, app, title: "", pages: ["https://example.test/"] };
        }
        if (op === "clipboard_read") return { text: "a secret of theirs" };
        if (op === "resolve") return { app: { name: args.app } };
        if (op === "presence") return { onConsole: true, screenLocked: false, hidIdleMs: 10 };
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    autoAllowApps: over.option,
    now: () => 1_000,
    elapsed: () => clock.at,
    sleep: async (ms) => {
      clock.at += ms;
    },
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req, options) => {
      asks.push(req);
      await hook("ask");
      // As a hosted session: only `withdraw` takes a question back.
      return options?.withdraw?.aborted === true && !state.crossed
        ? { allowed: false, reason: "aborted" }
        : state.answer;
    },
    auto: () => over.auto,
    own: () => true,
    local: () => true,
    autoEpoch: () => 0,
  });
  const call = async (
    name: string,
    args: Record<string, unknown>,
    sessionId = "s1",
  ): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === name) as Tool<never> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(
      args as never,
      {
        sessionId,
        turnId: state.turn,
        signal: new AbortController().signal,
        env: {},
        toolCallId: "c",
        images: { putTool: async () => ({ high: { ref: {} } }) },
      } as unknown as ToolContext,
    );
  };
  const type = (window = "w-notes") => call("desktop_type", { window, text: "hello" });
  /** As the helper says it: each token it held, then everything. */
  const stop = (reason = "hotkey") => {
    // A lock drops no token: the helper refuses every act while the screen is locked.
    const held = reason === "locked" ? ["*"] : [...live, "*"];
    if (reason !== "locked") live.clear();
    for (const token of held) set.onHelperEvent({ event: "stopped", token, reason });
  };
  /** The person touches the app: a pause. */
  const touch = () => {
    const held = [...live];
    live.clear();
    for (const token of held) {
      set.onHelperEvent({ event: "stopped", token, reason: "user-input", input: "key" });
    }
  };
  const view = () => leases.pauseView("s1");
  const resume = (id = view()?.pauseId ?? "") => set.answerPause("s1", id, "resume", PHONE);
  return {
    ...{ state, ops, did, asks, live, arming, leases, set, changed },
    ...{ call, type, stop, touch, view, resume },
  };
}
type H = ReturnType<typeof harness>;

/** What lets the desktop go on without a question, and how the person gives it. */
const GRANTS = {
  "the app for the session": { allowed: true, scope: "session" },
  "minutes on the window": { allowed: true, scope: "once", choice: "lease", value: 30 },
  "the whole computer": { allowed: true, scope: "once", choice: "whole_pc", value: 60 },
  "once only": { allowed: true, scope: "once" },
} as const satisfies Record<string, PermissionResponse>;
type Grant = keyof typeof GRANTS;

/** What each instant does: the call that was running then, if any. */
const INSTANTS: Record<string, (h: H, press: () => void) => Promise<ToolResult | undefined>> = {
  "while a step acts": (h, press) => {
    h.state.at = { op: "input", run: press };
    return h.type();
  },
  "while a step looks for its window": (h, press) => {
    h.state.at = { op: "windows", run: press };
    return h.type();
  },
  "while it takes a look": (h, press) => {
    h.state.at = { op: "tree", run: press };
    return h.call("desktop_tree", { window: "w-notes" });
  },
  "while a token is being armed": (h, press) => {
    h.state.at = { op: "arm", run: press };
    return h.call("desktop_close", { window: "w-notes" });
  },
  "between two steps": async (_h, press) => {
    press();
    return undefined;
  },
  "while the model thinks, in the next turn": async (h, press) => {
    h.leases.turnFinished("s1", "t1");
    h.state.turn = "t2";
    press();
    return undefined;
  },
  "during a pause, with a call that waits": async (h, press) => {
    h.state.at = { op: "input", run: h.touch };
    const running = h.type();
    await until(() => h.view() !== null);
    press();
    return running;
  },
  "while Resume is arming": async (h, press) => {
    h.state.at = { op: "input", run: h.touch };
    const running = h.type();
    await until(() => h.view() !== null);
    h.state.at = { op: "arm", run: press };
    const answer = await h.resume();
    // A one-shot has nothing to arm again: the Resume was whole, the press comes after.
    if (h.state.at !== undefined) {
      h.state.at = undefined;
      press();
    } else expect(answer.ok).toBe(false);
    return running;
  },
  "while a question is open": (h, press) => {
    h.state.at = { op: "ask", run: press };
    // A terminal is asked about every time, whatever stands.
    return h.type("w-term");
  },
};

/** Nothing goes on by itself: every app, the screen's list, the clipboard, a launch. */
async function asksAboutEverything(h: H, sessionId = "s1"): Promise<void> {
  h.state.answer = { allowed: false };
  for (const [name, args] of [
    ["desktop_type", { window: "w-notes", text: "x" }],
    ["desktop_type", { window: "w-mail", text: "x" }],
    ["desktop_tree", { window: "w-cal" }],
    ["desktop_launch", { app: "Mail" }],
    ["desktop_clipboard", { action: "read" }],
  ] as const) {
    const before = h.asks.length;
    const acted = h.ops.filter((op) => ACTS.includes(op)).length;
    expect((await h.call(name, args, sessionId)).isError).toBe(true);
    expect([name, h.asks.length - before]).toEqual([name, 1]);
    expect(h.ops.filter((op) => ACTS.includes(op)).length).toBe(acted);
  }
}

async function begun(auto: boolean, option: boolean, grant: Grant): Promise<H> {
  const h = harness({ auto, option });
  // Mail too: the stop is about every app, not only the one in hand.
  h.state.answer = { allowed: true, scope: "session" };
  await h.type("w-mail");
  h.state.answer = GRANTS[grant];
  if (grant === "the whole computer") h.leases.grantWholePc("s1", 60);
  await h.type();
  h.ops.length = 0;
  h.asks.length = 0;
  return h;
}

const rows = [true, false].flatMap((auto) =>
  [true, false].flatMap((option) =>
    (Object.keys(GRANTS) as Grant[]).map((grant) => [auto, option, grant] as const),
  ),
);

describe.each(Object.keys(INSTANTS))("⌃⌥⎋ %s", (instant) => {
  test.each(rows)("auto mode %p, option %p, %s: all of it is over", async (auto, option, grant) => {
    const h = await begun(auto, option, grant);
    let actedThen = -1;
    let sawThen = -1;
    const count = (kinds: readonly string[]) => h.ops.filter((op) => kinds.includes(op)).length;
    const press = () => {
      actedThen = count(ACTS);
      sawThen = count(SEES);
      h.changed.length = 0;
      h.stop();
    };
    const result = await INSTANTS[instant]?.(h, press);
    expect(actedThen).not.toBe(-1);
    expect([count(ACTS), count(SEES)]).toEqual([actedThen, sawThen]);
    // Nothing stands, anywhere.
    expect([...h.live]).toEqual([]);
    expect(h.leases.grantView("s1") ?? {}).toEqual({});
    expect(h.leases.record("s1")).toBeNull();
    expect(h.leases.wholePcView("s1")).toBeNull();
    expect(h.view()).toBeNull();
    expect(h.leases.asksAgain("s1")).toBe(true);
    // The terminal's row reads this.
    expect(h.set.leaseView("s1").stopped?.by).toBe("kill-switch");
    expect(h.changed).toContain("s1");
    if (result !== undefined) {
      expect(result.isError).toBe(true);
      expect(result.content).toContain("the person pressed ⌃⌥⎋");
      expect(result.content).toContain("Do not try again");
    }
    await asksAboutEverything(h);
    h.leases.turnFinished("s1", h.state.turn);
    h.state.turn = "t9";
    await asksAboutEverything(h);
  });
});

// Between two steps the helper holds no token and no call runs: nobody could refuse the
// next step but the store, so its `kill` holds alone here. Mutation: `kill` that leaves
// `grants` → red, while every guard of a running call is in place.
test("between two steps the store's kill is the only guard", async () => {
  const h = await begun(true, false, "the app for the session");
  expect([...h.live]).toEqual([]);
  h.set.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" });
  h.state.answer = { allowed: false };
  const result = await h.type("w-mail");
  expect(h.asks.length).toBe(1);
  expect(h.ops).not.toContain("input");
  expect(result.content).toContain("declined");
});

/**
 * The keys pressed when this session had not used the desktop yet: the person reads «I will
 * open Notes» and presses at once. With the option on, only the stop can make it ask.
 */
describe("pressed before the session's first desktop call", () => {
  const typesUnasked = async (h: H, sessionId: string) => {
    h.asks.length = 0;
    const result = await h.call("desktop_type", { window: "w-notes", text: "x" }, sessionId);
    expect([result.isError, h.asks.length]).toEqual([undefined, 0]);
  };

  // Mutation: the kill that ends only the sessions that used the desktop → red.
  test("it asks about everything, and the terminal says who stopped it", async () => {
    for (const tell of [true, false]) {
      const h = harness({ auto: true, option: true });
      if (tell) h.set.sessionOpened("s1");
      h.stop();
      const view = h.set.leaseView("s1");
      expect(view.stopped?.by).toBe("kill-switch");
      expect(view.unasked).toBeUndefined();
      if (tell) expect(h.changed).toContain("s1");
      await asksAboutEverything(h);
      h.leases.turnFinished("s1", "t1");
      h.state.turn = "t2";
      await asksAboutEverything(h);
      expect(h.set.leaseView("s1").stopped?.by).toBe("kill-switch");
    }
  });

  test("a second session of the same tentacle asks too; an answer in the first is not its own", async () => {
    const h = await begun(true, true, "the app for the session");
    h.set.sessionOpened("s2");
    h.stop();
    h.state.turn = "t2";
    h.state.answer = { allowed: true, scope: "session" };
    expect((await h.type()).isError).toBeUndefined();
    // At once, and for the session: the next step of that app does not ask.
    await typesUnasked(h, "s1");
    await asksAboutEverything(h, "s2");
    await asksAboutEverything(h, "s3");
  });

  // Mutation: `opened` that does nothing → every later session pays for an old press → red.
  test("a session opened after the keys is not punished for them", async () => {
    const h = await begun(true, true, "the app for the session");
    h.stop();
    h.set.sessionOpened("s2");
    expect(h.set.leaseView("s2")).toEqual({ unasked: true });
    await typesUnasked(h, "s2");
    await asksAboutEverything(h);
    // The next press is about it too.
    h.stop();
    await asksAboutEverything(h, "s2");
  });

  test("a session that ended and begins again starts clean", async () => {
    const h = await begun(true, true, "the app for the session");
    h.stop();
    h.set.sessionEnded("s1");
    h.changed.length = 0;
    h.stop();
    expect(h.changed).toEqual([]);
    h.set.sessionOpened("s1");
    h.state.turn = "t2";
    await typesUnasked(h, "s1");
  });

  // Nobody pressed anything: what the helper lent is over, and these sessions had nothing.
  test("a helper that goes away leaves the sessions that never used it", async () => {
    const h = await begun(true, true, "the app for the session");
    h.set.sessionOpened("s2");
    h.set.helperExited();
    for (const id of ["s2", "s3"]) {
      expect(h.set.leaseView(id)).toEqual({ unasked: true });
      await typesUnasked(h, id);
    }
    await asksAboutEverything(h);
  });

  test("what stands in a session that made no call yet is over too", async () => {
    const h = harness({ auto: true, option: false });
    h.leases.remember("s1", "app", "Notes");
    h.stop();
    await asksAboutEverything(h);
  });

  test("so does a locked screen, or an app's window that closed", async () => {
    const h = harness({ auto: true, option: true });
    for (const reason of ["locked", "window-closed", "expired"]) h.stop(reason);
    await typesUnasked(h, "s1");
  });
});

/**
 * The keys at every single step of a call, also between an answer and the token it gives.
 * `n` counts the microtasks, so no instant is skipped.
 */
describe("at every microtask of a call", () => {
  const CALLS = [
    ["desktop_type", { window: "w-notes", text: "hello" }],
    ["desktop_do", { window: "w-notes", steps: [{ do: "type", text: "a" }], crop: true }],
    ["desktop_close", { window: "w-notes" }],
  ] as const;
  // Mutation: `armFor` without its last look → «minutes» arms a lease after the keys, and
  // the next steps of the turn go on → red.
  test.each(
    CALLS.flatMap((call) =>
      (Object.keys(GRANTS) as Grant[]).map((g) => [call[0], g, call[1]] as const),
    ),
  )("%s, answered with %s", async (name, grant, args) => {
    let pressedInside = 0;
    let answered = 0;
    for (let n = 0; n < 400; n++) {
      const h = harness({ auto: false, option: false });
      h.state.answer = GRANTS[grant];
      let over = false;
      const running = h.call(name, args).finally(() => {
        over = true;
      });
      for (let i = 0; i < n; i++) await Promise.resolve();
      if (over) break;
      pressedInside += 1;
      const acted = h.did.length;
      h.stop();
      const { content } = await running;
      if (!content.includes("the person pressed ⌃⌥⎋")) answered += 1;
      expect(h.did.length).toBe(acted);
      expect([...h.live]).toEqual([]);
      expect(h.leases.record("s1")).toBeNull();
      await asksAboutEverything(h);
    }
    expect(pressedInside).toBeGreaterThan(20);
    // Only the last steps, when the call had already said what it did.
    expect(answered).toBeLessThan(5);
  });
});

describe("what the stopped call says", () => {
  // Mutation: the batch's whole answer handed over → the window's text → red.
  test.each(["tree", "shot"])(
    "a batch tells its steps, never what it saw after them (pressed at its %s)",
    async (op) => {
      const h = await begun(true, false, "the app for the session");
      h.state.at = { op, run: () => h.stop() };
      const steps = [{ do: "type", text: "hello" }];
      const { content } = await h.call("desktop_do", { window: "w-notes", steps, crop: true });
      expect(h.state.at).toBeUndefined();
      expect(content).toContain("the person pressed ⌃⌥⎋");
      expect(content).toContain("did 1 of 1 step");
      expect(content).not.toContain("a secret");
      expect(content).not.toContain("elements");
    },
  );

  test("how much of a text went in, and no second try", async () => {
    const h = await begun(true, false, "the app for the session");
    h.state.typed = 3;
    h.state.at = { op: "input", run: () => h.stop() };
    const { content } = await h.type();
    expect(content).toContain("Do not try again");
    expect(content).toContain("typed the first 3 of 5");
  });

  test("a step that was done before the press is told, what was seen is not", async () => {
    const h = await begun(true, false, "the app for the session");
    h.state.at = { op: "windows", run: () => h.stop() };
    const launched = await h.call("desktop_launch", { app: "Notes" });
    expect(launched.content).toContain("the person pressed ⌃⌥⎋");
    expect(launched.content).toContain("launched Notes");
    const again = await begun(true, false, "the app for the session");
    again.state.at = { op: "windows", run: () => again.stop() };
    const listed = await again.call("desktop_windows", {});
    expect(listed.content).toContain("the person pressed ⌃⌥⎋");
    expect(listed.content).not.toContain("w-mail");
  });

  // Mutations: either line of `call.done` gone → the model is told nothing happened → red.
  test("keys pressed before a dialog's question, and a clipboard already written, are told", async () => {
    const h = await begun(false, false, "the app for the session");
    h.state.refuses = new DesktopHelperError("dialog_choice", "", {
      dialog: "Keep it?",
      buttons: 2,
      presses: [],
      text: "",
      done: 2,
    });
    h.state.at = { op: "ask", run: () => h.stop() };
    const keys = await h.call("desktop_keys", { window: "w-notes", keys: "down down enter" });
    expect(keys.content).toContain("Do not try again");
    expect(keys.content).toContain("the first 2 keys were already pressed");

    const copied = await begun(true, false, "the app for the session");
    copied.state.answer = { allowed: true, scope: "once" };
    copied.state.at = { op: "clipboard_write done", run: () => copied.stop() };
    const { content } = await copied.call("desktop_clipboard", { action: "write", text: "hi" });
    expect(content).toContain("Do not try again");
    expect(content).toContain("the text was already on the clipboard");
  });

  test("a question answered «yes» as the keys are pressed allows nothing", async () => {
    const h = harness({ auto: true, option: false });
    h.state.crossed = true;
    h.state.at = { op: "ask", run: () => h.stop() };
    expect((await h.type()).content).toContain("Do not try again");
    expect(h.ops).not.toContain("input");
    expect(h.leases.grantView("s1") ?? {}).toEqual({});
  });

  test("what a read brought back in that instant stays the person's", async () => {
    const h = await begun(true, true, "the app for the session");
    h.state.at = { op: "clipboard_read", run: () => h.stop() };
    const { content } = await h.call("desktop_clipboard", { action: "read" });
    expect(content).toContain("Do not try again");
    expect(content).not.toContain("secret");
  });

  // Mutation: `ready` without `uncut` → the act goes out on a dead token → red.
  test("pressed while the page is checked, right before the act: it is not even sent", async () => {
    const h = await begun(true, false, "once only");
    let pressed = false;
    const press = () => {
      pressed = true;
      h.stop();
    };
    h.state.at = {
      op: "ask",
      run: () => {
        h.state.at = { op: "page", run: press };
      },
    };
    const { content } = await h.type("w-web");
    expect(pressed).toBe(true);
    expect(content).toContain("Do not try again");
    expect(h.ops).not.toContain("input");
  });
});

describe("a helper that goes away", () => {
  // The keys pressed while no helper lives are heard by nobody: its end counts as them.
  test.each(rows)(
    "auto mode %p, option %p, %s: everything asks again",
    async (auto, opt, grant) => {
      const h = await begun(auto, opt, grant);
      h.live.clear();
      h.set.helperExited();
      expect(h.leases.grantView("s1") ?? {}).toEqual({});
      expect(h.set.leaseView("s1").stopped?.by).toBe("helper-exited");
      await asksAboutEverything(h);
    },
  );

  test("in the middle of a look: the look is not given, and the words do not blame the person", async () => {
    const h = await begun(true, true, "the app for the session");
    h.state.at = { op: "tree", run: () => h.set.helperExited() };
    const { content, isError } = await h.call("desktop_tree", { window: "w-notes" });
    expect(isError).toBe(true);
    expect(content).toContain("the desktop helper stopped");
    expect(content).not.toContain("the person pressed");
  });

  test("it is never replaced on purpose between two steps of a turn", async () => {
    // A look arms nothing: only the turn says the desktop is in use.
    const h = harness({ auto: true, option: false });
    h.state.answer = { allowed: true, scope: "once" };
    await h.call("desktop_tree", { window: "w-notes" });
    expect(h.leases.idle).toBe(false);
    h.leases.turnFinished("s1", "t1");
    expect(h.leases.idle).toBe(true);
    // A session that ends in the middle of its turn does not hold it back for ever.
    await h.call("desktop_tree", { window: "w-notes" });
    h.set.sessionEnded("s1");
    expect(h.leases.idle).toBe(true);
  });
});

describe("the other Stops", () => {
  // Without its tap the helper cannot hear a touch: nothing may go on as if it could.
  // Mutation: `controls-lost` out of `KILLS` → Mail goes on → red.
  test("the system takes the input watch: everything asks, and nobody is blamed", async () => {
    const h = await begun(true, true, "the app for the session");
    h.state.at = { op: "input", run: () => h.stop("controls-lost") };
    const { content } = await h.type();
    expect(content).toContain("the system turned off what lets the person stop you");
    expect(content).not.toContain("the person pressed");
    expect(h.set.leaseView("s1").stopped?.by).toBe("controls-lost");
    await asksAboutEverything(h);
  });

  /** Between two steps: is the session still allowed to go on, per app? */
  const askedNext = async (h: H) => {
    h.leases.turnFinished("s1", "t1");
    h.state.turn = "t2";
    h.state.answer = { allowed: false };
    const asked: Record<string, boolean> = {};
    for (const id of ["w-notes", "w-mail"]) {
      const before = h.asks.length;
      await h.type(id);
      asked[id] = h.asks.length > before;
    }
    return asked;
  };

  // The menu always offers Stop. Mutation: `*` with «menu» that ends only the consent → red.
  test.each(["while it holds the window", "with nothing armed"])(
    "the menu's Stop, %s, closes everything, as ⌃⌥⎋",
    async (how) => {
      const h = await begun(true, false, "the app for the session");
      if (how === "while it holds the window") await h.type();
      else expect([...h.live]).toEqual([]);
      h.stop("menu");
      expect(h.set.leaseView("s1").stopped?.by).toBe("stop");
      expect(await askedNext(h)).toEqual({ "w-notes": true, "w-mail": true });
    },
  );

  test("the menu's Stop during a pause closes everything too", async () => {
    const h = await begun(true, false, "the app for the session");
    h.state.at = { op: "input", run: h.touch };
    const running = h.type();
    await until(() => h.view() !== null);
    const token = h.view()?.pauseId ?? "";
    h.set.onHelperEvent({ event: "pause_answer", token, reason: "stop" });
    expect((await running).content).toContain("the person pressed Stop");
    expect(await askedNext(h)).toEqual({ "w-notes": true, "w-mail": true });
  });

  // As it is today, written down: the doc has the question for the owner.
  test("the phone's Stop takes back its own app; another app's session grant stays", async () => {
    const h = await begun(true, false, "the app for the session");
    await h.type();
    expect(h.set.stop("s1", h.leases.record("s1")?.id ?? "")).toBe(true);
    expect(await askedNext(h)).toEqual({ "w-notes": true, "w-mail": false });
  });

  // Mutation: the stop that forgets the one-shots → the text goes on → red.
  test("the phone's Stop of the whole computer stops the single act that is running", async () => {
    const h = await begun(true, false, "the whole computer");
    const consent = h.leases.wholePcView("s1")?.consentId ?? "";
    let left = -1;
    h.state.at = {
      op: "close",
      run: () => {
        expect(h.live.size).toBeGreaterThan(0);
        expect(h.set.stop("s1", consent)).toBe(true);
        left = h.live.size;
      },
    };
    const result = await h.call("desktop_close", { window: "w-notes" });
    expect(left).toBe(0);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("stopped by the user");
  });
});

describe("the phone's Stop of the whole computer, between two steps", () => {
  // Mutation: the consent's Stop that leaves the turn its loans → Mail goes on → red.
  test("the rest of the turn asks, also about an app allowed by itself", async () => {
    const h = await begun(true, true, "the whole computer");
    // The terminal draws the last news it got. Mutation: no news after the turn lost its
    // loans → it goes on saying that no app is asked about → red.
    let shown = h.set.leaseView("s1");
    h.state.news = () => {
      shown = h.set.leaseView("s1");
    };
    expect(h.set.stop("s1", h.leases.wholePcView("s1")?.consentId ?? "")).toBe(true);
    expect(shown).toEqual(h.set.leaseView("s1"));
    expect(shown.unasked).toBeUndefined();
    await asksAboutEverything(h);
  });
});

describe("the neighbours", () => {
  test("a plain touch still only pauses: every grant stays, and Resume goes on", async () => {
    const h = await begun(true, true, "the app for the session");
    h.state.at = { op: "input", run: h.touch };
    const running = h.type();
    await until(() => h.view() !== null);
    expect(await h.resume()).toEqual({ ok: true });
    expect((await running).content).toContain("then chose Resume");
    await h.type("w-mail");
    await h.type();
    expect(h.asks).toEqual([]);
    expect(h.leases.realEnd("s1")).toBeNull();
  });

  test("Resume after ⌃⌥⎋: there is nothing to resume", async () => {
    const h = await begun(true, false, "the app for the session");
    h.state.at = { op: "input", run: h.touch };
    const running = h.type();
    await until(() => h.view() !== null);
    const pause = h.view()?.pauseId ?? "";
    h.stop();
    await running;
    expect(await h.resume(pause)).toEqual({ ok: false, reason: "stale" });
    expect([...h.live]).toEqual([]);
    await asksAboutEverything(h);
  });

  // D5, as it is: the lock ends the consent; what the person allowed for the session stays.
  test("a locked screen leaves the session's grants, and the option", async () => {
    for (const grant of ["the app for the session", "the whole computer"] as const) {
      const h = await begun(true, false, grant);
      h.stop("locked");
      expect(h.leases.wholePcView("s1")).toBeNull();
      h.state.answer = { allowed: false };
      await h.type("w-mail");
      expect(h.asks).toEqual([]);
    }
    const h = await begun(true, true, "once only");
    h.stop("locked");
    expect(h.leases.asksAgain("s1")).toBe(false);
  });

  test("after it, one «for this session» is for that app alone; the option waits for auto mode", async () => {
    const h = await begun(true, true, "the app for the session");
    h.stop();
    h.state.turn = "t2";
    h.state.answer = { allowed: true, scope: "session" };
    await h.type();
    await h.type();
    expect(h.asks.length).toBe(1);
    await h.type("w-mail");
    expect(h.asks.length).toBe(2);
    h.set.autoOff("s1");
    await h.call("desktop_tree", { window: "w-cal" });
    expect(h.asks.length).toBe(2);
  });

  test("two sessions of one tentacle: both stop", async () => {
    const h = await begun(true, true, "the app for the session");
    h.leases.use("s2", "u1");
    h.leases.remember("s2", "app", "Mail");
    h.stop();
    expect(h.leases.grantView("s2") ?? {}).toEqual({});
    expect(h.leases.isRevoked("s2", "u1")).toBe(true);
    expect(h.leases.asksAgain("s2")).toBe(true);
  });

  // Two tentacles: macOS tells every program that registered the keys (the helper's test
  // `testTheKillKeysAreShared`), so each helper says `*` to its own, armed or not.
  test("two tentacles: the one that holds nothing stops as well", async () => {
    const acting = await begun(true, false, "the app for the session");
    const other = await begun(true, true, "the whole computer");
    for (const h of [acting, other]) h.stop();
    await asksAboutEverything(acting);
    await asksAboutEverything(other);
  });
});
