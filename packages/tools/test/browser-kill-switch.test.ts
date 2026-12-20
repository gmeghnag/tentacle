/**
 * ⌃⌥⎋ closes everything, the browser too (owner 2026-12-19). The REAL browser tools on a
 * real `DesktopLeases` with a fake hub. One table: the instant the keys are pressed × the
 * browser call that was running. After it nothing more reaches the browser, the open
 * question is withdrawn, the model hears who stopped it, and the next call, a read too,
 * waits for a person's new answer in this session.
 */
import { describe, expect, test } from "bun:test";
import { type HubOp, NO_EXTENSION_MESSAGE } from "@tentacle/browser";
import type {
  PermissionRequest,
  PermissionResponse,
  Tool,
  ToolContext,
  ToolResult,
} from "@tentacle/core";
import { until } from "../../client/test/support/fakes.ts";
import { createBrowserToolset } from "../src/browser.ts";
import { DesktopLeases } from "../src/desktop-leases.ts";

const PHONE = { kind: "device", deviceId: "d1" } as const;
const CLOSED = "tab 5 is not one of this session's tabs (or the user closed it)";
/** The ops that change something in the browser (a probe only looks). */
const ACTS = ["open", "click", "type", "scroll", "close"];

function harness(over: { readonly watch?: boolean; readonly submits?: boolean } = {}) {
  const state = {
    answer: { allowed: true, scope: "once" } as PermissionResponse,
    /** Runs once, inside the hub's next op of that name (or `watch`, `ask`), before it answers. */
    at: undefined as undefined | { readonly op: string; readonly run: () => void | Promise<void> },
    /** The «yes» was already on its way when the question was withdrawn. */
    crossed: false,
    closed: false,
    noChrome: false,
    launches: 0,
  };
  const ops: string[] = [];
  const asks: PermissionRequest[] = [];
  const watches: string[] = [];
  const kept: string[] = [];
  let n = 0;
  const hook = async (op: string) => {
    if (state.at?.op !== op) return;
    const { run } = state.at;
    state.at = undefined;
    await run();
  };
  const store = new DesktopLeases({
    now: () => 1_000,
    arm: async () => {},
    disarm: () => {},
    token: () => `w${++n}`,
    ...(over.watch === false
      ? {}
      : {
          pause: { show: () => {}, clear: () => {} },
          watch: {
            on: async (w) => {
              watches.push(w.watch);
              await hook("watch");
            },
            off: () => {},
          },
        }),
  });
  const nameOf = (op: HubOp) => `${op.op}${"probe" in op && op.probe === true ? ":probe" : ""}`;
  const set = createBrowserToolset({
    launchPollMs: 1,
    launchWaitMs: 50,
    backend: {
      launch: async () => {
        state.launches += 1;
        await hook("launch");
      },
      call: async (op) => {
        const name = nameOf(op);
        ops.push(name);
        await hook(name);
        if (state.noChrome && op.op === "open") {
          throw new Error(NO_EXTENSION_MESSAGE);
        }
        const facts = { tag: "button", name: "More", ...(over.submits ? { submits: true } : {}) };
        if (op.op === "open") return { tab: 5, url: op.url, title: "A", loading: false };
        if (op.op === "tabs")
          return { tabs: [{ id: 5, title: "a secret", url: "https://a.test/" }] };
        if (state.closed && "tab" in op && op.tab === 5) throw new Error(CLOSED);
        if (name.endsWith(":probe")) return { facts };
        if (op.op === "click" || op.op === "type") {
          return {
            facts,
            typed: "x",
            outcomes: [{ kind: "dialog", type: "alert", text: "a secret" }],
          };
        }
        if (op.op === "scroll") return { y: 1, maxY: 10, moved: 1 };
        if (op.op === "read") return { url: "https://a.test/", title: "A", text: "a secret" };
        if (op.op === "console") return { entries: [{ seq: 1, level: "log", text: "a secret" }] };
        if (op.op === "net") return { entries: [], next: 0 };
        if (op.op === "shot") return { data: PNG };
        return {};
      },
    },
    pause: () => store.browserPort("darwin"),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    autoApprove: "navigation+forms",
    ask: async (req, options) => {
      asks.push(req);
      await hook("ask");
      // As a hosted session: only `withdraw` takes a question back.
      return options?.withdraw?.aborted === true && !state.crossed
        ? { allowed: false, reason: "aborted" }
        : state.answer;
    },
  });
  const call = (
    name: string,
    input: unknown,
    turnId = "t1",
    sessionId = "s1",
  ): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === name) as Tool<unknown> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(tool.inputSchema.parse(input), {
      sessionId,
      turnId,
      signal: new AbortController().signal,
      env: {},
      toolCallId: "c",
      images: {
        putTool: async () => {
          kept.push("image");
          return { high: { ref: {} } };
        },
      },
    } as unknown as ToolContext);
  };
  const press = (reason = "hotkey") =>
    store.onHelperEvent({ event: "stopped", token: "*", reason });
  const acted = () => ops.filter((op) => ACTS.includes(op)).length;
  return { state, ops, asks, watches, kept, store, call, press, acted };
}
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
type H = ReturnType<typeof harness>;

/** Tab 5 open on a.test, and nothing asked since. */
async function opened(over: Parameters<typeof harness>[0] = {}): Promise<H> {
  const h = harness(over);
  await h.call("browser_open", { url: "https://a.test/" });
  h.store.turnFinished("s1", "t1");
  h.ops.length = 0;
  h.asks.length = 0;
  return h;
}

/** The person touches Chrome while an act is watched: a pause. */
const touch = (h: H): void =>
  h.store.onHelperEvent({
    event: "stopped",
    token: h.watches.at(-1) ?? "",
    reason: "user-input",
    input: "click",
  });

const CLICK = ["browser_click", { tab: 5, ref: "e1" }] as const;
const TYPE = ["browser_type", { tab: 5, ref: "e1", text: "x" }] as const;
const SCROLL = ["browser_scroll", { tab: 5 }] as const;
const CLOSE = ["browser_close", { tab: 5 }] as const;
const OPEN = ["browser_open", { url: "https://b.test/" }] as const;
const ACTING = [CLICK, TYPE, SCROLL, CLOSE, OPEN] as const;
const READS = [
  ["browser_tabs", {}],
  ["browser_read", { tab: 5 }],
  ["browser_net", { tab: 5, op: "list" }],
  ["browser_console", { tab: 5 }],
  ["browser_shot", { tab: 5 }],
] as const;

/** Every call asks, unmarked (no switch and no config may answer it), and does nothing on «no». */
async function asksAboutEverything(h: H, turn: string, sessionId = "s1"): Promise<void> {
  h.state.answer = { allowed: false };
  for (const [name, args] of [...ACTING, ...READS]) {
    h.asks.length = 0;
    h.ops.length = 0;
    const { isError } = await h.call(name, args, turn, sessionId);
    expect([name, isError, h.asks.length]).toEqual([name, true, 1]);
    expect(h.asks[0]).not.toHaveProperty("browserAuto");
    expect(h.asks[0]).not.toHaveProperty("browserConfigAuto");
    expect(h.asks[0]?.detail).toContain("you stopped everything");
    expect(h.ops.filter((op) => !op.endsWith(":probe") && op !== "claim")).toEqual([]);
  }
}

/** The instant, the call that runs then, and what had already gone to the browser. */
const INSTANTS: readonly (readonly [string, readonly [string, unknown], string])[] = [
  ["click:probe", CLICK, ""],
  ["type:probe", TYPE, ""],
  ["watch", CLICK, ""],
  ["watch", TYPE, ""],
  ["watch", SCROLL, ""],
  ["ask", CLICK, ""],
  ["ask", ["browser_type", { tab: 5, ref: "e1", text: "x", submit: true }], ""],
  ["ask", OPEN, ""],
  ["click", CLICK, "the click on tab 5"],
  ["type", TYPE, "the typing on tab 5"],
  ["scroll", SCROLL, "the scroll on tab 5"],
  ["close", CLOSE, "the closing of tab 5"],
  ["open", OPEN, "the opening of b.test"],
  ["tabs", READS[0], ""],
  ["read", READS[1], ""],
  ["net", READS[2], ""],
  ["console", READS[3], ""],
  ["shot", READS[4], ""],
];

describe.each([true, false])("the helper can watch: %p", (watch) => {
  // Mutations: no look at the kill before an op; the question left open; the answer as if
  // nothing had happened; the memory that only the turn holds → red.
  test.each(INSTANTS.filter(([at]) => watch || at !== "watch"))(
    "the keys at its %s: %p",
    async (at, [name, args], sent) => {
      const h = await opened({ watch, submits: at === "ask" });
      let actedThen = -1;
      h.state.at = {
        op: at,
        run: () => {
          actedThen = h.acted();
          h.press();
        },
      };
      const out = await h.call(name, args, "t2");
      expect(actedThen).not.toBe(-1);
      expect(h.acted()).toBe(actedThen);
      expect(out.isError).toBe(true);
      expect(out.content).toContain("the person pressed ⌃⌥⎋");
      expect(out.content).toContain("Do not try again");
      // What the page said after it is not handed over, nor kept.
      expect(out.content).not.toContain("secret");
      expect(out.image).toBeUndefined();
      expect(h.kept).toEqual([]);
      if (sent === "") expect(out.content).not.toContain("already");
      else expect(out.content).toContain(sent);
      await asksAboutEverything(h, "t2");
      h.store.turnFinished("s1", "t2");
      await asksAboutEverything(h, "t3");
    },
  );
});

test("a «yes» that crosses the keys allows nothing, now or later", async () => {
  const h = await opened({ submits: true });
  h.state.crossed = true;
  h.state.at = { op: "ask", run: () => h.press() };
  expect((await h.call(...CLICK, "t2")).content).toContain("Do not try again");
  expect(h.acted()).toBe(0);
  h.store.turnFinished("s1", "t2");
  await asksAboutEverything(h, "t3");
});

describe("between two calls, at rest, and before the first one", () => {
  test("between two calls of a turn that had neither the desktop nor a watch", async () => {
    const h = await opened();
    await h.call("browser_read", { tab: 5 }, "t2");
    h.press();
    await asksAboutEverything(h, "t2");
  });

  test("while nothing runs", async () => {
    const h = await opened();
    h.press();
    await asksAboutEverything(h, "t2");
  });

  // Mutation: the kill that only the sessions it knows keep → red.
  test("a session first seen after them asks too; one opened after them does not", async () => {
    const h = await opened();
    h.press();
    await asksAboutEverything(h, "u1", "s2");
    h.store.opened("s3");
    h.state.answer = { allowed: true, scope: "once" };
    h.asks.length = 0;
    const listed = await h.call("browser_tabs", {}, "v1", "s3");
    expect(listed.isError).toBeUndefined();
    expect(h.asks).toEqual([]);
  });
});

describe("the new answer", () => {
  test("one «yes» to a read: it goes on at once, and so do the next reads", async () => {
    const h = await opened();
    h.press();
    expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("a secret");
    expect(h.asks.map((a) => a.title)).toEqual(["Read tab 5 on https://a.test"]);
    await h.call("browser_shot", { tab: 5 }, "t2");
    expect(h.asks.length).toBe(1);
    // Scrolling never asks by itself: the answer was for the browser, not for that read.
    await h.call(...SCROLL, "t2");
    expect(h.asks.length).toBe(1);
  });

  test("in the turn that was stopped each act still asks; in the next one none does", async () => {
    const h = await opened();
    h.state.at = { op: "click:probe", run: () => h.press() };
    await h.call(...CLICK, "t2");
    for (const n of [1, 2]) {
      expect((await h.call(...SCROLL, "t2")).isError).toBeUndefined();
      expect(h.asks.length).toBe(n);
    }
    h.store.turnFinished("s1", "t2");
    await h.call(...SCROLL, "t3");
    expect(h.asks.length).toBe(2);
  });

  test("a session that ended and begins again starts clean", async () => {
    const h = await opened();
    h.press();
    h.store.forgetSession("s1");
    h.store.opened("s1");
    h.state.answer = { allowed: false };
    expect((await h.call("browser_tabs", {}, "t2")).isError).toBeUndefined();
  });

  // Mutation: the close without `unpaused` → the tab goes while the person has control → red.
  test("a touch while a close is being asked about holds it, as any act", async () => {
    const h = await opened();
    await h.call(...SCROLL, "t2");
    h.press();
    h.state.at = {
      op: "ask",
      run: async () => {
        touch(h);
        await h.store.answerPause("s1", h.store.pauseView("s1")?.pauseId ?? "", "resume", PHONE);
      },
    };
    expect((await h.call(...CLOSE, "t2")).content).toContain("then chose Resume");
    expect(h.ops).not.toContain("close");
  });

  test("in another session it changes nothing here", async () => {
    const h = await opened();
    await h.call("browser_tabs", {}, "u1", "s2");
    h.press();
    h.state.answer = { allowed: true, scope: "once" };
    await h.call("browser_tabs", {}, "u1", "s2");
    await asksAboutEverything(h, "t2");
  });

  test("an answer by a rule is not a person's", async () => {
    const h = await opened();
    h.press();
    h.state.answer = { allowed: true, scope: "once", autoApproved: "browser.autoApprove" };
    await h.call("browser_tabs", {}, "t2");
    await h.call("browser_tabs", {}, "t2");
    expect(h.asks.length).toBe(2);
  });

  test("«the whole computer» is an answer for the browser too", async () => {
    const h = await opened();
    h.press();
    h.store.grantWholePc("s1", 30);
    await h.call("browser_tabs", {}, "t2");
    expect(h.asks).toEqual([]);
  });

  test("with nobody to ask, nothing is read", async () => {
    const h = await opened();
    h.press();
    h.state.answer = { allowed: false, reason: "no-client" } as PermissionResponse;
    const out = await h.call("browser_read", { tab: 5 }, "t2");
    expect(out.isError).toBe(true);
    expect(h.ops).toEqual([]);
  });
});

describe("on the way to an open", () => {
  // Mutation: the reopen or Chrome's start without a look at the kill → red.
  test("the tab was closed: it is not opened again", async () => {
    const h = await opened();
    h.state.closed = true;
    h.state.at = { op: "read", run: () => h.press() };
    const out = await h.call("browser_read", { tab: 5 }, "t2");
    expect(out.content).toContain("the person pressed ⌃⌥⎋");
    expect(h.ops).toEqual(["read"]);
  });

  test("Chrome is not started, nor asked again once started", async () => {
    const h = await opened();
    h.state.noChrome = true;
    h.state.at = { op: "open", run: () => h.press() };
    await h.call("browser_open", { url: "https://a.test/" }, "t2");
    expect(h.state.launches).toBe(0);
    const again = await opened();
    again.state.noChrome = true;
    again.state.at = { op: "launch", run: () => again.press() };
    await again.call("browser_open", { url: "https://a.test/" }, "t2");
    expect(again.ops).toEqual(["open"]);
  });
});

/** `n` counts the microtasks of the call, so no instant is skipped. */
describe("at every microtask of a call", () => {
  const CALLS = [...ACTING, ...READS].flatMap(([name, args]) =>
    [true, false].map((seen) => [name, seen, args] as const),
  );
  test.each(CALLS)("%s, in a session already seen: %p", async (name, seen, args) => {
    let pressedInside = 0;
    let answered = 0;
    for (let n = 0; n < 400; n++) {
      const h = seen ? await opened({ submits: true }) : harness({ submits: true });
      let over = false;
      const running = h.call(name, args, "t2").finally(() => {
        over = true;
      });
      for (let i = 0; i < n; i++) await Promise.resolve();
      if (over) break;
      pressedInside += 1;
      const before = [h.ops.length, h.asks.length];
      h.press();
      const { content } = await running;
      // Nothing more goes to the browser, a look neither, and no new question opens.
      expect([h.ops.length, h.asks.length]).toEqual(before);
      if (!content.includes("the person pressed ⌃⌥⎋")) answered += 1;
      await asksAboutEverything(h, "t2");
      h.store.turnFinished("s1", "t2");
      await asksAboutEverything(h, "t3");
    }
    expect(pressedInside).toBeGreaterThan(4);
    // Only the last steps, when the call had already said what it did.
    expect(answered).toBeLessThan(5);
  });
});

describe("the neighbours", () => {
  const goesOn = async (h: H) => {
    h.state.answer = { allowed: false };
    for (const [name, args] of [SCROLL, ...READS]) await h.call(name, args, "t3");
    expect(h.asks).toEqual([]);
  };

  test("a touch still only pauses: after Resume nothing asks", async () => {
    const h = await opened();
    h.state.at = {
      op: "watch",
      run: () => touch(h),
    };
    const running = h.call(...SCROLL, "t2");
    await until(() => h.store.pauseView("s1") !== null);
    await h.store.answerPause("s1", h.store.pauseView("s1")?.pauseId ?? "", "resume", PHONE);
    expect((await running).content).toContain("then chose Resume");
    await goesOn(h);
  });

  test("a locked screen, a closed window, an expiry: the browser goes on", async () => {
    const h = await opened();
    for (const reason of ["locked", "window-closed", "expired"]) h.press(reason);
    await goesOn(h);
  });

  // Nobody pressed anything, and this session holds nothing the helper lent.
  test("a helper that goes away does not stop a session that never used it", async () => {
    const h = await opened({ watch: false });
    h.state.at = { op: "read", run: () => h.store.helperExited() };
    expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("a secret");
    await goesOn(h);
  });

  // Mutation: the kill that forgets the pauses → the call waits for a helper that is gone.
  test("a pause that a watch began ends with the helper", async () => {
    const h = await opened();
    h.state.at = { op: "watch", run: () => touch(h) };
    const running = h.call(...SCROLL, "t2");
    await until(() => h.store.pauseView("s1") !== null);
    h.store.helperExited();
    expect((await running).content).toContain("the desktop helper stopped");
    expect(h.store.pauseView("s1")).toBeNull();
  });

  test("with a watch open on it, its end counts, and nobody is blamed", async () => {
    const h = await opened();
    h.state.at = { op: "watch", run: () => h.store.helperExited() };
    const out = await h.call(...CLICK, "t2");
    expect(out.content).toContain("the desktop helper stopped");
    expect(out.content).not.toContain("the person pressed");
    expect(h.acted()).toBe(0);
    await h.call("browser_tabs", {}, "t2");
    expect(h.asks.at(-1)?.detail).not.toContain("you stopped");
    expect(h.asks.length).toBe(1);
  });
});
