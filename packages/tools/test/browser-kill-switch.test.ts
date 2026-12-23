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
    now: 1_000,
  };
  const ops: string[] = [];
  const asks: PermissionRequest[] = [];
  const watches: string[] = [];
  const kept: string[] = [];
  let wakes = 0;
  let n = 0;
  const hook = async (op: string) => {
    if (state.at?.op !== op) return;
    const { run } = state.at;
    state.at = undefined;
    await run();
  };
  const store = new DesktopLeases({
    now: () => state.now,
    arm: async () => {},
    disarm: () => {},
    token: () => `w${++n}`,
    wake: () => {
      wakes += 1;
    },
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
    signal = new AbortController().signal,
  ): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === name) as Tool<unknown> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(tool.inputSchema.parse(input), {
      sessionId,
      turnId,
      signal,
      env: {},
      toolCallId: "c",
      images: {
        putTool: async () => {
          await hook("put");
          kept.push("image");
          return { high: { ref: {} } };
        },
      },
    } as unknown as ToolContext);
  };
  const press = (reason = "hotkey") =>
    store.onHelperEvent({ event: "stopped", token: "*", reason });
  const acted = () => ops.filter((op) => ACTS.includes(op)).length;
  const describe = (name: string) => tools.find((t) => t.name === name)?.description ?? "";
  return {
    state,
    ops,
    asks,
    watches,
    kept,
    store,
    call,
    press,
    acted,
    describe,
    wakes: () => wakes,
  };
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
const TRACE = ["browser_net", { tab: 5, op: "start" }] as const;
const UNTRACE = ["browser_net", { tab: 5, op: "stop" }] as const;
const OPEN = ["browser_open", { url: "https://b.test/" }] as const;
const ACTING = [CLICK, TYPE, SCROLL, CLOSE, OPEN, TRACE, UNTRACE] as const;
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
    expect(h.asks[0]?.human).toBe(true);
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
  ["net", TRACE, "the start of tab 5's tracing"],
  ["net", UNTRACE, "the stop of tab 5's tracing"],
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
      // Only a rule's answer is watched (a person's is not): every act asks now
      // (browser-asks-simplify D2), so the auto-accept answers it here.
      if (at === "watch")
        h.state.answer = { allowed: true, scope: "once", autoApproved: "autoAccept" };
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
  // Mutation: a «yes» to a read that answers for the acts → red.
  test.each(ACTING.map((act) => [act[0], act] as const))(
    "one «yes» to a read opens reading, and %s asks on its own",
    async (_name, act) => {
      const h = await opened();
      h.press();
      expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("a secret");
      expect(h.asks.map((a) => a.title)).toEqual(["Read tab 5 on https://a.test"]);
      expect(h.asks[0]?.detail).toContain("a yes opens reading only");
      for (const [name, args] of READS) await h.call(name, args, "t2");
      expect(h.asks.length).toBe(1);
      h.state.answer = { allowed: false };
      h.ops.length = 0;
      expect((await h.call(act[0], act[1], "t2")).isError).toBe(true);
      expect(h.asks.length).toBe(2);
      expect(h.asks[1]?.detail).toContain("a yes opens the browser again");
      expect(h.asks[1]?.human).toBe(true);
      expect(h.ops.filter((op) => !op.endsWith(":probe"))).toEqual([]);
      // A «no» to an act closes no reading.
      await h.call("browser_read", { tab: 5 }, "t2");
      expect(h.asks.length).toBe(2);
    },
  );

  test("one «yes» to an act gives the browser back, reading too", async () => {
    const h = await opened();
    h.press();
    await h.call(...SCROLL, "t2");
    expect(h.asks.length).toBe(1);
    for (const [name, args] of [SCROLL, ...READS]) await h.call(name, args, "t2");
    expect(h.asks.length).toBe(1);
  });

  // Opening it again is an act: the «yes» to the read does not cover it.
  test("a read whose tab was closed asks before it opens it again", async () => {
    const h = await opened();
    h.state.closed = true;
    h.press();
    h.state.at = {
      op: "read",
      run: () => {
        h.state.answer = { allowed: false };
      },
    };
    expect((await h.call("browser_read", { tab: 5 }, "t2")).isError).toBe(true);
    expect(h.asks.map((a) => a.title)).toEqual([
      "Read tab 5 on https://a.test",
      "Reopen https://a.test (tab 5 was closed)",
    ]);
    expect(h.ops).toEqual(["read"]);
  });

  test("in the turn that was stopped the question says that each action still asks", async () => {
    const h = await opened();
    h.state.at = { op: "click:probe", run: () => h.press() };
    await h.call(...CLICK, "t2");
    await h.call(...SCROLL, "t2");
    expect(h.asks[0]?.detail).toContain("until this turn ends every action still asks");
  });

  describe("reads sent together", () => {
    const together = (h: H) =>
      Promise.all(READS.slice(0, 3).map(([name, args]) => h.call(name, args, "t2")));

    // Mutation: one question per read → three → red.
    test.each([true, false])("one question, whose answer (%p) is for all", async (allowed) => {
      const h = await opened();
      h.press();
      h.state.answer = allowed ? { allowed, scope: "once" } : { allowed };
      h.state.at = { op: "ask", run: () => Bun.sleep(5) };
      const outs = await together(h);
      expect(h.asks.length).toBe(1);
      expect(outs.map((o) => o.isError === true)).toEqual([!allowed, !allowed, !allowed]);
      if (!allowed) expect(h.ops).toEqual([]);
    });

    test("the keys take it away for all of them, and the next read asks", async () => {
      const h = await opened();
      h.press();
      h.state.at = {
        op: "ask",
        run: async () => {
          await Bun.sleep(1);
          h.press();
        },
      };
      for (const out of await together(h)) {
        expect(out.content).toContain("the person pressed ⌃⌥⎋");
      }
      expect(h.ops).toEqual([]);
      await asksAboutEverything(h, "t2");
    });

    test("one that is cancelled while it waits leaves, and the others go on", async () => {
      const h = await opened();
      h.press();
      const gone = new AbortController();
      let late: Promise<ToolResult> | undefined;
      h.state.at = {
        op: "ask",
        run: async () => {
          await Bun.sleep(0);
          late = h.call("browser_tabs", {}, "t2", "s1", gone.signal);
          await Bun.sleep(1);
          gone.abort();
          expect((await late).isError).toBe(true);
        },
      };
      expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("a secret");
      expect(late).toBeDefined();
      expect(h.asks.length).toBe(1);
    });

    // Its own cancel answers nothing for the others: they ask themselves.
    test("the one that asked is cancelled: the next asks in its place", async () => {
      const h = await opened();
      h.press();
      const gone = new AbortController();
      let other: Promise<ToolResult> | undefined;
      h.state.answer = { allowed: false, reason: "aborted" } as PermissionResponse;
      h.state.at = {
        op: "ask",
        run: async () => {
          await Bun.sleep(0);
          other = h.call("browser_read", { tab: 5 }, "t2");
          await Bun.sleep(1);
          gone.abort();
          const run = () => {
            h.state.answer = { allowed: true, scope: "once" };
          };
          h.state.at = { op: "ask", run };
        },
      };
      const first = h.call("browser_tabs", {}, "t2", "s1", gone.signal);
      await first;
      expect((await other)?.content).toContain("a secret");
      expect(h.asks.length).toBe(2);
    });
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

  // Mutation: the recording that looks only at the stop's memory → the «yes» to the scroll
  // starts it → red.
  test.each(ACTING.map((act) => [`${act[0]} ${"op" in act[1] ? act[1].op : ""}`, act] as const))(
    "in the turn that was stopped, after a «yes» to a scroll, %s asks; a read does not",
    async (_name, act) => {
      const h = await opened();
      h.state.at = { op: "click:probe", run: () => h.press() };
      await h.call(...CLICK, "t2");
      await h.call(...SCROLL, "t2");
      h.state.answer = { allowed: false };
      h.ops.length = 0;
      expect((await h.call(act[0], act[1], "t2")).isError).toBe(true);
      expect(h.asks.length).toBe(2);
      expect(h.asks[1]?.human).toBe(true);
      expect(h.ops.filter((op) => !op.endsWith(":probe"))).toEqual([]);
      for (const [name, args] of READS) await h.call(name, args, "t2");
      expect(h.asks.length).toBe(2);
      h.store.turnFinished("s1", "t2");
      h.state.answer = { allowed: true, scope: "once" };
      expect((await h.call(act[0], act[1], "t3")).isError).toBeUndefined();
      // The next turn has its usual rules (browser-asks-simplify D2): every act on a site
      // asks, not as a person's only; a scroll or a close is not an act on a site.
      const onSite = act !== SCROLL && act !== CLOSE;
      expect(h.asks.length).toBe(onSite ? 3 : 2);
      if (onSite) expect(h.asks[2]?.human).toBeUndefined();
    },
  );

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
    h.state.answer = { allowed: true, scope: "once", autoApproved: "autoAccept" };
    await h.call("browser_tabs", {}, "t2");
    await h.call("browser_tabs", {}, "t2");
    expect(h.asks.length).toBe(2);
  });

  // D3: that consent never lends a browser. Mutation: `grantWholePc` that answers → red.
  test("«the whole computer» is no answer for the browser", async () => {
    const h = await opened();
    h.press();
    h.store.grantWholePc("s1", 30);
    await asksAboutEverything(h, "t2");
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

  // A computer with no helper: nothing can stop the browser, and it works as it did.
  test("with no helper at all the browser asks nothing new", async () => {
    const ops: string[] = [];
    const asks: PermissionRequest[] = [];
    const tools = createBrowserToolset({
      backend: {
        call: async (op) => {
          ops.push(op.op);
          return op.op === "read"
            ? { url: "https://a.test/", title: "A", text: "words" }
            : { tab: 5, tabs: [], url: "https://a.test/", y: 1, maxY: 2, moved: 1 };
        },
      },
      pause: () => undefined,
    }).tools({
      maxEdge: 1568,
      maxImageBytes: 5_000_000,
      ask: async (req) => {
        asks.push(req);
        return { allowed: true, scope: "once" };
      },
    });
    for (const [name, args] of [["browser_tabs", {}], READS[1], SCROLL, CLOSE] as const) {
      const tool = tools.find((t) => t.name === name) as Tool<unknown>;
      const ctx = { sessionId: "s1", turnId: "t1", signal: new AbortController().signal, env: {} };
      expect((await tool.execute(args, ctx as unknown as ToolContext)).isError).toBeUndefined();
    }
    expect(ops).toEqual(["claim", "tabs", "read", "scroll", "close"]);
    expect(asks).toEqual([]);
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
    h.state.answer = { allowed: true, scope: "once", autoApproved: "autoAccept" };
    h.state.at = { op: "watch", run: () => h.store.helperExited() };
    const out = await h.call(...CLICK, "t2");
    expect(out.content).toContain("the desktop helper stopped");
    expect(out.content).not.toContain("the person pressed");
    expect(h.acted()).toBe(0);
    await h.call("browser_tabs", {}, "t2");
    expect(h.asks.at(-1)?.detail).not.toContain("you stopped");
    // The click's own ask (every act asks, browser-asks-simplify D2), then the helper's end.
    expect(h.asks.length).toBe(2);
  });
});

// Nobody hears the keys until another helper lives, so its end counts as them here too.
describe("a helper that goes away, in a session that used only the browser", () => {
  const asksAll = async (h: H, sessionId = "s1") => {
    h.state.answer = { allowed: false };
    for (const [name, args] of [...ACTING, ...READS]) {
      h.asks.length = 0;
      expect([name, (await h.call(name, args, "t3", sessionId)).isError]).toEqual([name, true]);
      expect([name, h.asks.length]).toEqual([name, 1]);
      expect(h.asks[0]?.human).toBe(true);
      expect(h.asks[0]?.detail).toContain("what lets you stop tentacle by hand went away");
    }
  };

  test.each([true, false])("in the middle of a read (watch: %p): not given", async (watch) => {
    const h = await opened({ watch });
    h.state.at = { op: "read", run: () => h.store.helperExited() };
    const out = await h.call("browser_read", { tab: 5 }, "t2");
    expect(out.content).toContain("the desktop helper stopped");
    expect(out.content).not.toContain("secret");
    expect(out.content).not.toContain("the person pressed");
    await asksAll(h);
  });

  test("between two calls: the next asks, and a person's yes gives it back", async () => {
    const h = await opened();
    h.store.helperExited();
    await asksAll(h);
    h.state.answer = { allowed: true, scope: "once" };
    h.asks.length = 0;
    for (const [name, args] of [SCROLL, ...READS]) await h.call(name, args, "t3");
    expect(h.asks.length).toBe(1);
  });

  // Mutation: only the sessions there at its end → the new one is free, unheard → red.
  test("a session opened, or first seen, while it is gone asks too; after its return none does", async () => {
    const h = await opened();
    h.store.helperExited();
    h.store.opened("s2");
    await asksAll(h, "s2");
    await asksAll(h, "s3");
    h.store.helperBack();
    h.store.opened("s4");
    h.asks.length = 0;
    for (const id of ["s4", "s5"]) await h.call("browser_tabs", {}, "t4", id);
    expect(h.asks).toEqual([]);
    // Its return is no person's answer.
    await asksAll(h);
  });

  test("a session that ended and begins again while it is gone asks", async () => {
    const h = await opened();
    h.store.helperExited();
    h.store.forgetSession("s1");
    h.store.opened("s1");
    await asksAll(h);
  });

  test("each browser call calls the helper back until it lives, and none after", async () => {
    const h = await opened();
    await h.call("browser_tabs", {}, "t2");
    expect(h.wakes()).toBe(0);
    h.store.helperExited();
    await h.call("browser_tabs", {}, "t2");
    await h.call("browser_tabs", {}, "t2");
    expect(h.wakes()).toBe(2);
    h.store.helperBack();
    await h.call("browser_tabs", {}, "t2");
    expect(h.wakes()).toBe(2);
  });

  describe("one that comes back and dies each time", () => {
    /** It lives again for `ms`, and dies. */
    const dies = (h: H, ms: number) => {
      h.store.helperBack();
      h.state.now += ms;
      h.store.helperExited();
    };

    // Mutation: no count of the short lives → it is started for ever → red.
    test("after two short lives the browser leaves it alone, and a yes holds", async () => {
      const h = await opened();
      h.store.helperExited();
      for (const wakes of [1, 2]) {
        await h.call("browser_tabs", {}, "t2");
        expect(h.wakes()).toBe(wakes);
        dies(h, 1_000);
      }
      h.asks.length = 0;
      for (const [name, args] of [SCROLL, ...READS]) await h.call(name, args, "t2");
      expect([h.wakes(), h.asks.length]).toEqual([2, 1]);
      // A desktop call may still start it: its end is no news to who was told.
      dies(h, 1_000);
      await h.call(...SCROLL, "t2");
      expect([h.wakes(), h.asks.length]).toEqual([2, 1]);
      // A session nobody told asks, once.
      h.store.opened("s2");
      for (const _ of [1, 2]) await h.call(...SCROLL, "u1", "s2");
      expect(h.asks.length).toBe(2);
    });

    // Mutation: never again, as before, or at every call after the rest → red.
    test("after some minutes one more try, and each one that dies costs no question", async () => {
      const h = await opened();
      h.store.helperExited();
      for (const _ of [1, 2]) dies(h, 1_000);
      await h.call(...SCROLL, "t2");
      h.asks.length = 0;
      h.state.now += 5 * 60_000 - 1;
      await h.call("browser_tabs", {}, "t2");
      expect(h.wakes()).toBe(0);
      for (const tries of [1, 2, 3]) {
        h.state.now += 5 * 60_000;
        // One that never comes up is not called again by the next call either.
        for (const _ of [1, 2, 3]) await h.call("browser_tabs", {}, "t2");
        expect(h.wakes()).toBe(tries);
        dies(h, 1_000);
        // A scroll's watch would start it too. Mutation: watch all the same → red.
        const watches = h.watches.length;
        for (const [name, args] of [SCROLL, ...READS]) await h.call(name, args, "t2");
        expect([h.wakes(), h.watches.length]).toEqual([tries, watches]);
        // It lives for a moment, and a scroll is watched: no news when it dies.
        h.store.helperBack();
        await h.call(...SCROLL, "t2");
        expect(h.watches.length).toBe(watches + 1);
        h.store.helperExited();
      }
      expect(h.asks).toEqual([]);
      // The one that stays hears the keys again.
      h.store.helperBack();
      h.press();
      await asksAboutEverything(h, "t3");
    });

    // Mutation: keep an ended session among the told ones → its return is free, unheard → red.
    test("a session that ended and came back meanwhile was told nothing: it asks", async () => {
      const h = await opened();
      h.store.helperExited();
      for (const _ of [1, 2]) dies(h, 1_000);
      h.store.helperBack();
      h.store.forgetSession("s1");
      h.store.opened("s1");
      await h.call("browser_tabs", {}, "u1");
      h.store.helperExited();
      h.asks.length = 0;
      await h.call("browser_tabs", {}, "u1");
      expect(h.asks.length).toBe(1);
    });

    test("in the middle of a call: the call goes on", async () => {
      const h = await opened();
      h.store.helperExited();
      for (const _ of [1, 2]) dies(h, 1_000);
      await h.call("browser_tabs", {}, "t2");
      h.state.at = { op: "read", run: () => dies(h, 1_000) };
      expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("a secret");
    });

    test("the keys while it lives close everything as ever", async () => {
      const h = await opened();
      h.store.helperExited();
      for (const _ of [1, 2]) dies(h, 1_000);
      await h.call(...SCROLL, "t2");
      h.store.helperBack();
      h.press();
      h.store.helperExited();
      await asksAboutEverything(h, "t3");
    });

    // Mutation: a count that is never taken back → red.
    test("one that lived long enough is a helper again: its end asks, and it is started", async () => {
      const h = await opened();
      h.store.helperExited();
      for (const _ of [1, 2]) dies(h, 1_000);
      dies(h, 3_600_000);
      h.asks.length = 0;
      await h.call("browser_tabs", {}, "t2");
      expect([h.wakes(), h.asks.length]).toEqual([1, 1]);
    });
  });

  // Mutation: `idle` that does not count a running browser call → red.
  test("it is never replaced on purpose while a browser call runs", async () => {
    const h = await opened();
    let idle = true;
    h.state.at = {
      op: "read",
      run: () => {
        idle = h.store.idle;
      },
    };
    await h.call("browser_read", { tab: 5 }, "t2");
    expect([idle, h.store.idle]).toEqual([false, true]);
  });
});

describe("a screenshot being stored when the keys come", () => {
  // Mutation: no look at the stop after the store → red.
  test("it is not shown, and no click can use its pixels", async () => {
    const h = await opened();
    h.state.at = { op: "put", run: () => h.press() };
    const out = await h.call("browser_shot", { tab: 5 }, "t2");
    expect(out.image).toBeUndefined();
    expect(out.content).toContain("the person pressed ⌃⌥⎋");
    h.state.answer = { allowed: true, scope: "once" };
    h.ops.length = 0;
    const click = await h.call("browser_click", { tab: 5, x: 0, y: 0, shot: "s1" }, "t3");
    expect(click.isError).toBe(true);
    expect(click.content).toContain("browser_shot");
    expect(h.ops).toEqual([]);
  });
});

test("the model is not told that a close is never asked", async () => {
  const h = harness();
  expect(h.describe("browser_close")).toContain("only after the person stopped everything");
  expect(h.describe("browser_close")).not.toContain("never asked");
});

test("a session that ended and begins again does not say it was stopped", async () => {
  const h = await opened();
  h.press();
  expect(h.store.realEnd("s1")?.by).toBe("kill-switch");
  h.store.forgetSession("s1");
  h.store.opened("s1");
  expect(h.store.realEnd("s1")).toBeNull();
});
