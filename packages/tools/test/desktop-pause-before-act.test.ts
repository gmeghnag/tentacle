/**
 * Review of feat/desktop-whole-pc P1-P4, finding 1: a touch that lands after a tool
 * call began and BEFORE its act is a pause like any other. No token is made while the
 * session is paused, nothing is sent, and the call waits for the person's answer.
 * Every moment of a call, for a window's lease and for a one-shot, for each tool.
 */
import { describe, expect, test } from "bun:test";
import type {
  PermissionRequest,
  PermissionResponse,
  Tool,
  ToolContext,
  ToolResult,
} from "@tentacle/core";
import { poll, until } from "../../client/test/support/fakes.ts";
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
const WINDOWS = [win("w-notes", "Notes"), win("w-mail", "Mail"), win("w-web", "Safari")];
const ACTS: readonly string[] = ["input", "focus", "launch", "close", "clipboard_write"];

function harness(over: { readonly auto?: boolean; readonly option?: boolean } = {}) {
  const state = {
    turn: "t1",
    answer: (_: PermissionRequest): PermissionResponse => ({ allowed: true, scope: "session" }),
    /** Runs once, inside the helper's next call of that op, before it answers. */
    at: undefined as undefined | { readonly op: string; readonly run: () => void | Promise<void> },
    /** Runs at every helper call, arm, question and wait, with how many came before. */
    each: undefined as undefined | ((n: number) => void),
    calls: 0,
    /** How often a call waited to hear why its token died (`stopCause`). */
    eventWaits: 0,
  };
  const sent: string[] = [];
  const asks: PermissionRequest[] = [];
  /** Tokens the helper holds now. */
  const live = new Set<string>();
  let page = 0;
  const hook = async (op: string) => {
    state.each?.(state.calls++);
    const { at } = state;
    if (at?.op !== op) return;
    state.at = undefined;
    await at.run();
  };
  const leases = new DesktopLeases({
    now: () => 1_000,
    arm: async (arm: DesktopArm) => {
      sent.push(`arm:${arm.kind}`);
      live.add(arm.token);
      arming.token = arm.token;
      await hook("arm");
      return {};
    },
    disarm: (token) => void live.delete(token),
    // Only the short wait for an event runs; a lease or a pause never times out here.
    schedule: (run, ms) => {
      if (ms > 20) return 0;
      state.eventWaits += 1;
      return setTimeout(run, ms);
    },
    unschedule: (timer) => clearTimeout(timer as Timer),
    stopCauseMs: 20,
    pause: { show: () => {}, clear: () => {} },
  });
  const arming = { token: "" };
  const set = createDesktopToolset({
    backend: {
      call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
        await hook(op);
        if (op === "windows") return { windows: WINDOWS, displays: [] };
        if (op === "page") {
          page += 20;
          const app = WINDOWS.find((w) => w.id === args.window)?.app;
          return { window: args.window, app, title: "", pages: ["https://example.test/"] };
        }
        if (op === "resolve") return { app: { name: args.app } };
        if (ACTS.includes(op)) {
          if (!live.has(String(args.token))) throw new DesktopHelperError("stopped", "");
          sent.push(op);
        }
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    ...(over.option === true ? { autoAllowApps: true } : {}),
    now: () => 1_000,
    elapsed: () => page,
    sleep: async (ms) => {
      page += ms;
      await hook("sleep");
    },
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asks.push(req);
      await hook("ask");
      return state.answer(req);
    },
    auto: () => over.auto !== false,
    own: () => true,
    autoEpoch: () => 0,
  });
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === name) as Tool<never> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(
      args as never,
      {
        sessionId: "s1",
        turnId: state.turn,
        signal: new AbortController().signal,
        env: {},
        toolCallId: "c",
      } as unknown as ToolContext,
    );
  };
  /** The person touches the app: the helper drops every token, `token` first. */
  const touch = (token: string | null) => {
    if (token === null) throw new Error("no token to touch");
    const dropped = [token, ...[...live].filter((other) => other !== token)];
    live.clear();
    for (const one of dropped) {
      set.onHelperEvent({ event: "stopped", token: one, reason: "user-input", input: "click" });
    }
  };
  const view = () => leases.pauseView("s1");
  const answer = (how: "resume" | "stop") =>
    set.answerPause("s1", view()?.pauseId ?? "", how, PHONE);
  /** Notes allowed for the session, its window's loan open. */
  const lent = async () => {
    await call("desktop_focus", { window: "w-notes" });
    await call("desktop_focus", { window: "w-notes" });
    expect(leases.tokenOf("s1")).not.toBeNull();
    state.answer = () => ({ allowed: true, scope: "once" });
    sent.length = 0;
    asks.length = 0;
  };
  return { state, sent, asks, live, arming, leases, set, call, touch, view, answer, lent };
}
type H = ReturnType<typeof harness>;

/** The call waits, nothing is live or sent; a Resume ends it «not performed». */
async function waits(h: H, running: Promise<ToolResult>): Promise<void> {
  let over = false;
  void running.then(() => {
    over = true;
  });
  await until(() => h.view() !== null || over);
  // Time for a wrong build to go on and act.
  await poll(() => over, 30);
  expect(h.sent.filter((op) => ACTS.includes(op))).toEqual([]);
  expect(over).toBe(false);
  expect([...h.live]).toEqual([]);
  expect(h.view()).not.toBeNull();
  expect(await h.answer("resume")).toEqual({ ok: true });
  const result = await running;
  expect(result.content).toContain("This action was not performed");
  expect(result.content).toContain("(click)");
  expect(h.sent.filter((op) => ACTS.includes(op))).toEqual([]);
}

const TOOLS: readonly (readonly [string, Record<string, unknown>])[] = [
  ["desktop_type", { window: "w-notes", text: "x" }],
  ["desktop_keys", { window: "w-notes", keys: "a" }],
  ["desktop_focus", { window: "w-notes" }],
  // One-shots: an unusual chord, a close, a launch, the clipboard.
  ["desktop_keys", { window: "w-notes", keys: "cmd+v" }],
  ["desktop_close", { window: "w-notes" }],
  ["desktop_launch", { app: "Notes" }],
  ["desktop_clipboard", { action: "write", text: "x" }],
  ["desktop_do", { window: "w-notes", steps: [{ do: "type", text: "x" }], look: "none" }],
];
const named = TOOLS.map(([name, args]) => [`${name} ${JSON.stringify(args)}`, name, args] as const);

describe("a touch before the act pauses it", () => {
  // Mutation: no look at the pause in `armFor` → an act → red.
  test.each(named.filter(([, name]) => name !== "desktop_clipboard"))(
    "while its first look runs: %s",
    async (_n, name, args) => {
      const h = harness();
      await h.lent();
      const op = name === "desktop_launch" ? "resolve" : "windows";
      h.state.at = { op, run: () => h.touch(h.leases.tokenOf("s1")) };
      await waits(h, h.call(name, args));
    },
  );

  test.each([
    ["auto mode off and the app allowed for the session", { auto: false }],
    ["the option on", { option: true }],
  ] as const)("with %s", async (_n, over) => {
    const h = harness(over);
    await h.lent();
    h.state.at = { op: "windows", run: () => h.touch(h.leases.tokenOf("s1")) };
    await waits(h, h.call("desktop_type", { window: "w-notes", text: "x" }));
  });

  // Only a browser's page is checked: before the decision, and again right before the act.
  test.each([
    ["desktop_type", { text: "x" }],
    ["desktop_keys", { keys: "a" }],
    ["desktop_focus", {}],
    ["desktop_close", {}],
  ] as const)(
    "while the page is checked, before the token and after it: %s",
    async (name, args) => {
      for (const armed of [false, true]) {
        const h = harness();
        await h.lent();
        const page = (token: () => string | null) => ({ op: "page", run: () => h.touch(token()) });
        h.state.at = armed
          ? {
              op: "arm",
              run: () => {
                h.state.at = page(() => h.arming.token);
              },
            }
          : page(() => h.leases.tokenOf("s1"));
        await waits(h, h.call(name, { window: "w-web", ...args }));
        expect(h.state.at).toBeUndefined();
      }
    },
  );

  test.each([
    ["desktop_focus", { window: "w-mail" }],
    ["desktop_type", { window: "w-mail", text: "x" }],
    ["desktop_keys", { window: "w-mail", keys: "cmd+v" }],
    ["desktop_launch", { app: "Mail" }],
  ] as const)("while its question about another app is open: %s", async (name, args) => {
    const h = harness();
    await h.lent();
    h.state.at = { op: "ask", run: () => h.touch(h.leases.tokenOf("s1")) };
    const running = h.call(name, args);
    await until(() => h.asks.length === 1);
    await waits(h, running);
  });

  // Mutation: the pause not looked at again after the arm → red.
  test.each(named)("on the very token being armed: %s", async (_n, name, args) => {
    const h = harness();
    await h.lent();
    h.leases.turnFinished("s1", "t1");
    h.state.turn = "t2";
    h.state.at = { op: "arm", run: () => h.touch(h.arming.token) };
    await waits(h, h.call(name, args));
  });

  test("on the old window's token while the next window's is armed", async () => {
    const h = harness();
    h.state.answer = () => ({ allowed: true, scope: "session" });
    await h.call("desktop_focus", { window: "w-mail" });
    await h.lent();
    h.state.at = { op: "arm", run: () => h.touch(h.leases.tokenOf("s1")) };
    await waits(h, h.call("desktop_focus", { window: "w-mail" }));
  });

  test("a pause resumed before the call came to act: it still does not act", async () => {
    const h = harness();
    await h.lent();
    h.state.at = {
      op: "windows",
      run: async () => {
        h.touch(h.leases.tokenOf("s1"));
        await h.answer("resume");
        h.sent.length = 0;
      },
    };
    const result = await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(result.content).toContain("This action was not performed");
    expect(h.sent).toEqual([]);
    // The next call is a new look, and runs on the loan that came back.
    await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(h.sent).toEqual(["input"]);
  });

  test("a batch paused while it waits between two steps does not go on", async () => {
    const h = harness();
    await h.lent();
    h.state.at = { op: "sleep", run: () => h.touch(h.leases.tokenOf("s1")) };
    const running = h.call("desktop_do", {
      window: "w-notes",
      look: "none",
      steps: [
        { do: "type", text: "one" },
        { do: "type", text: "two", wait: 50 },
      ],
    });
    await until(() => h.view() !== null);
    expect(h.sent).toEqual(["input"]);
    await h.answer("resume");
    await running;
    expect(h.sent.filter((op) => op === "input")).toEqual(["input"]);
  });
});

// Mutation: any one look at the pause or the stop removed, if nothing else holds → red.
describe("at every moment of a call, one after the other", () => {
  const all = [
    ...named,
    ...named
      .filter(([, , args]) => "window" in args)
      .map(([n, name, args]) => [`${n} in a browser`, name, { ...args, window: "w-web" }] as const),
  ];
  test.each(all)("a touch, a ⌃⌥⎋, a ⌃⌥⎋ with nothing armed: %s", async (_n, name, args) => {
    for (const how of ["touch", "stop", "stop, nothing armed"] as const) {
      for (let moment = 0, ended = false; !ended; moment += 1) {
        const h = harness();
        await h.lent();
        h.leases.remember("s1", "app", "Safari");
        h.state.answer = () => ({ allowed: how === "touch", scope: "once" });
        if (how === "stop, nothing armed") {
          h.leases.turnFinished("s1", "t1");
          h.state.turn = "t2";
        }
        h.state.calls = 0;
        let actsThen = -1;
        const acts = () => h.sent.filter((op) => ACTS.includes(op)).length;
        h.state.each = (n) => {
          if (n !== moment) return;
          actsThen = acts();
          const token = [...h.live][0] ?? null;
          if (how === "touch" && token !== null) return h.touch(token);
          // As the helper says it: each token it held, then everything.
          const held = [...h.live, "*"];
          h.live.clear();
          for (const one of held) {
            h.set.onHelperEvent({ event: "stopped", token: one, reason: "hotkey" });
          }
        };
        const running = h.call(name, args);
        let over = false;
        void running.then(() => {
          over = true;
        });
        await until(() => over || h.view() !== null);
        if (h.view() !== null) await h.answer("resume");
        await running;
        ended = actsThen === -1;
        if (!ended) expect([how, moment, acts()]).toEqual([how, moment, actsThen]);
      }
    }
  });
});

describe("the neighbours", () => {
  test("a Stop during the window list: nothing is done and the turn is not lent", async () => {
    const h = harness();
    await h.lent();
    h.state.at = {
      op: "windows",
      run: () => h.leases.close("s1", "stop"),
    };
    h.state.answer = () => ({ allowed: false });
    const result = await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(h.asks.length).toBe(1);
    expect(result.isError).toBe(true);
    expect(h.sent).toEqual([]);
  });

  // Mutation: no look at a Stop after the arm → a loan in a stopped turn → red.
  test("a Stop while a token is being armed: nothing is done, nothing stays armed", async () => {
    const h = harness();
    await h.lent();
    h.leases.remember("s1", "app", "Mail");
    h.state.at = { op: "arm", run: () => h.leases.close("s1", "stop") };
    const result = await h.call("desktop_type", { window: "w-mail", text: "x" });
    expect(result.isError).toBe(true);
    expect(h.sent.filter((op) => ACTS.includes(op))).toEqual([]);
    expect(h.leases.tokenOf("s1")).toBeNull();
    expect([...h.live]).toEqual([]);
  });

  test("waiting, then Stop: the call is not done, and nothing was sent", async () => {
    const h = harness();
    await h.lent();
    h.state.at = { op: "windows", run: () => h.touch(h.leases.tokenOf("s1")) };
    const running = h.call("desktop_type", { window: "w-notes", text: "x" });
    await until(() => h.view() !== null);
    await h.answer("stop");
    const result = await running;
    expect(result.isError).toBe(true);
    expect(result.content).toContain("stopped by the user");
    expect(h.sent).toEqual([]);
  });

  // LOW 4: an act held before it was sent has no token to ask about. Mutation: `sent` not
  // looked at in `act` → it waits for an event about its token that never comes, and
  // then ends the loan → red.
  test("held before it was sent, then Stop: it waits for no news of its own token", async () => {
    let held = 0;
    for (let k = 0, more = true; more; k++) {
      const h = harness();
      await h.lent();
      const other = await h.leases.armOnce("s1", undefined, 1_000, "t1", true);
      h.sent.length = 0;
      more = false;
      h.state.calls = 0;
      h.state.each = (n) => {
        if (n !== k) return;
        more = true;
        // Another token's touch (a browser act's watch): this call's own is never named.
        h.set.onHelperEvent({ event: "stopped", token: other, reason: "user-input" });
      };
      const running = h.call("desktop_focus", { window: "w-web" });
      const first = await Promise.race([
        running.then(() => "done"),
        until(() => h.view() !== null),
      ]);
      if (first === "done") continue;
      await h.answer("stop");
      expect((await running).content).toContain("stopped by the user");
      if (h.sent.includes("focus")) continue;
      held += 1;
      expect(h.state.eventWaits).toBe(0);
    }
    expect(held).toBeGreaterThan(2);
  });

  test("no touch: the act runs, with no question", async () => {
    const h = harness();
    await h.lent();
    await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(h.sent).toEqual(["input"]);
    expect(h.asks).toEqual([]);
  });

  test("the window closes while its token is being armed: nothing is done on the dead token", async () => {
    const h = harness();
    await h.lent();
    h.leases.turnFinished("s1", "t1");
    h.state.turn = "t2";
    h.state.at = {
      op: "arm",
      run: () =>
        h.set.onHelperEvent({ event: "stopped", token: h.arming.token, reason: "window-closed" }),
    };
    const result = await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(result.isError).toBe(true);
    expect(h.sent).toEqual(["arm:lease"]);
    expect(h.leases.tokenOf("s1")).toBeNull();
    expect([...h.live]).toEqual([]);
  });

  test("paused and resumed while its token was being armed: it does not act", async () => {
    const h = harness();
    await h.lent();
    h.leases.turnFinished("s1", "t1");
    h.state.turn = "t2";
    h.state.at = {
      op: "arm",
      run: async () => {
        h.touch(h.arming.token);
        await h.answer("resume");
      },
    };
    const result = await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(result.content).toContain("This action was not performed");
    expect(h.sent).toEqual(["arm:lease", "arm:lease"]);
    // Only the loan that came back is live.
    expect([...h.live]).toEqual([h.leases.tokenOf("s1") ?? ""]);
  });

  test("more minutes answered after the touch do not give the token back its life", async () => {
    const h = harness();
    await h.lent();
    const token = h.leases.tokenOf("s1") ?? "";
    h.state.at = {
      op: "arm",
      run: () => {
        h.touch(token);
        h.live.add(token);
      },
    };
    expect(h.leases.extend("s1", h.leases.record("s1")?.id ?? "", PHONE).ok).toBe(true);
    await until(() => h.view() !== null);
    await until(() => h.live.size === 0);
  });

  // Mutation: the pause after a dialog's refusal not looked at → «that lease is gone» → red.
  test.each([0, 1])(
    "a touch between a dialog's refusal and the press, %d keys done",
    async (done) => {
      const h = harness();
      await h.lent();
      h.state.at = {
        op: "input",
        run: () => {
          h.touch(h.leases.tokenOf("s1"));
          throw new DesktopHelperError("dialog_choice", "", {
            dialog: "",
            buttons: 2,
            presses: [{ label: "Delete", id: "", default: false, cancel: false }],
            text: "Delete?",
            done,
          });
        },
      };
      const running = h.call("desktop_keys", { window: "w-notes", keys: "a b" });
      await until(() => h.view() !== null);
      await h.answer("resume");
      expect((await running).content).toContain(
        done === 0 ? "This action was not performed" : "interrupted, may be partial",
      );
      expect(h.sent).toEqual(["arm:lease"]);
    },
  );

  // The store alone, which is the guard that holds if a tool forgets to look.
  test("the store makes no token while paused, for a lease or a one-shot", async () => {
    const h = harness();
    await h.lent();
    h.touch(h.leases.tokenOf("s1"));
    await expect(h.leases.armOnce("s1", undefined, 1_000, "t1")).rejects.toThrow("paused");
    const window = { app: "Notes", id: "w-notes", title: "" };
    const ctx = { sessionId: "s1", turnId: "t1", now: 1_000, neverCapture: [] };
    await expect(h.leases.openImplicit({ op: "type", window }, ctx)).rejects.toThrow("paused");
    expect(h.sent).toEqual([]);
    expect([...h.live]).toEqual([]);
  });
});

describe("while Resume is arming (finding 4)", () => {
  /** Paused, then Resume: `run` happens while the helper arms. */
  const resuming = async (h: H, run: (leaseId: string, pauseId: string) => unknown) => {
    await h.lent();
    const lease = h.leases.record("s1")?.id ?? "";
    h.touch(h.leases.tokenOf("s1"));
    const pause = h.view()?.pauseId ?? "";
    h.state.at = { op: "arm", run: () => void run(lease, pause) };
    return h.answer("resume");
  };
  const ended = async (h: H) => {
    expect([...h.live]).toEqual([]);
    expect(h.leases.tokenOf("s1")).toBeNull();
    h.sent.length = 0;
    await h.call("desktop_type", { window: "w-notes", text: "x" });
    expect(h.asks.length).toBe(1);
  };

  const stops: readonly (readonly [string, (h: H, lease: string, pause: string) => unknown])[] = [
    ["the phone's Stop on the lease", (h, lease) => h.set.stop("s1", lease)],
    ["a Stop on the pause", (h, _l, pause) => h.set.answerPause("s1", pause, "stop", PHONE)],
    ["⌃⌥⎋", (h) => h.set.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" })],
    [
      "⌃⌥⎋ on the token being armed",
      (h) => h.set.onHelperEvent({ event: "stopped", token: h.arming.token, reason: "hotkey" }),
    ],
  ];
  test.each(stops)("%s is a stop: no token, and the next act asks", async (_n, stop) => {
    const h = harness();
    let said: unknown;
    const answer = await resuming(h, (lease, pause) => {
      said = stop(h, lease, pause);
    });
    if (typeof said === "boolean") expect(said).toBe(true);
    expect(answer.ok).toBe(false);
    expect(h.leases.realEnd("s1")).not.toBeNull();
    await ended(h);
  });

  // The app allowed by itself too, as in the review: the consent's Stop is still a stop.
  test("the phone's Stop on the whole-computer consent", async () => {
    const h = harness();
    h.leases.grantWholePc("s1");
    const consent = h.leases.wholePcView("s1")?.consentId ?? "";
    const answer = await resuming(h, () => expect(h.set.stop("s1", consent)).toBe(true));
    expect(answer.ok).toBe(false);
    await ended(h);
  });

  test("the turn's end: nothing comes back", async () => {
    const h = harness();
    const answer = await resuming(h, () => h.leases.turnFinished("s1", "t1"));
    expect(answer.ok).toBe(false);
    expect(h.leases.tokenOf("s1")).toBeNull();
    expect([...h.live]).toEqual([]);
  });

  test("a touch on the token being armed pauses again; a second Resume gives the loan back", async () => {
    const h = harness();
    await h.lent();
    h.touch(h.leases.tokenOf("s1"));
    const waiting = h.call("desktop_type", { window: "w-notes", text: "x" });
    const first = h.view()?.pauseId;
    h.state.at = { op: "arm", run: () => h.touch(h.arming.token) };
    await h.answer("resume");
    expect(h.view()).not.toBeNull();
    expect(h.view()?.pauseId).not.toBe(first);
    expect(h.leases.tokenOf("s1")).toBeNull();
    expect([...h.live]).toEqual([]);
    expect(await h.answer("resume")).toEqual({ ok: true });
    expect((await waiting).content).toContain("This action was not performed");
    expect(h.leases.tokenOf("s1")).not.toBeNull();
  });

  // Review of the fixes after P1 to P4, LOW 4. Mutation: the guard on a pause already
  // resuming taken out → a second arm goes out → red.
  test("a second Resume of the same pause is stale, and arms nothing more", async () => {
    const h = harness();
    let again: unknown;
    const answer = await resuming(h, async (_l, pause) => {
      again = h.leases.answerPause("s1", pause, "resume", PHONE);
    });
    expect(await again).toEqual({ ok: false, reason: "stale" });
    expect(answer).toEqual({ ok: true });
    expect(h.sent).toEqual(["arm:lease"]);
    expect([...h.live]).toEqual([h.leases.tokenOf("s1") ?? ""]);
  });

  // LOW 2: paused, Resume, a touch on the token being armed, and the new pause answered
  // before the helper answered the first arm. Mutation: the new pause does not take over
  // the old one → after Resume the call waits for ever; after Stop the store keeps a loan
  // the helper does not have → red.
  test.each(["resume", "stop"] as const)(
    "a touch on the token being armed, then %s before that arm answers: the call ends once",
    async (how) => {
      const h = harness();
      await h.lent();
      h.touch(h.leases.tokenOf("s1"));
      const waiting = h.call("desktop_type", { window: "w-notes", text: "x" });
      const pauseId = h.view()?.pauseId ?? "";
      h.state.at = {
        op: "arm",
        run: async () => {
          h.touch(h.arming.token);
          expect(h.view()?.pauseId).not.toBe(pauseId);
          expect(await h.answer(how)).toEqual({ ok: true });
        },
      };
      expect(await h.leases.answerPause("s1", pauseId, "resume", PHONE)).toEqual({
        ok: false,
        reason: "stale",
      });
      const result = await Promise.race([waiting, Bun.sleep(1_000).then(() => "still waiting")]);
      expect(typeof result === "string" ? result : result.content).toContain(
        how === "resume" ? "This action was not performed" : "stopped by the user",
      );
      const token = h.leases.tokenOf("s1");
      expect([...h.live]).toEqual(token === null ? [] : [token]);
      expect(token === null).toBe(how === "stop");
      expect(h.view()).toBeNull();
    },
  );

  test("a call that starts meanwhile waits for the Resume, and makes no second token", async () => {
    const h = harness();
    let meanwhile: Promise<ToolResult> | undefined;
    const answer = await resuming(h, () => {
      meanwhile = h.call("desktop_type", { window: "w-notes", text: "x" });
    });
    expect(answer).toEqual({ ok: true });
    expect((await meanwhile)?.content).toContain("This action was not performed");
    expect(h.sent).toEqual(["arm:lease"]);
  });
});
