/**
 * feat/browser-person-pause T3: the REAL browser tools on the session's ONE
 * pause — a real `DesktopLeases` with a fake helper link (watch-capable), a
 * fake hub. Each test names its mutation.
 */
import { describe, expect, test } from "bun:test";
import type { HubOp } from "@tentacle/browser";
import {
  NEVER_PAGE_MESSAGE,
  type PermissionRequest,
  type PermissionResponse,
  type Tool,
  type ToolContext,
  type ToolResult,
  TurnTaints,
} from "@tentacle/core";
import { createBrowserToolset } from "../src/browser.ts";
import { DesktopLeases, type DesktopWatch } from "../src/desktop-leases.ts";

const PHONE = { kind: "device", deviceId: "dev-1" } as const;
const PLAIN = { tag: "button", name: "More" };
const SUBMIT = { tag: "button", name: "Go", submits: true };

const ctxOf = (turnId: string): ToolContext =>
  ({
    sessionId: "s1",
    turnId,
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
  }) as unknown as ToolContext;

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 1));
  }
}

function rig(
  options: {
    port?: boolean;
    facts?: Record<string, unknown>;
    answer?: (req: PermissionRequest) => PermissionResponse;
    /** Runs inside the hub's (non-probe) click/type/scroll: the person's input mid-act. */
    during?: (person: (input?: string) => void) => void;
    /** Runs inside the hub's probe, inside `watch`, and while a question is open. */
    before?: (at: "probe" | "watch" | "ask") => void | Promise<void>;
    /** The daemon's turn-taint store, as `serve` and the worker wire it. */
    taint?: TurnTaints;
    /** A read/console answer's URL, and whether the tab is closed to the hub. */
    readUrl?: string;
    closed?: boolean;
  } = {},
) {
  const ops: HubOp[] = [];
  const asked: PermissionRequest[] = [];
  const ons: DesktopWatch[] = [];
  const offs: string[] = [];
  let n = 0;
  const store = new DesktopLeases({
    now: () => 1_000,
    arm: async () => {},
    disarm: () => {},
    token: () => `w${++n}`,
    pause: { show: () => {}, clear: () => {} },
    watch: {
      on: async (w) => {
        ons.push(w);
        await options.before?.("watch");
      },
      off: (id) => {
        offs.push(id);
      },
    },
  });
  const facts = options.facts ?? PLAIN;
  const set = createBrowserToolset({
    backend: {
      call: async (op) => {
        ops.push(op);
        if (op.op === "claim") return {};
        if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A", loading: false };
        if ((op.op === "click" || op.op === "type") && op.probe === true) {
          await options.before?.("probe");
          return { facts };
        }
        if (op.op === "click" || op.op === "type" || op.op === "scroll") {
          options.during?.(personInput);
          return op.op === "scroll" ? { y: 100, maxY: 1000, moved: 100 } : { facts, typed: "x" };
        }
        if (op.op === "read" || op.op === "console") {
          if (options.closed === true) {
            throw new Error("tab 5 is not one of this session's tabs (or the user closed it)");
          }
          if (op.op === "read") {
            return { url: options.readUrl ?? "https://a.test/", title: "A", text: "" };
          }
          return { entries: [], next: 0 };
        }
        return {};
      },
    },
    ...(options.port === false ? {} : { pause: () => store.browserPort("darwin") }),
    ...(options.taint === undefined ? {} : { taint: options.taint }),
  });
  const list = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asked.push(req);
      await options.before?.("ask");
      return options.answer?.(req) ?? { allowed: true, scope: "once" };
    },
  });
  const exec = (name: string, input: unknown, turnId = "turn-1"): Promise<ToolResult> => {
    const t = list.find((x) => x.name === name) as Tool<unknown>;
    return t.execute(t.inputSchema.parse(input), ctxOf(turnId));
  };
  /** The person's input on the latest watch window. */
  const personInput = (input = "pointer"): void => {
    const last = ons.at(-1);
    if (last === undefined) throw new Error("no watch open");
    store.onHelperEvent({ event: "stopped", token: last.watch, reason: "user-input", input });
  };
  const answer = async (a: "resume" | "stop"): Promise<void> => {
    await until(() => store.pauseView("s1") !== null);
    const view = store.pauseView("s1");
    if (view === null) throw new Error("not paused");
    const r = await store.answerPause("s1", view.pauseId, a, PHONE);
    expect(r).toEqual({ ok: true });
  };
  const opNames = (): string[] =>
    ops.map((o) => `${o.op}${"probe" in o && o.probe === true ? ":probe" : ""}`);
  return { store, ops, asked, ons, offs, exec, personInput, answer, opNames };
}

/** Open tab 5 on a.test (a new domain: one ask, answered by a person). */
async function opened(r: ReturnType<typeof rig>): Promise<void> {
  await r.exec("browser_open", { url: "https://a.test/" });
  r.ops.length = 0;
  r.asked.length = 0;
}

describe("a paused session holds the browser's effecting tools (T3a)", () => {
  test("browser_click waits; a resume → «not done», NO hub op at all", async () => {
    // Mutation: act after `resumed` in `act` → a probe and a click reach the hub.
    const r = rig();
    await opened(r);
    const id = await r.store.watch("s1", "turn-1", { app: "Chrome", title: "https://a.test" });
    expect(id).not.toBeNull();
    r.personInput("key");
    const pending = r.exec("browser_click", { tab: 5, ref: "e1" });
    await r.answer("resume");
    const out = await pending;
    expect(out.isError).toBe(true);
    expect(out.content).toStartWith("not done: the person took control (you pressed a key)");
    expect(r.ops).toEqual([]);
  });

  test("a Stop while waiting → «not done … asks them first», nothing sent", async () => {
    const r = rig();
    await opened(r);
    await r.store.watch("s1", "turn-1", { app: "Chrome", title: "https://a.test" });
    r.personInput();
    const pending = r.exec("browser_scroll", { tab: 5 });
    await r.answer("stop");
    const out = await pending;
    expect(out.content).toContain("not done: the person stopped browser actions");
    expect(r.ops).toEqual([]);
  });
});

/**
 * Review of feat/desktop-whole-pc, finding 1, the browser's side: a pause that begins
 * after the call began and before its act holds it too. Mutation: the pause looked at
 * only when the call starts (as it was) → the act reaches the hub, unwatched → red.
 */
describe("a touch after the call began and before its act", () => {
  const CALLS = [
    ["probe", "browser_click", { tab: 5, ref: "e1" }],
    ["probe", "browser_type", { tab: 5, ref: "e1", text: "x" }],
    ["watch", "browser_click", { tab: 5, ref: "e1" }],
    ["watch", "browser_type", { tab: 5, ref: "e1", text: "x" }],
    ["watch", "browser_scroll", { tab: 5 }],
    ["ask", "browser_click", { tab: 5, ref: "e1" }],
    ["ask", "browser_open", { url: "https://b.test/" }],
  ] as const;
  for (const how of ["resume", "stop", "resumed already"] as const) {
    test.each(CALLS)(`at its %s, then ${how}: %s`, async (at, name, args) => {
      const state = { on: false };
      const r = rig({
        // A question is asked only for an act that submits.
        facts: at === "ask" ? SUBMIT : PLAIN,
        before: async (now) => {
          if (!state.on || now !== at) return;
          state.on = false;
          // Another watch of the same session: what the person touched is its app.
          if (at !== "watch") await r.store.watch("s1", "turn-1", { app: "Notes", title: "" });
          r.personInput("click");
          if (how === "resumed already") await r.answer("resume");
        },
      });
      await opened(r);
      state.on = true;
      const running = r.exec(name, args);
      if (how !== "resumed already") await r.answer(how);
      const out = await running;
      expect(state.on).toBe(false);
      expect(out.isError).toBe(true);
      expect(out.content).toContain(
        how === "stop"
          ? "not done: the person stopped browser actions"
          : "not done: the person took control (you clicked)",
      );
      expect(r.opNames().filter((op) => !op.endsWith(":probe") && op !== "claim")).toEqual([]);
      // No watch stays open on the helper.
      if (at === "watch") expect(r.offs).toEqual(r.ons.map((w) => w.watch));
    });
  }
});

// Review of feat/desktop-whole-pc, LOW 1. Mutation: no look at the pause before the
// reopen's `open` → a page opens while the person has control → red.
describe("the tab was closed, and the person touched during that act", () => {
  test.each(["resume", "stop"] as const)("then %s: it is not opened again", async (how) => {
    const r = rig({
      during: (person) => {
        person("click");
        throw new Error("tab 5 is not one of this session's tabs (or the user closed it)");
      },
    });
    await opened(r);
    const running = r.exec("browser_click", { tab: 5, ref: "e1" });
    await until(() => r.store.pauseView("s1") !== null);
    await r.answer(how);
    const out = await running;
    expect(out.isError).toBe(true);
    expect(out.content).toContain(
      how === "stop"
        ? "not done: the person stopped browser actions"
        : "not done: the person took control (you clicked)",
    );
    expect(r.opNames().filter((op) => op === "open")).toEqual([]);
  });
});

describe("the person's input DURING a watched act (T3b)", () => {
  test("the click completes; its result comes after the «took control» line, once resumed", async () => {
    // Mutation: drop the boundary wait in `act` → the result has no such line.

    const r = rig({ during: (person) => person("pointer") });
    await opened(r);
    const pending = r.exec("browser_click", { tab: 5, ref: "e1" });
    await r.answer("resume");
    const out = await pending;
    expect(out.isError).toBeUndefined();
    expect(out.content).toStartWith(
      "the person took control (you moved the mouse) while this action ran and then chose Resume",
    );
    expect(out.content).toContain("clicked More");
    expect(r.ons).toEqual([{ watch: "w1", session: "s1", expiresInMs: 60_000 }]);
    expect(r.offs).toEqual(["w1"]);
    expect(r.store.pauseView("s1")).toBeNull();
  });

  test("the pause's chip names Chrome and the tab's ORIGIN", async () => {
    const r = rig({ during: (person) => person("click") });
    await opened(r);
    const pending = r.exec("browser_scroll", { tab: 5 });
    await until(() => r.store.pauseView("s1") !== null);
    const view = r.store.pauseView("s1");
    expect(view?.app).toBe("Chrome");
    expect(view?.title).toBe("https://a.test");
    await r.answer("resume");
    expect((await pending).content).toContain("scrolled tab 5");
  });
});

describe("after a person's stop, every effecting act asks (T3c)", () => {
  test("a scroll in the same turn raises an UNMARKED ask; the next turn's scroll asks nothing", async () => {
    // Mutation: skip the `isRevoked` check in `gate` → the scroll asks nothing.

    let first = true;
    const r = rig({
      during: (person) => {
        if (first) person("key");
        first = false;
      },
    });
    await opened(r);
    const click = r.exec("browser_click", { tab: 5, ref: "e1" });
    await r.answer("stop");
    expect((await click).content).toContain("then chose Stop: it completed");
    expect(r.store.isRevoked("s1", "turn-1")).toBe(true);

    await r.exec("browser_scroll", { tab: 5 });
    expect(r.asked).toHaveLength(1);
    const ask = r.asked[0];
    expect(ask?.kind).toBe("browser_action");
    expect(ask?.browserAuto).toBeUndefined();
    expect(ask?.browserConfigAuto).toBeUndefined();
    expect(ask?.detail).toContain("you stopped browser actions in this turn");

    r.store.turnFinished("s1", "turn-1");
    r.asked.length = 0;
    await r.exec("browser_scroll", { tab: 5 }, "turn-2");
    expect(r.asked).toEqual([]);
  });
});

describe("a never-captured site while the session is paused (never-capture-origins)", () => {
  test("browser_open on it is refused at once: no wait, no ask, and the pause stays", async () => {
    // Mutation: check the site inside `act` → the refusal waits for the person → red.
    const r = rig();
    await opened(r);
    await r.store.watch("s1", "turn-1", { app: "Chrome", title: "https://a.test" });
    r.personInput();
    const out = await Promise.race([
      r.exec("browser_open", { url: "https://vault.bitwarden.com/#/vault" }),
      new Promise<ToolResult>((_, reject) =>
        setTimeout(() => reject(new Error("it waited on the pause")), 1_000),
      ),
    ]);
    expect(out.isError).toBe(true);
    expect(out.content).toContain(NEVER_PAGE_MESSAGE);
    expect(r.asked).toEqual([]);
    expect(r.ops).toEqual([]);
    expect(r.store.pauseView("s1")).not.toBeNull();
  });
});

describe("a person's stop in a turn that read a web page (turn-taint)", () => {
  test("both reasons are named, the ask stays hard, and no rule may answer it", async () => {
    // Mutation: in `gate`, let the stop's reasons replace the verdict's, or its
    // unmarked branch win over `hard` → the taint is gone from the ask → red.
    let first = true;
    const r = rig({
      taint: new TurnTaints(),
      facts: { tag: "button", name: "Delete" },
      during: (person) => {
        if (first) person("key");
        first = false;
      },
    });
    await opened(r);
    const scroll = r.exec("browser_scroll", { tab: 5 });
    await r.answer("stop");
    await scroll;
    expect(r.asked).toEqual([]);

    await r.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.asked).toHaveLength(1);
    const ask = r.asked[0];
    expect(ask?.detail).toContain("you stopped browser actions in this turn");
    expect(ask?.detail).toContain("after reading a.test");
    expect(ask?.browserHard).toBe("taint");
    expect(ask?.browserAuto).toBeUndefined();
    expect(ask?.browserConfigAuto).toBeUndefined();

    // A plain act of the same turn is not hard, yet still asks, unmarked.
    await r.exec("browser_scroll", { tab: 5 });
    expect(r.asked).toHaveLength(2);
    expect(r.asked[1]?.browserHard).toBeUndefined();
    expect(r.asked[1]?.browserAuto).toBeUndefined();
  });

  test("the taint's hard ask, approved by the person, opens no watch; a lent scroll does", async () => {
    // Mutation: watch whatever `gate` returned → the person's own OK is watched.
    const r = rig({ taint: new TurnTaints(), facts: { tag: "button", name: "Delete" } });
    await opened(r);
    await r.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.asked.map((a) => a.browserHard)).toEqual(["taint"]);
    expect(r.ons).toEqual([]);
    await r.exec("browser_scroll", { tab: 5 });
    expect(r.asked).toHaveLength(1);
    expect(r.ons).toHaveLength(1);
  });
});

describe("which acts are watched (T3d)", () => {
  test("a person-approved click sends NO watch; a `browser.auto`-answered one does", async () => {
    // Mutation: `watchedAct("person")` → true → the person's click is watched too.
    let auto = false;
    const r = rig({
      facts: SUBMIT,
      answer: () =>
        auto
          ? { allowed: true, scope: "once", autoApproved: "browser.auto" }
          : { allowed: true, scope: "once" },
    });
    await opened(r);
    await r.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.asked).toHaveLength(1);
    expect(r.ons).toEqual([]);
    auto = true;
    await r.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.asked).toHaveLength(2);
    expect(r.ons).toHaveLength(1);
  });
});

describe("no port: today's browser (T3e)", () => {
  test("the hub sees the same ops with no port, an absent port, or an idle one", async () => {
    const script = async (r: ReturnType<typeof rig>): Promise<string[]> => {
      await r.exec("browser_open", { url: "https://a.test/" });
      await r.exec("browser_click", { tab: 5, ref: "e1" });
      await r.exec("browser_type", { tab: 5, ref: "e1", text: "q" });
      await r.exec("browser_scroll", { tab: 5 });
      await r.exec("browser_close", { tab: 5 });
      return r.opNames();
    };
    const today = [
      "claim",
      "open",
      "click:probe",
      "click",
      "type:probe",
      "type",
      "scroll",
      "close",
    ];
    const none = rig({ port: false });
    expect(await script(none)).toEqual(today);
    expect(none.ons).toEqual([]);
    expect(await script(rig())).toEqual(today);
  });
});

describe("the reads never wait (T3f)", () => {
  test("browser_tabs, browser_read and browser_console answer while the session is paused", async () => {
    const r = rig();
    await opened(r);
    await r.store.watch("s1", "turn-1", { app: "Chrome", title: "https://a.test" });
    r.personInput();
    expect(r.store.pauseView("s1")).not.toBeNull();
    const guard = <T>(p: Promise<T>): Promise<T> =>
      Promise.race([
        p,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error("waited")), 1_000)),
      ]);
    await guard(r.exec("browser_tabs", {}));
    await guard(r.exec("browser_read", { tab: 5 }));
    await guard(r.exec("browser_console", { tab: 5 }));
    expect(r.ops.length).toBeGreaterThan(0);
    expect(r.store.pauseView("s1")).not.toBeNull();
  });

  // LOW 2. Mutation: `onTab` looks at the pause only through `act`'s baseline
  // (as it did) → the read reopens the closed tab while the person has control.
  test.each(["browser_read", "browser_console"] as const)(
    "%s on a closed tab waits while the session is paused, and reopens nothing",
    async (name) => {
      const r = rig({ closed: true });
      await opened(r);
      await r.store.watch("s1", "turn-1", { app: "Chrome", title: "https://a.test" });
      r.personInput("click");
      const pending = r.exec(name, { tab: 5 });
      await until(() => r.opNames().includes(name === "browser_read" ? "read" : "console"));
      expect(r.opNames().filter((op) => op === "open")).toEqual([]);
      await r.answer("resume");
      const out = await pending;
      expect(out.isError).toBe(true);
      expect(out.content).toContain("not done: the person took control (you clicked)");
      expect(r.opNames().filter((op) => op === "open")).toEqual([]);
    },
  );

  // The guard that holds alone: the pause began AND ended at the reopen's ask,
  // so the session is not paused when `unpaused` runs; only the count says it moved.
  // Mutation: no baseline for a read in `onTab` → the tab is opened → red.
  test("a pause that begins and ends at the reopen's ask still holds a read", async () => {
    const state = { on: false };
    const options = {
      readUrl: "https://b.test/",
      closed: false,
      before: async (at: "probe" | "watch" | "ask") => {
        if (!state.on || at !== "ask") return;
        state.on = false;
        await r.store.watch("s1", "turn-1", { app: "Notes", title: "" });
        r.personInput("click");
        await r.answer("resume");
        expect(r.store.pauseView("s1")).toBeNull();
      },
    };
    const r = rig(options);
    await opened(r);
    await r.exec("browser_read", { tab: 5 }); // learns b.test, a domain never visited
    options.closed = true;
    state.on = true;
    const out = await r.exec("browser_read", { tab: 5 });
    expect(state.on).toBe(false);
    expect(out.isError).toBe(true);
    expect(out.content).toContain("not done: the person took control (you clicked)");
    expect(r.opNames().filter((op) => op === "open")).toEqual([]);
  });
});
