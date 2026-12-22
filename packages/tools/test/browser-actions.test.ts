import { describe, expect, test } from "bun:test";
import { HubOp } from "@tentacle/browser";
import {
  BROWSER_ACTION_TOOL,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  TOOL_GROUPS,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "@tentacle/core";
import { BROWSER_TOOL_NAMES, type BrowserBackend, createBrowserToolset } from "../src/browser.ts";

// docs/feat/browser-inspect.md B5: the acting tools probe first, ask the
// session's ONE broker (kind browser_action) when the classifier says so, and
// only then act; a closed tab is reopened, never an error.

type Reply = (op: HubOp) => unknown;
const CLOSED = (tab: number) =>
  new Error(`tab ${tab} is not one of this session's tabs (or the user closed it)`);

function fakeBackend(reply: Reply) {
  const ops: HubOp[] = [];
  const backend: BrowserBackend = {
    call: async (op) => {
      ops.push(op);
      if (op.op === "claim") return {};
      return reply(op);
    },
  };
  return { backend, ops };
}

function spyAsk(answer: PermissionResponse = { allowed: true, scope: "once" }) {
  const asked: { req: PermissionRequest; options: PermissionRequestOptions | undefined }[] = [];
  const ask = async (req: PermissionRequest, options?: PermissionRequestOptions) => {
    asked.push({ req, options });
    return answer;
  };
  return { ask, asked };
}

const ctx = (sessionId = "session-1"): ToolContext =>
  ({
    sessionId,
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
  }) as unknown as ToolContext;

function tools(backend: BrowserBackend, ask?: ReturnType<typeof spyAsk>["ask"]) {
  const set = createBrowserToolset({ backend, launchPollMs: 1 });
  const list = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ...(ask ? { ask } : {}) });
  const by = (name: string): Tool<unknown> => {
    const t = list.find((x) => x.name === name);
    if (t === undefined) throw new Error(`no ${name}`);
    return t as Tool<unknown>;
  };
  const exec = (name: string, input: unknown, c: ToolContext = ctx()): Promise<ToolResult> =>
    by(name).execute(by(name).inputSchema.parse(input), c);
  return { list, by, exec };
}

const acts = (ops: HubOp[], op: "click" | "type") =>
  ops.filter((o) => o.op === op && !("probe" in o && o.probe === true));

/** A hub with tab 5 open on a.test (visited by the open) and the given probe facts. */
function page(facts: Record<string, unknown>, handedOver = false) {
  return fakeBackend((op) => {
    if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A" };
    if ((op.op === "click" || op.op === "type") && op.probe === true) return { facts, handedOver };
    if (op.op === "click") return { facts, clicked: true };
    if (op.op === "type") return { facts, typed: "••••" };
    return {};
  });
}

describe("browser action tools (B5)", () => {
  test("the group has the eleven tools; none asks statically (the tools ask themselves)", () => {
    const { list } = tools(fakeBackend(() => ({})).backend);
    expect(TOOL_GROUPS.browser).toEqual([...BROWSER_TOOL_NAMES]);
    expect(list.map((t) => t.name)).toEqual([...BROWSER_TOOL_NAMES]);
    expect(BROWSER_TOOL_NAMES).toContain("browser_click");
    expect(BROWSER_TOOL_NAMES).toContain("browser_type");
    expect(BROWSER_TOOL_NAMES).toContain("browser_close");
    expect(BROWSER_TOOL_NAMES).toContain("browser_show");
    expect(list.filter((t) => t.permission !== "none")).toEqual([]);
  });

  // feat/browser-show-tab: an ordinary browser_action ask every time (only the
  // session's auto-accept can answer it), then the op. Mutation: bypass the
  // gate → no ask; send before the ask → red; give it an autoNeed →
  // browserConfigAuto appears.
  test("browser_show asks through the ordinary browser_action ask, then shows", async () => {
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "show") return { tab: op.tab, windowId: 2, focused: true };
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    expect(t.by("browser_show").description).toContain("only when the person asks");
    const r = await t.exec("browser_show", { tab: 5 });
    expect(r.isError).toBeUndefined();
    expect(spy.asked).toHaveLength(1);
    const a = spy.asked[0];
    expect(a?.req.kind).toBe("browser_action");
    expect(a?.req.tool).toBe(BROWSER_ACTION_TOOL);
    expect(a?.req.title).toContain("Show tab 5");
    expect(a?.req.detail).toContain("brings the tab and its Chrome window to the front");
    expect(a?.req.browserAuto).toBe(true);
    expect(a?.req.browserHard).toBeUndefined();
    expect("browserConfigAuto" in (a?.req ?? {})).toBe(false);
    const sent = ops.filter((o) => o.op === "show");
    expect(sent).toHaveLength(1);
    expect(HubOp.parse(sent[0])).toMatchObject({ op: "show", sessionUid: "session-1", tab: 5 });
    expect(r.content).toContain("tab 5");
    expect(r.content).toContain("front");
  });

  test("browser_show denied: nothing is sent", async () => {
    const { backend, ops } = fakeBackend(() => ({}));
    const t = tools(backend, spyAsk({ allowed: false }).ask);
    const r = await t.exec("browser_show", { tab: 5 });
    expect(r.isError).toBe(true);
    expect(ops.filter((o) => o.op === "show")).toHaveLength(0);
  });

  // Version skew: the extension predates browser_show. Mutation: drop the
  // mapping → the raw "unknown op" reaches the model.
  test("an extension older than browser_show gets a reinstall message", async () => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "show") throw new Error("unknown op show");
      return {};
    });
    const r = await tools(backend, spyAsk().ask).exec("browser_show", { tab: 5 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("tentacle browser setup");
    expect(r.content).toContain("predates browser_show");
  });

  test("a submit click: probe, then ONE browser_action ask through the injected broker, then the click", async () => {
    const { backend, ops } = page({ tag: "button", name: "Save", submits: true });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    spy.asked.length = 0; // the first open asked (new domain); not under test here
    const r = await t.exec("browser_click", { tab: 5, ref: "e3" });
    expect(r.isError).toBeUndefined();
    expect(spy.asked).toHaveLength(1);
    const a = spy.asked[0];
    expect(a?.req.kind).toBe("browser_action");
    expect(a?.req.tool).toBe(BROWSER_ACTION_TOOL);
    expect(a?.req.detail).toContain("submits a form");
    expect(a?.options?.toolCallId).toBe("call-1");
    const order = ops
      .filter((o) => o.op === "click")
      .map((o) => ("probe" in o && o.probe ? "probe" : "act"));
    expect(order).toEqual(["probe", "act"]);
  });

  // Review B5 finding 2: the act carries the probe's facts (the page refuses
  // on a mismatch), and they survive the hub's HubOp parse. Mutation: drop
  // `expect` from the act (tool) or from the HubOp schema → red.
  test("click and type acts carry the approved facts as `expect`, through the hub schema", async () => {
    const facts = { tag: "button", name: "Save", submits: true, formAction: "https://a.test/f" };
    const { backend, ops } = page(facts);
    const t = tools(backend, spyAsk().ask);
    await t.exec("browser_click", { tab: 5, ref: "e3" });
    await t.exec("browser_type", { tab: 5, ref: "e4", text: "hi", submit: true });
    for (const act of [...acts(ops, "click"), ...acts(ops, "type")]) {
      const parsed = HubOp.parse(act);
      expect("expect" in parsed ? parsed.expect : undefined).toEqual(facts);
    }
    expect(acts(ops, "click")).toHaveLength(1);
    expect(acts(ops, "type")).toHaveLength(1);
  });

  // An extension older than this check acts anyway: the result must say the
  // acted-on element is not the approved one. Mutation: drop the post-check → red.
  test("an act reply whose facts differ from the probe's is flagged to the model", async () => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "click" && op.probe === true)
        return { facts: { tag: "button", name: "Search" } };
      if (op.op === "click") return { facts: { tag: "button", name: "Buy now" }, clicked: true };
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    const r = await t.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.isError).toBe(true);
    expect(String(r.content)).toContain("NOT the one checked");
  });

  test("a denied ask never acts, and the model is told", async () => {
    const { backend, ops } = page({ tag: "button", name: "Delete account" });
    const spy = spyAsk({ allowed: false, message: "not that one" });
    const t = tools(backend, spy.ask);
    const r = await t.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("declined");
    expect(r.content).toContain("not that one");
    expect(acts(ops, "click")).toHaveLength(0);
  });

  test("an ordinary same-domain link click does not ask", async () => {
    const { backend, ops } = page({ tag: "a", name: "Docs", href: "https://a.test/docs" });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    spy.asked.length = 0;
    await t.exec("browser_click", { tab: 5, ref: "e2" });
    expect(spy.asked).toHaveLength(0);
    expect(acts(ops, "click")).toHaveLength(1);
  });

  test("the first action on a handed-over tab asks", async () => {
    const { backend } = page({ tag: "a", name: "Docs" }, true);
    const spy = spyAsk();
    await tools(backend, spy.ask).exec("browser_click", { tab: 5, ref: "e2" });
    expect(spy.asked[0]?.req.detail).toContain("handed over");
  });

  test("no broker wired: an action that needs an ask is refused, never done", async () => {
    const { backend, ops } = page({ tag: "button", name: "Pay now" });
    const r = await tools(backend).exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.isError).toBe(true);
    expect(acts(ops, "click")).toHaveLength(0);
  });

  test("typing into a password field asks, and the ask never shows the text", async () => {
    const { backend, ops } = page({ tag: "input", type: "password", name: "Password" });
    const spy = spyAsk();
    const r = await tools(backend, spy.ask).exec("browser_type", {
      tab: 5,
      ref: "e4",
      text: "hunter2secret",
    });
    expect(r.isError).toBeUndefined();
    expect(spy.asked).toHaveLength(1);
    expect(JSON.stringify(spy.asked[0]?.req)).not.toContain("hunter2secret");
    expect(r.content).not.toContain("hunter2secret");
    expect(acts(ops, "type")).toHaveLength(1);
  });

  test("open: a new domain asks; once allowed, the same domain does not; a denied open never navigates", async () => {
    const { backend, ops } = page({ tag: "a" });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_open", { url: "https://a.test/x" });
    await t.exec("browser_open", { url: "https://www.a.test/y" });
    expect(spy.asked).toHaveLength(1);
    expect(spy.asked[0]?.req.kind).toBe("browser_action");

    const denied = fakeBackend(() => ({ tab: 1 }));
    const no = tools(denied.backend, spyAsk({ allowed: false }).ask);
    const r = await no.exec("browser_open", { url: "https://b.test/" });
    expect(r.isError).toBe(true);
    expect(denied.ops.filter((o) => o.op === "open")).toHaveLength(0);
  });

  // docs/feat/browser-act.md OD2: a scroll never asks — not even as the first
  // action on a handed-over tab — and it is a `write` on the tab (so it cannot
  // interleave with a click there) although its level is "none". Mutation:
  // return `ask: true` from the classifier's scroll branch → red.
  test("scroll never asks, even on a handed-over tab, and sends a HubOp-valid scroll", async () => {
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "tabs")
        return { tabs: [{ id: 9, title: "T", url: "https://a.test/", handedOver: true }] };
      if (op.op === "scroll")
        return { y: 600, maxY: 4400, moved: 600, atTop: false, atBottom: false };
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    const key = t.by("browser_scroll").concurrency;
    expect(typeof key === "function" ? key({ tab: 9 }) : key).toEqual([
      { mode: "write", resource: "browser:tab:9" },
    ]);
    const r = await t.exec("browser_scroll", { tab: 9, to: "bottom", pages: 2 });
    expect(r.isError).toBeUndefined();
    expect(spy.asked).toHaveLength(0);
    const sent = ops.filter((o) => o.op === "scroll");
    expect(sent).toHaveLength(1);
    expect(HubOp.parse(sent[0])).toMatchObject({ op: "scroll", tab: 9, to: "bottom", pages: 2 });
    expect(r.content).toContain("scrolled tab 9 to 600/4400 (14%)");
  });

  test("scroll: an inner-scroller page that did not move is said honestly", async () => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "scroll") return { y: 0, maxY: 0, moved: 0, atTop: true, atBottom: true };
      return {};
    });
    const r = await tools(backend, spyAsk().ask).exec("browser_scroll", { tab: 9 });
    expect(r.isError).toBeUndefined();
    expect(r.content).toContain("did not move");
  });

  // Version skew: the extension predates `browser_scroll`. Mutation: drop the
  // message mapping → red (the raw "unknown page op" would reach the model).
  test("an extension older than browser_scroll gets a reinstall message", async () => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "scroll") throw new Error("unknown page op scroll");
      return {};
    });
    const r = await tools(backend, spyAsk().ask).exec("browser_scroll", { tab: 9 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("tentacle browser setup");
    expect(r.content).toContain("predates browser_scroll");
  });

  // docs/feat/browser-act.md OD3/OD4, the delta: a tab the user HANDED OVER and
  // then closed stays closed (no reopen, no ask). Red on main: it was reopened.
  test("a handed-over tab the user closed stays closed: no open, no ask", async () => {
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "tabs")
        return { tabs: [{ id: 5, title: "T", url: "https://a.test/", handedOver: true }] };
      if (op.op === "open") return { tab: 6, url: op.url, title: "A" };
      if (op.op === "read") throw CLOSED(5);
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_tabs", {});
    spy.asked.length = 0;
    const r = await t.exec("browser_read", { tab: 5 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("handed over by the user");
    expect(r.content).toContain("stays closed");
    expect(ops.filter((o) => o.op === "open")).toHaveLength(0);
    expect(spy.asked).toHaveLength(0);
  });

  // OD3: "own" is structural — a tab this toolset saw as the session's own and
  // later reported handed over is out of the set for good. Mutation: drop the
  // `handed` delete in the tabs/probe path → red.
  test("a tab seen own and later reported handed over is not reopened", async () => {
    let handed = false;
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: op.url, title: "A" };
      if (op.op === "tabs")
        return { tabs: [{ id: 5, title: "T", url: "https://a.test/", handedOver: handed }] };
      if (op.op === "read") throw CLOSED(5);
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    await t.exec("browser_open", { url: "https://a.test/" }); // tab 5, own
    handed = true;
    await t.exec("browser_tabs", {}); // the user took it back
    const r = await t.exec("browser_read", { tab: 5 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("stays closed");
    expect(ops.filter((o) => o.op === "open")).toHaveLength(1);
  });

  // OD3: a PROBE that says `handedOver: true` is as authoritative as a `tabs`
  // entry. Mutation: mark own instead of handed in `probe` → red (it reopens).
  test("a tab a probe reported handed over, then closed, stays closed", async () => {
    const facts = { tag: "a", name: "Docs" };
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: op.url, title: "A" };
      if (op.op === "click" && op.probe === true) return { facts, handedOver: true };
      if (op.op === "click") return { facts, clicked: true };
      if (op.op === "read") throw CLOSED(5);
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_open", { url: "https://a.test/" }); // tab 5, own
    spy.asked.length = 0;
    await t.exec("browser_click", { tab: 5, ref: "e1" }); // the hub says: handed over
    const r = await t.exec("browser_read", { tab: 5 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("stays closed");
    expect(ops.filter((o) => o.op === "open")).toHaveLength(1);
  });

  // Review round 1, HIGH: the hub's probe flag means "handed over AND NOT YET
  // ACTED ON" (`Ownership.markActed` spends it, cli/src/browser-host.ts:285), so
  // a later probe says `false` — which proves nothing about ownership. A second
  // action on a handed-over tab must not make it own again, or the user's close
  // reopens it (OD3/OD4). Mutation: `else markOwn(s, op.tab)` in `probe` → red.
  test("a handed-over tab acted on twice stays closed when the user closes it", async () => {
    const facts = { tag: "a", name: "Docs" };
    let handed = true; // the hub's flag: the first act spends it
    let closed = false;
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "read") {
        if (closed && op.tab === 5) throw CLOSED(5);
        return { title: "A", url: "https://a.test/", text: "hello" };
      }
      if (op.op === "click" && op.probe === true) return { facts, handedOver: handed };
      if (op.op === "click") {
        handed = false; // Ownership.markActed
        return { facts, clicked: true };
      }
      if (op.op === "open") return { tab: 6, url: op.url, title: "A" };
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_read", { tab: 5 }); // learns the URL: the tab is the user's
    await t.exec("browser_click", { tab: 5, ref: "e1" }); // probe: handed over → asks
    expect(spy.asked).toHaveLength(1);
    await t.exec("browser_click", { tab: 5, ref: "e1" }); // probe now says `false`
    closed = true; // the user takes the tab back and closes it
    const r = await t.exec("browser_read", { tab: 5 });
    expect(ops.filter((o) => o.op === "open")).toHaveLength(0);
    expect(r.isError).toBe(true);
    expect(r.content).toContain("stays closed");
  });

  // Review round 55/56, MEDIUM: the hub outlives the daemon, so its `markActed`
  // state survives a restart while this toolset's `own`/`handed` sets start
  // empty. A probe's `false` must therefore never CREATE ownership: only
  // `open`, a reopen or a `tabs` entry (the extension's lasting flag) does.
  // Mutation: `else markOwn(s, op.tab)` in `probe` → red (it reopens).
  test("after a daemon restart, a probe's `false` does not make a tab own", async () => {
    const facts = { tag: "a", name: "Docs" };
    let closed = false;
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "read") {
        if (closed && op.tab === 5) throw CLOSED(5);
        return { title: "A", url: "https://a.test/", text: "hello" };
      }
      // The hub's flag: acted on before the daemon restart, so `false` now.
      if (op.op === "click" && op.probe === true) return { facts, handedOver: false };
      if (op.op === "click") return { facts, clicked: true };
      if (op.op === "open") return { tab: 9, url: op.url, title: "A" };
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask); // a fresh toolset = a restarted daemon
    await t.exec("browser_read", { tab: 5 }); // learns the URL: a reopen is possible
    await t.exec("browser_click", { tab: 5, ref: "e1" }); // probe says `false`
    closed = true; // the user closes the handed-over tab
    const r = await t.exec("browser_read", { tab: 5 });
    expect(ops.filter((o) => o.op === "open")).toHaveLength(0);
    expect(r.isError).toBe(true);
    expect(r.content).toContain("not one of this session's tabs");
  });

  test("a closed OWN tab is reopened, then scrolled; the note says what was lost", async () => {
    let next = 5;
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open") {
        const tab = next++;
        return { tab, url: op.url, title: "A" };
      }
      if (op.op === "scroll") {
        if (op.tab !== 6) throw CLOSED(op.tab);
        return { y: 600, maxY: 4400, moved: 600, atTop: false, atBottom: false };
      }
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    spy.asked.length = 0;
    const r = await t.exec("browser_scroll", { tab: 5 });
    expect(r.isError).toBeUndefined();
    expect(r.content).toContain("tab 5 was closed; reopened https://a.test/ as tab 6");
    expect(r.content).toContain("scrolled tab 6");
    expect(spy.asked).toHaveLength(0);
    // The act on the closed tab failed, then ran again on the fresh one.
    expect(ops.filter((o) => o.op === "scroll").map((o) => (o as { tab: number }).tab)).toEqual([
      5, 6,
    ]);
  });

  test("close: an own tab is closed; one already closed is not an error", async () => {
    let gone = false;
    const { backend } = fakeBackend((op) => {
      if (op.op === "close") {
        if (gone) throw CLOSED(op.tab);
        gone = true;
        return { closed: true, released: false };
      }
      return {};
    });
    const t = tools(backend);
    expect((await t.exec("browser_close", { tab: 5 })).content).toContain("closed tab 5");
    const again = await t.exec("browser_close", { tab: 5 });
    expect(again.isError).toBeUndefined();
    expect(again.content).toContain("already closed");
  });

  test("a closed tab is reopened at its last URL (no ask) and the op runs there; the old id follows", async () => {
    let next = 5;
    const open = new Set<number>();
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open") {
        const tab = next++;
        open.add(tab);
        return { tab, url: op.url, title: "A" };
      }
      if (op.op === "close") {
        open.delete(op.tab);
        return { closed: true, released: false };
      }
      if (op.op === "read") {
        if (!open.has(op.tab)) throw CLOSED(op.tab);
        return { url: "https://a.test/page", title: "A", text: `body of ${op.tab}` };
      }
      return {};
    });
    const spy = spyAsk();
    const t = tools(backend, spy.ask);
    await t.exec("browser_open", { url: "https://a.test/page" });
    await t.exec("browser_close", { tab: 5 });
    spy.asked.length = 0;
    const r = await t.exec("browser_read", { tab: 5 });
    expect(r.isError).toBeUndefined();
    expect(r.content).toContain("tab 5 was closed; reopened https://a.test/page as tab 6");
    expect(r.content).toContain("body of 6");
    expect(spy.asked).toHaveLength(0);
    // The model may keep saying 5: it reaches 6, with no second reopen.
    const again = await t.exec("browser_read", { tab: 5 });
    expect(again.content).toContain("body of 6");
    expect(ops.filter((o) => o.op === "open")).toHaveLength(2);
  });

  // Review B5 finding 3: a page that redirected (or scripted) itself onto a
  // domain this session was never allowed to reach is FLAGGED on read, and
  // reopening it asks first (denied → nothing opened). Mutations: drop the
  // read flag → red; reopen with no gate → red.
  test("a redirect onto an unapproved domain is flagged, and reopening it asks first", async () => {
    let landed = "https://a.test/";
    const open = new Set<number>();
    let next = 5;
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open") {
        const tab = next++;
        open.add(tab);
        return { tab, url: op.url, title: "A" };
      }
      if (op.op === "read") {
        if (!open.has(op.tab)) throw CLOSED(op.tab);
        return { url: landed, title: "T", text: "x" };
      }
      return {};
    });
    let allow = true;
    const asked: PermissionRequest[] = [];
    const ask = async (req: PermissionRequest): Promise<PermissionResponse> => {
      asked.push(req);
      return { allowed: allow, scope: "once" };
    };
    const t = tools(backend, ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    const same = await t.exec("browser_read", { tab: 5 });
    expect(String(same.content)).not.toContain("never allowed");
    landed = "https://evil.test/collect?d=1"; // the page's own script navigated
    const moved = await t.exec("browser_read", { tab: 5 });
    expect(String(moved.content)).toContain("evil.test");
    expect(String(moved.content)).toContain("never allowed");
    // The user closes it: reopening evil.test asks; a denial opens nothing.
    open.clear();
    asked.length = 0;
    allow = false;
    const denied = await t.exec("browser_read", { tab: 5 });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.kind).toBe("browser_action");
    expect(asked[0]?.title).toContain("evil.test");
    expect(denied.isError).toBe(true);
    expect(ops.filter((o) => o.op === "open")).toHaveLength(1);
    // Allowed → reopened there, and the domain is now an allowed one (no 2nd ask).
    allow = true;
    const r = await t.exec("browser_read", { tab: 5 });
    expect(r.content).toContain("reopened https://evil.test/collect?d=1 as tab 6");
    expect(ops.filter((o) => o.op === "open")).toHaveLength(2);
    expect(String(r.content)).not.toContain("never allowed");
  });

  test("an unknown tab is never reopened; a reopen that fails is the ordinary error", async () => {
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open" && ops.filter((o) => o.op === "open").length > 1) {
        throw new Error("the page could not load");
      }
      if (op.op === "open") return { tab: 5, url: op.url, title: "A" };
      if (op.op === "read") throw CLOSED(op.tab);
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    const unknown = await t.exec("browser_read", { tab: 9 });
    expect(unknown.isError).toBe(true);
    expect(ops.filter((o) => o.op === "open")).toHaveLength(0);
    await t.exec("browser_open", { url: "https://a.test/" });
    const failed = await t.exec("browser_read", { tab: 5 });
    expect(failed.isError).toBe(true);
    expect(failed.content).toContain("could not load");
  });
});

// ---- E3 (docs/feat/browser-action-outcomes.md): outcomes after the ask ------

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const SECRET = "PLANTEDSECRET42";

describe("browser action outcomes (E3)", () => {
  // Load-bearing (T1): the outcome wait lives inside the act op, which is sent
  // only after the ONE broker answered yes. Mutation: send the act before
  // `gate` → an act op is seen while the ask is open → red.
  test("T1: no act while the ask is open; deny → no act, no outcome; allow → act + outcome", async () => {
    const facts = { tag: "button", name: "Save", submits: true };
    const { backend, ops } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A", loading: false };
      if (op.op === "click" && op.probe === true) return { facts };
      if (op.op === "click") {
        return {
          facts,
          clicked: true,
          outcomes: [
            { kind: "navigated", url: "https://a.test/done", title: "Done", loading: false },
          ],
        };
      }
      return {};
    });
    const pending: ((a: PermissionResponse) => void)[] = [];
    const ask = (req: PermissionRequest) =>
      req.title.startsWith("Open")
        ? Promise.resolve<PermissionResponse>({ allowed: true, scope: "once" })
        : new Promise<PermissionResponse>((r) => pending.push(r));
    const t = tools(backend, ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    const denied = t.exec("browser_click", { tab: 5, ref: "e3" });
    await until(() => pending.length === 1, "the click's ask");
    expect(
      ops.filter((o) => o.op === "click").map((o) => ("probe" in o && o.probe ? "probe" : "act")),
    ).toEqual(["probe"]);
    pending[0]?.({ allowed: false, scope: "once" });
    const d = await denied;
    expect(d.isError).toBe(true);
    expect(acts(ops, "click")).toHaveLength(0);
    expect(String(d.content)).not.toContain("navigated");
    const allowed = t.exec("browser_click", { tab: 5, ref: "e3" });
    await until(() => pending.length === 2, "the second ask");
    expect(acts(ops, "click")).toHaveLength(0);
    pending[1]?.({ allowed: true, scope: "once" });
    const r = await allowed;
    expect(acts(ops, "click")).toHaveLength(1);
    expect(r.content).toContain("navigated to https://a.test/done · Done — loaded");
  });

  // T5: the frame names the NEW origin; a redirect to a never-approved domain
  // is noted in the SAME result; a secret in the url stays masked.
  // Mutation: frame the pre-act origin, or skip `learn` → red.
  test("T5: a navigation to an unvisited domain: new-origin frame, learn note, masked url", async () => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A", loading: false };
      if (op.op === "click" && op.probe === true) return { facts: { tag: "button", name: "Go" } };
      if (op.op === "click") {
        return {
          facts: { tag: "button", name: "Go" },
          clicked: true,
          outcomes: [
            {
              kind: "navigated",
              url: `https://evil.test/p?token=${SECRET}`,
              title: "E",
              loading: true,
            },
          ],
        };
      }
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    const r = await t.exec("browser_click", { tab: 5, ref: "e1" });
    const text = String(r.content);
    expect(text.split("\n")[0]).toContain("from https://evil.test");
    expect(text).toContain("still loading");
    expect(text).toContain("a domain this session was never allowed to navigate to");
    expect(text).not.toContain(SECRET);
  });

  test("T5: new tab, dialog, no-answer, none and left each render one honest line", async () => {
    const outs: Record<string, unknown>[][] = [
      [{ kind: "new-tab", tab: 9, url: "https://c.test/" }],
      [{ kind: "dialog", type: "confirm", text: "Sure?" }],
      [{ kind: "no-answer" }],
      [{ kind: "none" }],
      [{ kind: "left" }],
      [{ kind: "closed" }],
    ];
    let i = 0;
    const { backend } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A" };
      if (op.op === "click" && op.probe === true) return { facts: { tag: "a", name: "x" } };
      if (op.op === "click") return { outcomes: outs[i++] };
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    const lines: string[] = [];
    for (const _ of outs)
      lines.push(String((await t.exec("browser_click", { tab: 5, ref: "e1" })).content));
    expect(lines[0]).toContain("opened a new tab 9 · https://c.test/");
    expect(lines[1]).toContain("confirm dialog: “Sure?”");
    expect(lines[2]).toContain("did not answer within 3 s");
    expect(lines[3]).toContain("no navigation, new tab or dialog followed");
    expect(lines[4]).toContain("took the tab back");
    expect(lines[5]).toContain("the tab was closed");
  });

  test("T5: open says loaded / still loading; an old extension keeps today's wording", async () => {
    const replies = [{ loading: false }, { loading: true }, {}];
    let i = 0;
    const { backend } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A", ...replies[i++] };
      if (op.op === "click" && op.probe === true) return { facts: { tag: "a", name: "x" } };
      if (op.op === "click") return { facts: { tag: "a", name: "x" }, clicked: true };
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    expect((await t.exec("browser_open", { url: "https://a.test/" })).content).toContain(
      "· loaded",
    );
    expect((await t.exec("browser_open", { url: "https://a.test/" })).content).toContain(
      "still loading after 8 s",
    );
    expect((await t.exec("browser_open", { url: "https://a.test/" })).content).toContain(
      "it may still be loading",
    );
    expect((await t.exec("browser_click", { tab: 5, ref: "e1" })).content).toContain(
      "read the tab to see the result (it may be navigating)",
    );
  });
});

// docs/fix/browser-type-real-input.md: the result says HOW the text got in —
// trusted keystrokes, or a value set directly (the page may not react). An
// older extension sends no `via`: today's wording, nothing invented.
describe("browser_type says how the text got in", () => {
  const FACTS = { tag: "input", name: "Stazione di partenza" };
  const typed = async (reply: Record<string, unknown>) => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A" };
      if (op.op === "type" && op.probe === true) return { facts: FACTS };
      if (op.op === "type") return { facts: FACTS, typed: "Roma Termini", ...reply };
      return {};
    });
    const t = tools(backend, spyAsk().ask);
    await t.exec("browser_open", { url: "https://a.test/" });
    return await t.exec("browser_type", { tab: 5, ref: "e1", text: "Roma Termini" });
  };

  test("keystrokes, a value set directly (with the reason) and an old extension's silence", async () => {
    const keys = await typed({ via: "keys", landed: true });
    expect(keys.isError).toBeUndefined();
    expect(keys.content).toContain("typed into Stazione di partenza");
    expect(keys.content).toContain("(as keystrokes)");
    expect(keys.content).not.toContain("value set directly");

    const value = await typed({ via: "value", why: "the debugger cannot attach to this tab" });
    expect(value.content).toContain("(value set directly — the page may not react");
    expect(value.content).toContain("cannot attach");
    expect(value.content).not.toContain("as keystrokes");

    const old = await typed({});
    expect(old.content).toContain("typed into Stazione di partenza on tab 5: Roma Termini");
    expect(old.content).not.toContain("as keystrokes");
    expect(old.content).not.toContain("value set directly");
  });

  test("a long text, or one a Cancel interrupted, is said in the same line", async () => {
    const bulk = await typed({ via: "keys", bulk: true, landed: true });
    expect(bulk.content).toContain("long text");
    const cut = await typed({
      via: "keys",
      landed: false,
      interrupted: "interrupted (debugger cancelled)",
    });
    expect(cut.content).toContain("interrupted (debugger cancelled)");
    expect(cut.content).not.toContain("value set directly");
  });

  // Review round 1, HIGH: a line break in a single-line field is dropped (Enter
  // there would submit the form), and the result must say so, never silently.
  test("a dropped line break is said in the same line", async () => {
    const dropped = await typed({ via: "keys", landed: true, droppedBreaks: 1 });
    expect(dropped.content).toContain("a line break was dropped");
    const plain = await typed({ via: "keys", landed: true });
    expect(plain.content).not.toContain("line break");
  });
});
