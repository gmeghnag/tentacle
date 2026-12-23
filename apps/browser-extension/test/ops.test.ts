import { describe, expect, test } from "bun:test";
import {
  ACT_LOAD_MS,
  ACT_REPLY_MS,
  DEBUGGER_IDLE_MS,
  OPEN_LOAD_MS,
  SETTLE_MS,
  VIEW_REPLY_MS,
  createOps,
} from "../src/ops.js";

type Any = Record<string, unknown>;

function setup(tabsInfo: Record<number, Any> = {}) {
  const sent: Any[] = [];
  const calls: string[] = [];
  const cmds: { tab: number; method: string; params: Any }[] = [];
  const timers: { fn: () => void; ms: number; id: number }[] = [];
  const armed: number[] = []; // every timer ever set (ms), for «no wait happened»
  // E3: a tab Chrome creates/navigates reaches `complete` unless a test says not.
  const ctl = {
    autoComplete: true,
    attachThrows: false,
    // A test's per-message page reply (the trusted-typing phases need real ones).
    reply: undefined as undefined | ((id: number, m: Any) => Any | undefined),
  };
  let nextTab = 100;
  const chrome = {
    tabs: {
      get: async (id: number) => {
        if (!tabsInfo[id]) throw new Error("no tab");
        return tabsInfo[id];
      },
      create: async (o: Any) => {
        const t = {
          id: nextTab++,
          url: o.url,
          title: "T",
          status: ctl.autoComplete ? "complete" : "loading",
          windowId: 1,
        };
        tabsInfo[t.id] = t;
        calls.push(`create ${o.url}`);
        return t;
      },
      update: async (id: number, o: Any) => {
        calls.push(`update ${id} ${o.active === true ? "active" : o.url}`);
        if (ctl.autoComplete) {
          queueMicrotask(() => {
            ops.onTabUpdated(id, { status: "loading", url: o.url });
            ops.onTabUpdated(id, { status: "complete" });
          });
        }
        return { id, url: o.url, title: "T", windowId: tabsInfo[id]?.windowId ?? 1 };
      },
      group: async (o: Any) => {
        calls.push(`group ${(o.tabIds as number[]).join(",")} ${o.groupId ?? "new"}`);
        return 7;
      },
      remove: async (id: number) => {
        calls.push(`remove ${id}`);
      },
      ungroup: async (id: number) => {
        calls.push(`ungroup ${id}`);
      },
      sendMessage: async (id: number, m: Any) => {
        calls.push(`msg ${id} ${m.kind}${m.phase ? ` ${m.phase}` : ""}`);
        return ctl.reply?.(id, m) ?? { value: { ok: 1 } };
      },
    },
    tabGroups: {
      update: async (g: number, o: Any) => {
        calls.push(`groupTitle ${g} ${o.title}`);
      },
    },
    windows: {
      update: async (id: number, o: Any) => {
        calls.push(`focus ${id} ${o.focused}`);
        return { id, focused: o.focused };
      },
    },
    scripting: { executeScript: async () => {} },
    debugger: {
      attach: async (t: Any) => {
        calls.push(`attach ${t.tabId}`);
        if (ctl.attachThrows) throw new Error("Another debugger is already attached");
      },
      detach: async (t: Any) => {
        calls.push(`detach ${t.tabId}`);
      },
      sendCommand: async (t: Any, m: string, params: Any) => {
        calls.push(`cmd ${t.tabId} ${m}`);
        cmds.push({ tab: t.tabId, method: m, params });
      },
    },
  };
  let tid = 0;
  const scaled: unknown[] = [];
  const ops = createOps({
    scale: (async (b64: string, maxEdge?: number) => {
      scaled.push(maxEdge);
      return `${b64}@${maxEdge ?? "full"}`;
    }) as never,
    // biome-ignore lint/suspicious/noExplicitAny: fake chrome
    chrome: chrome as any,
    send: (m: Any) => sent.push(m),
    setTimer: ((fn: () => void, ms: number) => {
      timers.push({ fn, ms, id: ++tid });
      armed.push(ms);
      return tid;
    }) as never,
    clearTimer: ((id: number) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    }) as never,
  });
  return { ops, sent, calls, cmds, timers, armed, ctl, tabsInfo, chrome: chrome as Any, scaled };
}

const claim = (ops: ReturnType<typeof setup>["ops"]) =>
  ops.handle({ op: "claim", sessionUid: "s1", title: "demo" });

describe("browser extension ops", () => {
  test("open creates a background tab in ONE group titled per session", async () => {
    const { ops, calls } = setup();
    await claim(ops);
    const r = await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    expect(r).toMatchObject({ ok: true, result: { tab: 100 } });
    expect(calls).toContain("group 100 new");
    expect(calls).toContain("groupTitle 7 demo");
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://b.test/" });
    expect(calls).toContain("group 101 7");
  });

  // feat/browser-show-tab: the ONLY tabs brought forward are the session's own
  // (opened by tentacle, or handed over and still controlled) — never a tab of
  // the person. Mutation: drop the `s.tabs.has` check → the person's tab shows.
  test("show activates the session's tab and focuses its Chrome window", async () => {
    const { ops, calls } = setup();
    await claim(ops);
    const opened = await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    const tab = (opened.result as Any).tab as number;
    calls.length = 0;
    const r = await ops.handle({ op: "show", sessionUid: "s1", tab });
    expect(r).toMatchObject({ ok: true, result: { tab, windowId: 1, focused: true } });
    expect(calls).toContain(`update ${tab} active`);
    expect(calls).toContain("focus 1 true");
  });

  test("show refuses an unclaimed session and a tab it does not control", async () => {
    const { ops, calls } = setup({
      7: { id: 7, url: "https://person.test/", title: "theirs", windowId: 2 },
    });
    expect(await ops.handle({ op: "show", sessionUid: "s1", tab: 7 })).toMatchObject({
      ok: false,
    });
    await claim(ops);
    calls.length = 0;
    const r = await ops.handle({ op: "show", sessionUid: "s1", tab: 7 });
    expect(r).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  test("show works on a handed-over tab the session still controls", async () => {
    const { ops, calls } = setup({
      7: { id: 7, url: "https://person.test/", title: "theirs", windowId: 2 },
    });
    await claim(ops);
    expect(await ops.handover("s1", 7)).toBe(true);
    calls.length = 0;
    const r = await ops.handle({ op: "show", sessionUid: "s1", tab: 7 });
    expect(r).toMatchObject({ ok: true, result: { tab: 7, windowId: 2, focused: true } });
    expect(calls).toContain("update 7 active");
    expect(calls).toContain("focus 2 true");
  });

  test("open refuses non-http(s) and an unclaimed session", async () => {
    const { ops } = setup();
    expect(
      await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" }),
    ).toMatchObject({
      ok: false,
    });
    await claim(ops);
    for (const url of [
      "chrome://settings",
      "chrome-extension://abc/x.html",
      "file:///etc/passwd",
    ]) {
      expect(await ops.handle({ op: "open", sessionUid: "s1", url })).toMatchObject({ ok: false });
    }
  });

  test("read refuses extension / chrome pages, and a closed tab", async () => {
    const { ops } = setup({
      1: { id: 1, url: "chrome-extension://x/p.html" },
      2: { id: 2, url: "chrome://version" },
      3: { id: 3, url: "https://ok.test/" },
    });
    for (const tab of [1, 2]) {
      expect(await ops.handle({ op: "read", sessionUid: "s1", tab, mode: "text" })).toMatchObject({
        ok: false,
        error: expect.stringContaining("cannot be read"),
      });
    }
    expect(await ops.handle({ op: "read", sessionUid: "s1", tab: 9, mode: "text" })).toMatchObject({
      ok: false,
      error: "the user closed this tab",
    });
    expect(await ops.handle({ op: "read", sessionUid: "s1", tab: 3, mode: "text" })).toMatchObject({
      ok: true,
    });
  });

  // Mutation: re-inject on ANY sendMessage failure → the page's real error is
  // replaced by «the page does not answer» and the script is injected anyway.
  test("a page error is returned as-is, never mistaken for a missing script", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    const injected: Any[] = [];
    (s.chrome.scripting as Any).executeScript = async (o: Any) => {
      injected.push(o);
    };
    (s.chrome.tabs as Any).sendMessage = async () => {
      throw new Error("Error message from listener couldn't be parsed or was empty.");
    };
    const r = await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    expect(r).toMatchObject({ ok: false });
    expect((r as Any).error).toContain("couldn't be parsed");
    expect((r as Any).error).not.toContain("does not answer");
    expect(injected).toEqual([]);
  });

  // A tab opened before the extension has no receiver: inject once and retry.
  test("no receiver still injects the content script once and retries", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    const injected: Any[] = [];
    (s.chrome.scripting as Any).executeScript = async (o: Any) => {
      injected.push(o);
    };
    let n = 0;
    (s.chrome.tabs as Any).sendMessage = async () => {
      if (n++ === 0) {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
      return { value: { text: "ok" } };
    };
    const r = await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    expect(r).toMatchObject({ ok: true, result: { text: "ok" } });
    expect(injected).toHaveLength(1);
    expect(injected[0]).toMatchObject({ target: { tabId: 5 }, files: ["src/page.js"] });
  });

  test("a retry that still fails says the page does not answer", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    (s.chrome.tabs as Any).sendMessage = async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    };
    const r = await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("does not answer") });
  });

  // A Chrome error/warning page (self-signed cert interstitial, network error)
  // cannot run content scripts: the op must say so, never «does not answer»
  // (owner report 2026-12-08). tentacle never tries to get past the warning.
  test("an error page says so for read, click, type and scroll", async () => {
    const cases = [
      { op: "read", extra: { mode: "outline" } },
      { op: "click", extra: { selector: "#go" } },
      { op: "type", extra: { selector: "#q", text: "hi" } },
      { op: "scroll", extra: { dy: 200 } },
    ];
    for (const c of cases) {
      const s = setup({ 5: { id: 5, url: "https://a.test/" } });
      (s.chrome.tabs as Any).sendMessage = async () => {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      };
      (s.chrome.scripting as Any).executeScript = async () => {
        throw new Error("Frame with ID 0 is showing error page");
      };
      const r = await s.ops.handle({ op: c.op, sessionUid: "s1", tab: 5, ...c.extra });
      expect(r).toMatchObject({ ok: false });
      expect((r as Any).error).toContain("Chrome error or warning page");
      expect((r as Any).error).toContain("trust the certificate");
      expect((r as Any).error).not.toContain("does not answer");
    }
  });

  test("sendMessage itself reporting the error page gets the same wording", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    const injected: Any[] = [];
    (s.chrome.scripting as Any).executeScript = async (o: Any) => {
      injected.push(o);
    };
    (s.chrome.tabs as Any).sendMessage = async () => {
      throw new Error("Frame with ID 0 is showing error page");
    };
    const r = await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    expect((r as Any).error).toContain("Chrome error or warning page");
    expect((r as Any).error).not.toContain("does not answer");
    expect(injected).toEqual([]);
  });

  test("another executeScript rejection still says the page does not answer", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    (s.chrome.tabs as Any).sendMessage = async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    };
    (s.chrome.scripting as Any).executeScript = async () => {
      throw new Error("Cannot access contents of the page");
    };
    const r = await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    const err = String((r as Any).error);
    expect(err).toContain("does not answer");
    expect(err).toContain("Cannot access contents of the page");
  });

  test("an error page is never bypassed: one injection, no debugger tricks", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    const injected: Any[] = [];
    (s.chrome.scripting as Any).executeScript = async (o: Any) => {
      injected.push(o);
      throw new Error("Frame with ID 0 is showing error page");
    };
    (s.chrome.tabs as Any).sendMessage = async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    };
    await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    expect(injected).toHaveLength(1);
    expect(s.calls.filter((c) => c.startsWith("attach") || c.startsWith("cmd"))).toEqual([]);
  });

  test("Cancel on the debugging bar is a revocation: no re-attach, event sent", async () => {
    const { ops, sent, calls } = setup({ 5: { id: 5, url: "https://a.test/" } });
    await ops.handle({ op: "net", sessionUid: "s1", tab: 5, action: "start" });
    calls.length = 0;
    ops.onDebuggerDetach({ tabId: 5 }, "canceled_by_user");
    expect(sent).toContainEqual({ event: "detached", tab: 5, reason: "canceled_by_user" });
    expect(calls).not.toContain("attach 5");
  });

  test("cross-site detach (target_closed) re-attaches while traced", async () => {
    const { ops, calls } = setup({ 5: { id: 5, url: "https://a.test/" } });
    await ops.handle({ op: "net", sessionUid: "s1", tab: 5, action: "start" });
    calls.length = 0;
    ops.onDebuggerDetach({ tabId: 5 }, "target_closed");
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toContain("attach 5");
  });

  test("debugger detaches after 10 idle minutes; a use re-arms the timer", async () => {
    const { ops, timers, calls } = setup({ 5: { id: 5, url: "https://a.test/" } });
    await ops.handle({ op: "net", sessionUid: "s1", tab: 5, action: "start" });
    expect(timers).toHaveLength(1);
    expect(timers[0]?.ms).toBe(DEBUGGER_IDLE_MS);
    await ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    expect(timers).toHaveLength(1);
    timers[0]?.fn();
    await Promise.resolve();
    expect(calls).toContain("detach 5");
  });

  test("net events flow only for traced tabs", async () => {
    const { ops, sent } = setup({ 5: { id: 5, url: "https://a.test/" } });
    ops.onDebuggerEvent({ tabId: 5 }, "Network.requestWillBeSent", {});
    expect(sent).toHaveLength(0);
    await ops.handle({ op: "net", sessionUid: "s1", tab: 5, action: "start" });
    ops.onDebuggerEvent({ tabId: 5 }, "Network.requestWillBeSent", { a: 1 });
    expect(sent[0]).toMatchObject({ event: "net", tab: 5, tier: "full" });
  });

  test("tab closed: event to the hub and the debugger is released", async () => {
    const { ops, sent, calls } = setup({ 5: { id: 5, url: "https://a.test/" } });
    await ops.handle({ op: "net", sessionUid: "s1", tab: 5, action: "start" });
    ops.onTabRemoved(5);
    expect(sent).toContainEqual({ event: "tab_closed", tab: 5 });
    expect(calls).toContain("detach 5");
  });

  test("retitle (B5b) renames the session's group and keeps its tabs; an unclaimed session is refused", async () => {
    // Mutation: retitle re-runs claim (resets the session) → the next open makes a NEW group.
    const { ops, calls } = setup();
    expect(await ops.handle({ op: "retitle", sessionUid: "s1", title: "x" })).toMatchObject({
      ok: false,
    });
    await claim(ops);
    // Before any tab: the title is kept for the group the first open makes.
    await ops.handle({ op: "retitle", sessionUid: "s1", title: "Fix login" });
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    expect(calls).toContain("groupTitle 7 Fix login");
    expect(
      await ops.handle({ op: "retitle", sessionUid: "s1", title: "Fix login form" }),
    ).toMatchObject({ ok: true });
    expect(calls.at(-1)).toBe("groupTitle 7 Fix login form");
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://b.test/" });
    expect(calls).toContain("group 101 7");
    const tabs = await ops.handle({ op: "tabs", sessionUid: "s1" });
    expect(tabs).toMatchObject({ ok: true });
  });

  test("release detaches its tabs; handover only for a claimed session", async () => {
    const { ops, calls, sent } = setup();
    await claim(ops);
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    await ops.handle({ op: "release", sessionUid: "s1" });
    expect(calls.filter((c) => c.startsWith("groupTitle"))).toEqual(["groupTitle 7 demo"]);
    expect(await ops.handover("nope", 3)).toBe(false);
    expect(sent.some((m) => m.event === "handover")).toBe(false);
    await claim(ops);
    expect(await ops.handover("s1", 3)).toBe(true);
    expect(sent).toContainEqual({ event: "handover", sessionUid: "s1", tab: 3 });
  });

  test("a handed-over tab joins the session's group, so the user sees it (D1, fix round 1)", async () => {
    const { ops, calls, sent } = setup();
    await claim(ops);
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    expect(await ops.handover("s1", 3)).toBe(true);
    expect(calls).toContain("group 3 7");
    expect(sent).toContainEqual({ event: "handover", sessionUid: "s1", tab: 3 });
    // A tab Chrome refuses to group is not handed over (the user could not see it).
    const refused = setup();
    await claim(refused.ops);
    (refused.chrome.tabs as Any).group = async () => {
      throw new Error("no such tab");
    };
    expect(await refused.ops.handover("s1", 3)).toBe(false);
    expect(refused.sent.some((m) => m.event === "handover")).toBe(false);
  });

  test("dragging an owned tab out of the group takes it back: tab_closed, debugger released, no feed (§6)", async () => {
    const { ops, sent, calls } = setup({ 100: { id: 100, url: "https://a.test/" } });
    await claim(ops);
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    await ops.handle({ op: "net", sessionUid: "s1", tab: 100, action: "start" });
    const feed = {
      tabId: 100,
      url: "https://a.test/x",
      method: "GET",
      statusCode: 200,
      type: "xhr",
    };
    // Owned: the headers feed flows; a regroup INTO our own group is no take-back.
    ops.onWebRequest(feed);
    expect(sent.filter((m) => m.event === "net")).toHaveLength(1);
    ops.onTabUpdated(100, { groupId: 7 });
    expect(sent).not.toContainEqual({ event: "tab_closed", tab: 100 });
    // Dragged out (ungrouped = -1).
    ops.onTabUpdated(100, { groupId: -1 });
    expect(sent).toContainEqual({ event: "tab_closed", tab: 100 });
    await Promise.resolve();
    expect(calls).toContain("detach 100");
    ops.onWebRequest(feed);
    expect(sent.filter((m) => m.event === "net")).toHaveLength(1);
    // Not ours at all: never a tab_closed, never a feed.
    ops.onTabUpdated(55, { groupId: -1 });
    ops.onWebRequest({ ...feed, tabId: 55 });
    expect(sent).not.toContainEqual({ event: "tab_closed", tab: 55 });
    expect(sent.filter((m) => m.event === "net")).toHaveLength(1);
  });

  test("close: an own tab is closed; a handed-over one is released to the user, never closed (B5)", async () => {
    const { ops, sent, calls } = setup({
      100: { id: 100, url: "https://a.test/" },
      8: { id: 8, url: "https://mine.test/" },
    });
    await claim(ops);
    await ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    expect(await ops.handover("s1", 8)).toBe(true);

    expect(await ops.handle({ op: "close", sessionUid: "s1", tab: 8 })).toEqual({
      ok: true,
      result: { closed: false, released: true },
    });
    expect(calls).toContain("ungroup 8");
    expect(calls).not.toContain("remove 8");
    expect(sent).toContainEqual({ event: "tab_closed", tab: 8 });

    expect(await ops.handle({ op: "close", sessionUid: "s1", tab: 100 })).toEqual({
      ok: true,
      result: { closed: true, released: false },
    });
    expect(calls).toContain("remove 100");
  });
});

describe("browser extension ops: read-only tools (B4)", () => {
  test("shot of the ACTIVE tab uses captureVisibleTab — no debugger, no infobar", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/", active: true, windowId: 2 } });
    (s.chrome.tabs as Any).captureVisibleTab = async (w: number) => {
      s.calls.push(`capture ${w}`);
      return "data:image/jpeg;base64,QUJD";
    };
    const r = await s.ops.handle({ op: "shot", sessionUid: "s1", tab: 5, maxEdge: 768 });
    expect(r).toEqual({
      ok: true,
      // The fake page answers every message `{ok: 1}`: that is its measured view.
      result: { mimeType: "image/jpeg", data: "QUJD@768", via: "visible", view: { ok: 1 } },
    });
    // The view is measured around the capture, never through the debugger.
    expect(s.calls).toEqual(["msg 5 view", "capture 2", "msg 5 view"]);
  });

  test("shot of a BACKGROUND tab attaches the debugger on demand (Page.captureScreenshot)", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/", active: false } });
    (s.chrome.debugger as Any).sendCommand = async (t: Any, m: string) => {
      s.calls.push(`cmd ${t.tabId} ${m}`);
      return m === "Page.captureScreenshot" ? { data: "WFla" } : undefined;
    };
    const r = await s.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 });
    expect(r).toMatchObject({ ok: true, result: { data: "WFla@full", via: "debugger" } });
    expect(s.calls).toContain("attach 5");
    expect(s.calls).toContain("cmd 5 Page.captureScreenshot");
    // …and the idle detach is armed like for tracing.
    expect(s.timers.some((t) => t.ms === DEBUGGER_IDLE_MS)).toBe(true);
  });

  test("a visible capture whose tab stopped being active returns nothing", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/", active: true, windowId: 2 } });
    (s.chrome.tabs as Any).captureVisibleTab = async () => {
      // The person switches tabs while Chrome is taking the picture; the
      // visible tab is the one they switched TO (a vault), under tab 5's id.
      (s.chrome.tabs as Any).get = async () => ({ id: 5, active: false, windowId: 2 });
      return "data:image/jpeg;base64,U0VDUkVU";
    };
    const r = (await s.ops.handle({ op: "shot", sessionUid: "s1", tab: 5, maxEdge: 768 })) as Any;
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("switched tabs during the capture");
    expect(JSON.stringify(r)).not.toContain("U0VDUkVU");
  });

  test("shot refuses an extension page (U4) before touching Chrome's capture", async () => {
    const s = setup({ 5: { id: 5, url: "chrome-extension://x/p.html", active: true } });
    expect(await s.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 })).toMatchObject({
      ok: false,
    });
    expect(s.calls).toEqual([]);
  });

  // docs/fix/browser-click-coords.md: the page's view is measured before AND
  // after the capture; it is sent only when both agree, and never fails the picture.
  test("shot measures the view twice: equal → view; different → null + note; failing → null", async () => {
    const tab = { 5: { id: 5, url: "https://a.test/", active: true, windowId: 2 } };
    const capture = async () => "data:image/jpeg;base64,QUJD";
    const view = { doc: "n", w: 1919, h: 902, sx: 0, sy: 0, dpr: 1, vv: 1 };
    const same = setup(tab);
    (same.chrome.tabs as Any).captureVisibleTab = capture;
    (same.chrome.tabs as Any).sendMessage = async (_id: number, m: Any) =>
      m.kind === "view" ? { value: { ...view } } : { value: {} };
    expect(await same.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 })).toMatchObject({
      ok: true,
      result: { data: "QUJD@full", view },
    });
    const moved = setup(tab);
    (moved.chrome.tabs as Any).captureVisibleTab = capture;
    let sy = 0;
    (moved.chrome.tabs as Any).sendMessage = async () => {
      sy += 300;
      return { value: { ...view, sy } };
    };
    const r = (await moved.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 })) as Any;
    expect(r).toMatchObject({ ok: true, result: { view: null } });
    expect(String((r.result as Any).viewNote)).toContain("moved during the capture");
    const broken = setup(tab);
    (broken.chrome.tabs as Any).captureVisibleTab = capture;
    (broken.chrome.tabs as Any).sendMessage = async () => {
      throw new Error("Could not establish connection");
    };
    (broken.chrome.scripting as Any).executeScript = async () => {
      throw new Error("no scripting here");
    };
    const b = (await broken.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 })) as Any;
    expect(b).toMatchObject({ ok: true, result: { data: "QUJD@full", view: null } });
  });

  // Review round 1 #1: a page blocked by a dialog never answers the view measure;
  // the shot is bounded (not the hub's 30 s) and the picture still goes.
  test("shot of a page that never answers: view null at VIEW_REPLY_MS, picture kept", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/", active: true, windowId: 2 } });
    (s.chrome.tabs as Any).captureVisibleTab = async (w: number) => {
      s.calls.push(`capture ${w}`);
      return "data:image/jpeg;base64,QUJD";
    };
    let asked = 0;
    reply(s, () => {
      asked += 1;
      return new Promise(() => {});
    });
    const p = s.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 });
    await waiting(s, VIEW_REPLY_MS);
    fire(s, VIEW_REPLY_MS);
    const r = (await p) as Any;
    expect(r).toMatchObject({ ok: true, result: { data: "QUJD@full", view: null } });
    expect(String((r.result as Any).viewNote)).toContain("did not answer");
    // No second wait after a failed first measure: one bound, not two.
    expect(asked).toBe(1);
    expect(s.calls).toContain("capture 2");
    noLeak(s);
    // A page that answers leaves no timer behind.
    const q = setup({ 5: { id: 5, url: "https://a.test/", active: true, windowId: 2 } });
    (q.chrome.tabs as Any).captureVisibleTab = async () => "data:image/jpeg;base64,QUJD";
    await q.ops.handle({ op: "shot", sessionUid: "s1", tab: 5 });
    noLeak(q);
  });

  // A new tab that has not committed has `url: ""`; `??` did not fall back on it.
  test("a loading tab is not called a browser page", async () => {
    const s = setup({
      5: { id: 5, url: "", pendingUrl: "https://a.test/", status: "loading" },
      6: { id: 6, url: "", status: "loading" },
      7: { id: 7, url: "chrome://settings/", status: "complete" },
    });
    expect(await s.ops.handle({ op: "read", sessionUid: "s1", tab: 5, mode: "text" })).toEqual({
      ok: true,
      result: { ok: 1 },
    });
    const six = (await s.ops.handle({ op: "read", sessionUid: "s1", tab: 6, mode: "text" })) as Any;
    expect(six.ok).toBe(false);
    expect(String(six.error)).toContain("still loading");
    const seven = (await s.ops.handle({ op: "read", sessionUid: "s1", tab: 7 })) as Any;
    expect(String(seven.error)).toContain("browser or extension page");
  });

  test("console injects the MAIN-world hook, then reads the page's ring", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    const injected: Any[] = [];
    (s.chrome.scripting as Any).executeScript = async (o: Any) => {
      injected.push(o);
    };
    const r = await s.ops.handle({ op: "console", sessionUid: "s1", tab: 5, cursor: 3 });
    expect(r).toMatchObject({ ok: true });
    expect(injected[0]).toMatchObject({
      target: { tabId: 5 },
      world: "MAIN",
      files: ["src/console-hook.js"],
    });
    expect(s.calls).toContain("msg 5 console");
  });

  test("a navigation hooks the console ONLY in a tab a session owns", async () => {
    const s = setup();
    const injected: number[] = [];
    (s.chrome.scripting as Any).executeScript = async (o: Any) => {
      injected.push((o.target as Any).tabId as number);
    };
    s.ops.onTabUpdated(42, { status: "loading" });
    await claim(s.ops);
    await s.ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    injected.length = 0;
    s.ops.onTabUpdated(100, { status: "loading" });
    s.ops.onTabUpdated(100, { status: "complete" });
    s.ops.onTabUpdated(42, { status: "loading" });
    await Promise.resolve();
    expect(injected).toEqual([100]);
  });

  // docs/feat/browser-act.md: the hub's `scroll` op reaches the page as a page
  // op, and an old extension's `unknown op` stays a clean failure.
  test("scroll routes to the page op; an unknown op is a clean failure", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    expect(
      await s.ops.handle({ op: "scroll", sessionUid: "s1", tab: 5, to: "down" }),
    ).toMatchObject({ ok: true });
    expect(s.calls).toContain("msg 5 scroll");
    expect(await s.ops.handle({ op: "nonsense", sessionUid: "s1" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("unknown op"),
    });
  });

  test("body needs full tracing; a binary body is size + sha256, never bytes", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    expect(
      await s.ops.handle({ op: "body", sessionUid: "s1", tab: 5, requestId: "r1" }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("browser_net start") });
    await s.ops.handle({ op: "net", sessionUid: "s1", tab: 5, action: "start" });
    (s.chrome.debugger as Any).sendCommand = async () => ({
      body: "AAEC",
      base64Encoded: true,
    });
    const bin = await s.ops.handle({ op: "body", sessionUid: "s1", tab: 5, requestId: "r1" });
    expect(bin).toMatchObject({ ok: true, result: { binary: true, size: 3 } });
    expect((bin.result as Any).sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(bin)).not.toContain("AAEC");
    (s.chrome.debugger as Any).sendCommand = async () => ({ body: "hi", base64Encoded: false });
    expect(await s.ops.handle({ op: "body", sessionUid: "s1", tab: 5, requestId: "r1" })).toEqual({
      ok: true,
      result: { binary: false, size: 2, text: "hi", truncated: false },
    });
  });
});

// ---- E3 (docs/feat/browser-action-outcomes.md): outcomes + open waits for load --

type S = ReturnType<typeof setup>;
/** Poll a condition the fakes reach through microtasks; throws instead of hanging. */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const waiting = (s: S, ms: number) => until(() => s.timers.some((t) => t.ms === ms), `${ms} ms`);
function fire(s: S, ms: number): void {
  const t = s.timers.find((x) => x.ms === ms);
  if (t === undefined) throw new Error(`no ${ms} ms timer`);
  s.timers.splice(s.timers.indexOf(t), 1);
  t.fn();
}
/** T6: every exit path leaves no timer and no watcher behind. */
function noLeak(s: S): void {
  expect(s.timers).toEqual([]);
  expect(s.ops.watching()).toBe(0);
}
const act = (s: S, tab: number, extra: Any = {}) =>
  s.ops.handle({ op: "click", sessionUid: "s1", tab, ref: "e1", expect: { tag: "a" }, ...extra });
const reply = (s: S, fn: (id: number, m: Any) => Promise<unknown>) => {
  (s.chrome.tabs as Any).sendMessage = fn;
};
const clicked = async () => ({ value: { facts: { tag: "a" }, clicked: true } });

describe("browser extension ops — action outcomes (E3)", () => {
  test("T6: the waits are bounded well under the hub's 30 s per-op timeout", () => {
    expect(OPEN_LOAD_MS + ACT_REPLY_MS + SETTLE_MS + ACT_LOAD_MS).toBeLessThan(30_000);
    expect(ACT_REPLY_MS + SETTLE_MS + ACT_LOAD_MS).toBeLessThanOrEqual(12_000);
    expect(OPEN_LOAD_MS).toBeLessThanOrEqual(12_000);
  });

  // Mutation: reply right after create/update → resolves before `complete`.
  test("T2: open resolves only at `complete`, with the tab's FINAL url and title", async () => {
    const s = setup();
    s.ctl.autoComplete = false;
    await claim(s.ops);
    let done = false;
    const p = s.ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" }).then((r) => {
      done = true;
      return r;
    });
    await waiting(s, OPEN_LOAD_MS);
    expect(done).toBe(false);
    s.tabsInfo[100] = { id: 100, url: "https://a.test/final", title: "Final", status: "complete" };
    s.ops.onTabUpdated(100, { status: "loading", url: "https://a.test/final" });
    s.ops.onTabUpdated(100, { status: "complete" });
    expect(await p).toEqual({
      ok: true,
      result: { tab: 100, url: "https://a.test/final", title: "Final", loading: false },
    });
    noLeak(s);
  });

  test("T2: open of a tab that is already `complete` when created does not wait", async () => {
    const s = setup();
    await claim(s.ops);
    const r = await s.ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    expect(r).toMatchObject({ ok: true, result: { tab: 100, loading: false } });
    noLeak(s);
  });

  test("T2: open navigating an existing tab waits for its load", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    await claim(s.ops);
    const r = await s.ops.handle({ op: "open", sessionUid: "s1", url: "https://b.test/", tab: 5 });
    expect(r).toMatchObject({ ok: true, result: { tab: 5, loading: false } });
    noLeak(s);
  });

  test("T2: a page that never completes resolves at the cap, honestly `loading`", async () => {
    const s = setup();
    s.ctl.autoComplete = false;
    await claim(s.ops);
    const p = s.ops.handle({ op: "open", sessionUid: "s1", url: "https://slow.test/" });
    await waiting(s, OPEN_LOAD_MS);
    fire(s, OPEN_LOAD_MS);
    expect(await p).toMatchObject({ ok: true, result: { tab: 100, loading: true } });
    noLeak(s);
  });

  test("T3: a click that navigates reports the new url once it loaded", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, clicked);
    const p = act(s, 5);
    await waiting(s, SETTLE_MS);
    s.ops.onTabUpdated(5, { status: "loading", url: "https://b.test/x" });
    await waiting(s, ACT_LOAD_MS);
    s.tabsInfo[5] = { id: 5, url: "https://b.test/x", title: "B" };
    s.ops.onTabUpdated(5, { status: "complete" });
    expect(await p).toEqual({
      ok: true,
      result: {
        facts: { tag: "a" },
        clicked: true,
        outcomes: [{ kind: "navigated", url: "https://b.test/x", title: "B", loading: false }],
      },
    });
    noLeak(s);
  });

  test("T3: a navigation that never completes is reported `loading` at the cap", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, clicked);
    const p = act(s, 5);
    await waiting(s, SETTLE_MS);
    s.ops.onTabUpdated(5, { status: "loading" });
    await waiting(s, ACT_LOAD_MS);
    fire(s, ACT_LOAD_MS);
    expect(await p).toMatchObject({
      ok: true,
      result: { outcomes: [{ kind: "navigated", url: "https://a.test/", loading: true }] },
    });
    noLeak(s);
  });

  test("T3: nothing follows within the settle window → `none`", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, clicked);
    const p = act(s, 5);
    await waiting(s, SETTLE_MS);
    fire(s, SETTLE_MS);
    expect(await p).toMatchObject({ ok: true, result: { outcomes: [{ kind: "none" }] } });
    noLeak(s);
  });

  test("T3: the page opens a new tab → reported (not adopted), other openers ignored", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    await claim(s.ops);
    reply(s, clicked);
    const p = act(s, 5);
    await waiting(s, SETTLE_MS);
    s.ops.onTabCreated({ id: 8, openerTabId: 6, pendingUrl: "https://other.test/" });
    s.ops.onTabCreated({ id: 9, openerTabId: 5, pendingUrl: "https://c.test/" });
    expect(await p).toMatchObject({
      ok: true,
      result: { outcomes: [{ kind: "new-tab", tab: 9, url: "https://c.test/" }] },
    });
    const listed = await s.ops.handle({ op: "tabs", sessionUid: "s1" });
    expect(JSON.stringify(listed)).not.toContain("c.test");
    noLeak(s);
  });

  // The page unloads before its reply: Chrome closes the port. Seen navigating = acted.
  test("T3: «message port closed» with an observed navigation counts as acted", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, async () => {
      s.ops.onTabUpdated(5, { status: "loading", url: "https://b.test/" });
      throw new Error("The message port closed before a response was received.");
    });
    const p = act(s, 5);
    await waiting(s, ACT_LOAD_MS);
    s.tabsInfo[5] = { id: 5, url: "https://b.test/", title: "B" };
    s.ops.onTabUpdated(5, { status: "complete" });
    expect(await p).toMatchObject({
      ok: true,
      result: { outcomes: [{ kind: "navigated", url: "https://b.test/", loading: false }] },
    });
    noLeak(s);
  });

  test("T3: a port error with no navigation stays the page's error; an `expect` refusal waits for nothing", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, async () => {
      throw new Error("The message port closed before a response was received.");
    });
    expect(await act(s, 5)).toMatchObject({ ok: false, error: expect.stringContaining("port") });
    reply(s, async () => ({ error: "the target changed since it was checked" }));
    expect(await act(s, 5)).toEqual({
      ok: false,
      error: "the target changed since it was checked",
    });
    expect(s.armed.filter((ms) => ms === SETTLE_MS || ms === ACT_LOAD_MS)).toEqual([]);
    noLeak(s);
  });

  // Review R1 MEDIUM: a page refusal stays a refusal even when a navigation
  // (meta-refresh, auto-reload) happens to coincide — only a port-closed error
  // with a navigation counts as acted.
  test("T3: an `expect` refusal with a concurrent navigation stays the refusal", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, async () => {
      s.ops.onTabUpdated(5, { status: "loading", url: "https://a.test/again" });
      return { error: "the target changed since it was checked — nothing was done" };
    });
    expect(await act(s, 5)).toEqual({
      ok: false,
      error: "the target changed since it was checked — nothing was done",
    });
    expect(s.armed.filter((ms) => ms === SETTLE_MS || ms === ACT_LOAD_MS)).toEqual([]);
    noLeak(s);
  });

  test("T3: the probe never waits and never watches", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, async () => ({ value: { facts: { tag: "a" } } }));
    expect(await act(s, 5, { probe: true, expect: undefined })).toEqual({
      ok: true,
      result: { facts: { tag: "a" } },
    });
    expect(s.armed).toEqual([]);
    noLeak(s);
  });

  test("T3: the tab closed during the wait → `closed`", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, clicked);
    const p = act(s, 5);
    await waiting(s, SETTLE_MS);
    s.ops.onTabRemoved(5);
    expect(await p).toMatchObject({ ok: true, result: { outcomes: [{ kind: "closed" }] } });
    noLeak(s);
  });

  test("T3: the user drags the tab out mid-navigation → `left`, and no url of it", async () => {
    const s = setup();
    await claim(s.ops);
    await s.ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    reply(s, clicked);
    const p = act(s, 100);
    await waiting(s, SETTLE_MS);
    s.ops.onTabUpdated(100, { status: "loading", url: "https://private.test/inbox" });
    await waiting(s, ACT_LOAD_MS);
    s.ops.onTabUpdated(100, { groupId: 99 });
    const r = await p;
    expect(r).toMatchObject({ ok: true, result: { outcomes: [{ kind: "left" }] } });
    expect(JSON.stringify(r)).not.toContain("private.test");
    noLeak(s);
  });

  test("T4: a reply blocked (modal dialog) → `no-answer` at the reply cap, not the hub's 30 s", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    reply(s, () => new Promise(() => {}));
    const p = act(s, 5);
    await waiting(s, ACT_REPLY_MS);
    fire(s, ACT_REPLY_MS);
    expect(await p).toEqual({ ok: true, result: { outcomes: [{ kind: "no-answer" }] } });
    noLeak(s);
  });

  test("T4: the page's dialog hook → `dialog` with capped text; a non-session tab's is ignored", async () => {
    const s = setup({ 5: { id: 5, url: "https://a.test/" } });
    await claim(s.ops);
    await s.ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    reply(s, () => new Promise(() => {}));
    const p = act(s, 100);
    await waiting(s, ACT_REPLY_MS);
    s.ops.onDialog(5, { type: "alert", text: "not ours" });
    s.ops.onDialog(100, { type: "confirm", text: "x".repeat(500) });
    expect(await p).toEqual({
      ok: true,
      result: { outcomes: [{ kind: "dialog", type: "confirm", text: "x".repeat(200) }] },
    });
    noLeak(s);
    const q = act(s, 5);
    await waiting(s, ACT_REPLY_MS);
    s.ops.onDialog(5, { type: "alert", text: "not ours" });
    fire(s, ACT_REPLY_MS);
    expect(await q).toEqual({ ok: true, result: { outcomes: [{ kind: "no-answer" }] } });
    noLeak(s);
  });
});

// ---- trusted typing (docs/fix/browser-type-real-input.md) ----------------------
// Step 0: the value-set path never opens a key-listening autocomplete; per-char
// CDP keys do. The plan lives in typing.js; these tests pin what ops sends.

describe("browser extension ops — trusted typing", () => {
  const FACTS = { tag: "input", name: "Stazione di partenza" };
  /** The page as a real content script answers a type's three phases. */
  const typingPage =
    (over: Any = {}) =>
    (_id: number, m: Any): Any | undefined => {
      if (m.kind !== "type") return undefined;
      if (m.phase === "focus") return { value: { facts: FACTS, focused: true, ...over } };
      if (m.phase === "check") return { value: { facts: FACTS, typed: m.text, landed: true } };
      return { value: { facts: FACTS, typed: m.text } };
    };
  const typeOp = (s: S, extra: Any = {}) =>
    s.ops.handle({
      op: "type",
      sessionUid: "s1",
      tab: 5,
      ref: "e1",
      text: "Roma Termini",
      expect: { tag: "input" },
      ...extra,
    });
  /** Await the act past its SETTLE_MS gate, then let it finish. */
  const finish = async (s: S, p: Promise<Any>) => {
    await waiting(s, SETTLE_MS);
    fire(s, SETTLE_MS);
    return await p;
  };
  const opened = async (s: S) => {
    await claim(s.ops);
    await s.ops.handle({ op: "open", sessionUid: "s1", url: "https://a.test/" });
  };

  // RED before the fix: only `msg 100 type`, no debugger, no key event.
  test("types with per-char key events: focus, attach, keys, check, detach", async () => {
    const s = setup();
    await opened(s);
    s.ctl.reply = typingPage();
    const r = await finish(s, typeOp(s, { tab: 100 }));
    expect(r.ok).toBe(true);
    expect(r.result.via).toBe("keys");
    expect(r.result.landed).toBe(true);
    const events = s.cmds.map((c) => `${c.params.type}:${c.params.key}`);
    expect(events).toEqual([..."Roma Termini"].flatMap((ch) => [`keyDown:${ch}`, `keyUp:${ch}`]));
    expect(s.cmds.some((c) => c.method === "Input.insertText")).toBe(false);
    // The three phases, in order, and no Network.enable (it types, it does not trace).
    expect(s.calls.filter((c) => c.startsWith("msg 100 type"))).toEqual([
      "msg 100 type focus",
      "msg 100 type check",
    ]);
    expect(s.calls).not.toContain("cmd 100 Network.enable");
    // The infobar shows only for the type: detach right after, before the check.
    expect(s.calls).toContain("attach 100");
    expect(s.calls.indexOf("detach 100")).toBeGreaterThan(
      s.calls.indexOf("cmd 100 Input.dispatchKeyEvent"),
    );
    expect(s.calls.lastIndexOf("msg 100 type check")).toBeGreaterThan(
      s.calls.indexOf("detach 100"),
    );
    expect(r.result.outcomes).toEqual([{ kind: "none" }]);
    noLeak(s);
  });

  // docs/feat/browser-asks-simplify.md R2-1: «Ferma» also stops the act in flight —
  // nothing more goes to the page; what was already typed stays (as with Esc).
  test("«Ferma» mid-type: no key after it, and the reply says it was stopped", async () => {
    const s = setup();
    await opened(s);
    s.ctl.reply = typingPage();
    let keys = 0;
    (s.chrome.debugger as Any).sendCommand = async (t: Any, m: string, params: Any) => {
      s.cmds.push({ tab: t.tabId, method: m, params });
      if (m === "Input.dispatchKeyEvent" && ++keys === 4) s.ops.stop();
    };
    const r = await finish(s, typeOp(s, { tab: 100, text: "Roma Termini", submit: true }));
    expect(r.ok).toBe(true);
    expect(s.cmds.map((c) => `${c.params.type}:${c.params.key}`)).toEqual([
      "keyDown:R",
      "keyUp:R",
      "keyDown:o",
      "keyUp:o",
    ]);
    expect(r.result.interrupted).toContain("stopped");
    // The next act is not stopped: «Ferma» remembers nothing.
    s.cmds.length = 0;
    (s.chrome.debugger as Any).sendCommand = async (t: Any, m: string, params: Any) => {
      s.cmds.push({ tab: t.tabId, method: m, params });
    };
    const again = await finish(s, typeOp(s, { tab: 100, text: "ab" }));
    expect(again.result.interrupted).toBeUndefined();
    expect(s.cmds.length).toBe(4);
  });

  test("submit sends the real Enter events after the text", async () => {
    const s = setup();
    await opened(s);
    s.ctl.reply = typingPage();
    const r = await finish(s, typeOp(s, { tab: 100, text: "hi", submit: true }));
    expect(r.ok).toBe(true);
    expect(s.cmds.slice(-3).map((c) => `${c.params.type}:${c.params.key}`)).toEqual([
      "rawKeyDown:Enter",
      "char:Enter",
      "keyUp:Enter",
    ]);
  });

  // Review round 1, HIGH: Enter on a plain <input> is an implicit form submit
  // with no ask, so a `\n` in `text` must never become Enter there; the focus
  // phase reports the field's kind.
  test("a newline presses Enter only in a multiline field; a single-line one drops it", async () => {
    const single = setup();
    await opened(single);
    single.ctl.reply = typingPage();
    const a = await finish(single, typeOp(single, { tab: 100, text: "a\nb" }));
    expect(a.ok).toBe(true);
    expect(a.result.droppedBreaks).toBe(1);
    expect(single.cmds.map((c) => `${c.params.type}:${c.params.key}`)).toEqual([
      "keyDown:a",
      "keyUp:a",
      "keyDown:b",
      "keyUp:b",
    ]);

    const multi = setup();
    await opened(multi);
    multi.ctl.reply = typingPage({ multiline: true });
    const b = await finish(multi, typeOp(multi, { tab: 100, text: "a\nb" }));
    expect(b.result.via).toBe("keys");
    expect("droppedBreaks" in b.result).toBe(false);
    expect(multi.cmds.map((c) => `${c.params.type}:${c.params.key}`)).toContain("char:Enter");
  });

  // Review round 1, MEDIUM: a submit that NAVIGATES unloads the page the check
  // would read back. The keys were sent, so an error would make the model
  // resubmit a form that already went through.
  test("the read-back cannot run on the NEW page: the keys result stands, outcomes tell", async () => {
    const s = setup();
    await opened(s);
    let checks = 0;
    s.ctl.reply = (_id, m) => {
      if (m.kind !== "type") return undefined;
      if (m.phase === "focus") return { value: { facts: FACTS, focused: true } };
      if (m.phase === "check") {
        if (checks++ > 0) return { error: "no element matches e1" };
        // The Enter submitted: another document, no receiver, then no such ref.
        s.tabsInfo[100] = {
          id: 100,
          url: "https://next.test/",
          title: "Next",
          status: "complete",
        };
        s.ops.onTabUpdated(100, { status: "loading", url: "https://next.test/" });
        s.ops.onTabUpdated(100, { status: "complete" });
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
      return { value: { facts: FACTS, typed: m.text } };
    };
    const r = await typeOp(s, { tab: 100, text: "Roma", submit: true });
    expect(r.ok).toBe(true);
    expect(r.result.via).toBe("keys");
    expect("landed" in r.result).toBe(false);
    expect(r.result.outcomes).toEqual([
      { kind: "navigated", url: "https://next.test/", title: "Next", loading: false },
    ]);
    noLeak(s);
  });

  test("a traced tab keeps its debugger attached: no attach, no detach", async () => {
    const s = setup();
    await opened(s);
    expect(
      await s.ops.handle({ op: "net", action: "start", sessionUid: "s1", tab: 100 }),
    ).toMatchObject({ ok: true });
    s.calls.length = 0;
    s.ctl.reply = typingPage();
    const r = await finish(s, typeOp(s, { tab: 100 }));
    expect(r.result.via).toBe("keys");
    expect(s.calls).not.toContain("attach 100");
    expect(s.calls).not.toContain("detach 100");
    expect(s.calls).toContain("cmd 100 Input.dispatchKeyEvent");
  });

  // Another debugger attached → no trusted input; say why, and still type.
  test("the debugger cannot attach: falls back to the value path, with the reason", async () => {
    const s = setup();
    await opened(s);
    s.ctl.attachThrows = true;
    s.ctl.reply = typingPage();
    const r = await finish(s, typeOp(s, { tab: 100 }));
    expect(r.ok).toBe(true);
    expect(r.result.via).toBe("value");
    expect(r.result.why).toContain("cannot attach");
    expect(s.cmds).toEqual([]);
    expect(s.calls).toContain("msg 100 type value");
    expect(s.calls).not.toContain("detach 100");
    noLeak(s);
  });

  // U1: Cancel on the debugging bar is a revocation — never re-attach silently.
  test("after the user cancels the bar, the next type sets the value; release forgets it", async () => {
    const s = setup();
    await opened(s);
    await s.ops.handle({ op: "net", action: "start", sessionUid: "s1", tab: 100 });
    s.ops.onDebuggerDetach({ tabId: 100 }, "canceled_by_user");
    s.calls.length = 0;
    s.cmds.length = 0;
    s.ctl.reply = typingPage();
    const r = await finish(s, typeOp(s, { tab: 100 }));
    expect(r.result).toMatchObject({ via: "value" });
    expect(r.result.why).toContain("cancelled");
    expect(s.calls).not.toContain("attach 100");
    expect(s.cmds).toEqual([]);
    // Released: the next session may use the input debugger again.
    await s.ops.handle({ op: "release", sessionUid: "s1" });
    await s.ops.handle({ op: "claim", sessionUid: "s1", title: "demo" });
    await s.ops.handle({ op: "handover", sessionUid: "s1", tab: 100 });
    s.calls.length = 0;
    await finish(s, typeOp(s, { tab: 100 }));
    expect(s.calls).toContain("attach 100");
  });

  // A field that did not take focus: keys would land on another element.
  test("not focused: NO CDP command is sent, the value path runs", async () => {
    const s = setup();
    await opened(s);
    s.ctl.reply = typingPage({ focused: false });
    const r = await finish(s, typeOp(s, { tab: 100 }));
    expect(r.result).toMatchObject({ via: "value" });
    expect(r.result.why).toContain("focus");
    expect(s.cmds).toEqual([]);
    expect(s.calls).not.toContain("attach 100");
  });

  test("the focus phase's refusal (readonly, gone) is returned as-is: nothing typed", async () => {
    const s = setup();
    await opened(s);
    s.ctl.reply = (_id, m) =>
      m.kind === "type" && m.phase === "focus"
        ? { error: "that field is read-only: nothing typed" }
        : { value: { facts: FACTS, typed: m.text } };
    const r = await typeOp(s, { tab: 100 });
    expect(r).toEqual({ ok: false, error: "that field is read-only: nothing typed" });
    expect(s.calls).not.toContain("msg 100 type value");
    expect(s.cmds).toEqual([]);
    noLeak(s);
  });

  test("a long text goes as one insertText head + a key tail, bulk in the result", async () => {
    const s = setup();
    await opened(s);
    s.ctl.reply = typingPage();
    const r = await finish(s, typeOp(s, { tab: 100, text: "x".repeat(300) }));
    expect(r.result.bulk).toBe(true);
    expect(s.cmds.filter((c) => c.method === "Input.insertText")).toHaveLength(1);
    expect(s.cmds.length).toBe(1 + 16 * 2);
  });

  // A widget rewrites its field after the keys (autocomplete, date mask): the
  // check reads the result back, so the approved-facts guard must not fire.
  test("the check phase carries no `expect`: a widget rewriting its field is not a refusal", async () => {
    const s = setup();
    await opened(s);
    const seen: Any[] = [];
    s.ctl.reply = (_id, m) => {
      seen.push(m);
      return m.phase === "check"
        ? {
            value: {
              facts: { tag: "input", name: "Roma Termini — station" },
              typed: "Roma Termini",
              landed: true,
            },
          }
        : { value: { facts: FACTS, focused: true } };
    };
    const r = await finish(s, typeOp(s, { tab: 100 }));
    expect(r.ok).toBe(true);
    expect(r.result.via).toBe("keys");
    expect(seen.find((m) => m.phase === "check")?.expect).toBeUndefined();
    expect(seen.find((m) => m.phase === "focus")?.expect).toEqual({ tag: "input" });
  });

  // Non-vacuity: with typePlan forced to `value` this test fails (no key events).
  test("the value path is today's body: one page message, `typed` masked as before", async () => {
    const s = setup();
    await opened(s);
    s.ctl.attachThrows = true;
    s.ctl.reply = (id, m) =>
      m.kind === "type" && m.phase === "value"
        ? { value: { facts: { tag: "input", type: "password" }, typed: "••••" } }
        : { value: { facts: FACTS, focused: true } };
    const r = await finish(s, typeOp(s, { tab: 100, text: "s3cret" }));
    expect(r.result).toMatchObject({ via: "value", typed: "••••" });
    expect(JSON.stringify(r)).not.toContain("s3cret");
  });
});
