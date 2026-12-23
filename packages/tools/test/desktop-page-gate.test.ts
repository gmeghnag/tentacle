/**
 * THE gate of feat/never-capture-origins (review round 9): every look and every act on
 * a browser window passes `PageGate`. The browser here is a small simulation on a clock
 * of its own: its address changes at a moment, its picture follows later, and every
 * helper call takes time. Each case names its mutation (AGENTS §9).
 */
import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import type { PermissionRequest, Tool, ToolContext, ToolImageStore } from "@tentacle/core";
import { Glob } from "bun";
import { DesktopLeases } from "../src/desktop-leases.ts";
import { DESKTOP_PAGE_STEADY_MS, OP_CLASS, PageGate } from "../src/desktop-page-gate.ts";
import { HIDDEN_TAB_NAME } from "../src/desktop-window-view.ts";
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const ORDINARY = "https://example.test/";
const OTHER = "https://other.test/";
const VAULT = "https://vault.bitwarden.com/#/vault";
const SECRET = "vault-secret";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const CHROME = {
  id: "w-chrome",
  app: "Google Chrome",
  title: "Vault title in the list",
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: true,
  minimized: false,
};
const NOTES = { ...CHROME, id: "w-notes", app: "Notes", title: "Scratch", focused: false };

interface Call {
  readonly op: DesktopHelperOp;
  readonly args: Record<string, unknown>;
}

function world(
  over: {
    /** Auto-accept is on and the person is at this computer (feat/desktop-whole-pc). */
    readonly atThePc?: true;
    readonly lag?: number;
    readonly windows?: readonly unknown[];
    readonly origins?: readonly string[];
  } = {},
) {
  const at = { t: 0 };
  /** Where the browser went, and when. */
  const went: { readonly t: number; readonly url: string }[] = [{ t: -1e9, url: ORDINARY }];
  const urlAt = (t: number): string => went.filter((w) => w.t <= t).at(-1)?.url ?? "";
  const drawn = (): string => urlAt(at.t - (over.lag ?? 0));
  const calls: Call[] = [];
  const asked: PermissionRequest[] = [];
  const armed: Record<string, unknown>[] = [];
  const puts: string[] = [];
  const lines: string[] = [];
  const ticks: (() => void)[] = [];
  const slept: number[] = [];
  const hooks: {
    ask?: () => void;
    loading?: () => boolean;
    unloaded?: () => boolean;
    title?: () => string;
    after?: (op: DesktopHelperOp) => void;
    input?: () => unknown;
    nodes?: readonly Record<string, unknown>[];
  } = {};
  let picture = "";
  const answer = (op: DesktopHelperOp, args: Record<string, unknown>): unknown => {
    const app = args.window === NOTES.id ? NOTES.app : CHROME.app;
    if (op === "windows") return { windows: over.windows ?? [CHROME, NOTES], displays: [] };
    if (op === "presence") return { onConsole: true, screenLocked: false, hidIdleMs: 0 };
    if (op === "page") {
      at.t += 20;
      const url = urlAt(at.t);
      at.t += 20;
      const title = hooks.title?.() ?? (url === VAULT ? "My vault" : `Page ${url.split("/")[2]}`);
      return {
        window: args.window,
        app,
        title,
        pages: [url],
        loading: hooks.loading?.() ?? false,
        unloaded: hooks.unloaded?.() ?? false,
      };
    }
    at.t += 25;
    const shown = args.window === NOTES.id ? ORDINARY : drawn();
    at.t += 25;
    if (op === "shot") {
      picture = shown;
      return { window: args.window, app, data: PNG, width: 1, height: 1 };
    }
    if (op === "tree") {
      const name = shown === VAULT ? SECRET : "a heading";
      const nodes = hooks.nodes ?? [{ i: 0, depth: 0, role: "x", name }];
      return { window: args.window, app, pid: 7, nodes };
    }
    if (op === "input") return hooks.input?.() ?? {};
    if (op === "stream_start") return { answer: "v=0 answer" };
    if (op === "clipboard_read") return { text: "copied" };
    return {};
  };
  const store: ToolImageStore = {
    putTool: async (input) => {
      puts.push(picture);
      const { width, height } = input.variants.high;
      const ref = { id: "ab".repeat(32), mimeType: input.mimeType, size: 1, name: input.label };
      const v = { ref, width, height };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  const leases = new DesktopLeases({
    now: () => at.t,
    arm: async (arm) => {
      armed.push(arm as unknown as Record<string, unknown>);
      return {};
    },
    disarm: () => {},
    schedule: () => 1,
    unschedule: () => {},
  });
  const set = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        const reply = answer(op, args);
        if (op === "arm") armed.push(args);
        hooks.after?.(op);
        return reply;
      },
    },
    neverCapture: [],
    neverCaptureOrigins: over.origins ?? [],
    leases,
    actions: true,
    now: () => at.t,
    elapsed: () => at.t,
    sleep: async (ms) => {
      slept.push(ms);
      at.t += ms;
    },
    liveVideo: true,
    phoneView: { available: true },
    viewEvery: (fn) => {
      ticks.push(fn);
      return () => ticks.splice(ticks.indexOf(fn), 1);
    },
    log: (line) => lines.push(line),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asked.push(req);
      at.t += 5_000;
      hooks.ask?.();
      if (req.desktopWholePc === true) {
        return { allowed: true, scope: "once", choice: "whole_pc", value: 120 } as never;
      }
      return { allowed: true } as never;
    },
    ...(over.atThePc === true ? { auto: () => true, local: () => true } : {}),
  });
  const ctx = {
    sessionId: "s1",
    turnId: "t1",
    signal: new AbortController().signal,
    env: {},
    images: store,
  } as unknown as ToolContext;
  const run = async (name: string, input: Record<string, unknown> = { window: CHROME.id }) => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return (tool as Tool<never>).execute(input as never, ctx);
  };
  /** «The whole computer», given at an ordinary app's first contact. */
  const consent = async () => {
    await run("desktop_focus", { window: NOTES.id });
    if (leases.wholePcView("s1") === null) throw new Error("no consent");
    asked.length = 0;
    calls.length = 0;
  };
  const goes = (url: string, inMs = 0) => went.push({ t: at.t + inMs, url });
  const ops = (op: DesktopHelperOp) => calls.filter((c) => c.op === op);
  return {
    at,
    calls,
    asked,
    armed,
    puts,
    lines,
    ticks,
    slept,
    hooks,
    set,
    run,
    goes,
    ops,
    tools,
    consent,
  };
}

describe("a look at a page that changes", () => {
  // Review round 9, finding 1, the reviewer's sequence. Mutation: no check before the
  // look → the vault's picture is stored and its tree returned → red.
  test("ask → the person goes to the vault → allows → the page goes on: nothing is read", async () => {
    for (const name of ["desktop_shot", "desktop_tree"]) {
      const w = world();
      w.hooks.ask = () => {
        w.goes(VAULT);
        // Left again as soon as the look is taken: the check after it sees an ordinary page.
        w.hooks.after = (op) => {
          if (op === "shot" || op === "tree") w.goes(ORDINARY);
        };
      };
      const r = await w.run(name);
      expect(w.asked.length).toBe(1);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("the window changed while it was");
      expect(r.image).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain(SECRET);
      expect(w.puts).toEqual([]);
      // Nothing was even taken after the answer: the ask's own preview is the one shot.
      expect(w.ops("shot").length + w.ops("tree").length).toBe(1);
    }
  });

  // The reverse: the vault was in front, the person leaves it, and the look is allowed
  // only when the picture has surely followed. Both directions, the change at every
  // moment of the look. Mutations, each red: no check before; none after; no wait for the
  // picture (`DESKTOP_PAGE_STEADY_MS` = 0); release whatever the second answer is.
  test("whenever it changes, to the vault or from it, its picture never comes out", async () => {
    for (const [from, to] of [
      [ORDINARY, VAULT],
      [VAULT, ORDINARY],
    ] as const) {
      for (const lag of [0, 120, 250]) {
        for (let when = -400; when < 900; when += 10) {
          for (const name of ["desktop_shot", "desktop_tree"]) {
            const w = world({ lag });
            w.hooks.ask = () => {
              w.goes(from, -60_000);
              w.goes(to, when);
            };
            const r = await w.run(name);
            expect(w.puts).not.toContain(VAULT);
            expect(JSON.stringify(r)).not.toContain(SECRET);
            if (from === VAULT && when < -350) expect(r.isError).not.toBe(true);
          }
        }
      }
    }
  });

  // Mutation: the time counted before the vault stands for the page after it → its
  // picture, still drawn, comes out → red.
  test("to the vault and back at once: the wait starts again", async () => {
    const w = world({ lag: 250 });
    expect((await w.run("desktop_tree")).isError).not.toBe(true);
    w.hooks.ask = () => {
      w.at.t -= 5_000;
    };
    w.goes(VAULT);
    expect((await w.run("desktop_tree")).content).toContain("never read, captured or controlled");
    w.goes(ORDINARY);
    const r = await w.run("desktop_tree");
    expect(r.isError).not.toBe(true);
    expect(r.content).not.toContain(SECRET);
  });

  // Mutation: compare the verdicts and not the pages → a picture taken on the way
  // through the vault comes out → red.
  test("another ordinary page after the look: taken again, then given", async () => {
    const w = world();
    let once = false;
    w.hooks.after = (op) => {
      if (op !== "tree" || once) return;
      once = true;
      w.goes(OTHER);
    };
    const r = await w.run("desktop_tree");
    expect(r.isError).not.toBe(true);
    expect(w.ops("tree").length).toBe(2);
  });

  // Review round 10, medium 1: a map or a video rewrites its own address for ever. One
  // site has one rule, so all of it is fine. Mutation: compare whole addresses → red.
  test("a page that keeps rewriting its own address is looked at, once", async () => {
    for (const name of ["desktop_shot", "desktop_tree"]) {
      const w = world();
      let n = 0;
      w.hooks.after = () => void w.goes(`${ORDINARY}map#${n++}`);
      expect((await w.run(name)).isError).not.toBe(true);
      expect(w.asked.length).toBe(1);
      // The ask's own preview is the other shot.
      expect(w.ops("shot").length + w.ops("tree").length).toBe(2);
    }
  });

  const REFUSED = "wait a few seconds and try once more; if it is still so, tell the user";

  // Other sites are refused: a listed one for less than the pause between two answers would
  // not be seen, and its picture may still be drawn. And the person is not asked about a
  // look that cannot be taken. Mutations, each red: count every fine answer, whatever its
  // site (looked at); no refusal before the ask; a port is not part of the site, nor is the
  // scheme; of an address that is not of the web, only the scheme counts.
  test("a window that goes from site to site is refused before anybody is asked", async () => {
    for (const next of [
      (n: number) => `https://s${n}.example.test/`,
      (n: number) => `https://example.test:${9000 + n}/`,
      (n: number) => `http${n % 2 === 0 ? "s" : ""}://other.test/`,
      (n: number) => `file:///tmp/page${n}.html`,
    ]) {
      for (const name of ["desktop_shot", "desktop_tree"]) {
        const w = world();
        let n = 0;
        w.hooks.after = (op) => {
          if (op === "page") w.goes(next(n++));
        };
        const r = await w.run(name);
        expect(r.isError).toBe(true);
        expect(r.content).toContain(REFUSED);
        expect(r.content).not.toContain("list");
        expect(w.asked).toEqual([]);
        expect(w.ops("tree").length + w.ops("shot").length).toBe(0);
        expect(w.at.t).toBeLessThan(5_000);
      }
    }
  });

  // Measured in Safari and Chrome: the window is between two pages for as long as the
  // new one takes to be drawn. Mutations, each red: ignore `loading`; ask first; say that
  // the window changed.
  test("a page not drawn yet is waited for, then refused with its own reason", async () => {
    for (const name of ["desktop_shot", "desktop_tree"]) {
      const slow = world();
      slow.hooks.loading = () => true;
      const r = await slow.run(name);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("still loading");
      expect(r.content).toContain(REFUSED);
      expect(slow.asked).toEqual([]);
      // Another page began to load while the person was answering.
      const late = world();
      late.hooks.ask = () => {
        late.hooks.loading = () => true;
      };
      const after = await late.run(name);
      expect(after.isError).toBe(true);
      expect(after.content).toContain(REFUSED);
      expect(late.puts).toEqual([]);
      expect(late.ops("tree")).toEqual([]);
    }
    const soon = world();
    soon.hooks.ask = () => {
      const until = soon.at.t + 900;
      soon.hooks.loading = () => soon.at.t < until;
    };
    expect((await soon.run("desktop_tree")).isError).not.toBe(true);
    // The whole steady time is counted after it has been drawn.
    expect(soon.at.t).toBeGreaterThanOrEqual(5_000 + 900 + DESKTOP_PAGE_STEADY_MS);
  });

  // Review round 12: logged out of the listed site, the person lands on the public one, which
  // has not loaded. The helper finds it drawn (the two share header and footer), and the
  // picture is still the old page's. Mutations, each red: no such rule; a loaded page is held
  // back too; hosts compared whole; a shared host is one site.
  test("a page of a listed site's own domain is looked at only once it has loaded", async () => {
    const look = async (origins: readonly string[], to: string, unloaded: boolean) => {
      const w = world({ origins });
      w.hooks.unloaded = () => unloaded;
      w.goes(to, -60_000);
      const r = await w.run("desktop_shot");
      return { refused: r.isError === true, words: r.content, asks: w.asked.length, w };
    };
    const near = [
      ["online.bank.test", "https://www.bank.test/"],
      ["online.bank.test", "https://bank.test/"],
      ["*.bank.test", "https://bank.test/"],
      ["online.bank.test:8443", "http://www.bank.test:81/"],
      ["online.bank.co.uk", "https://www.bank.co.uk/"],
      ["10.0.0.7:5001", "http://10.0.0.7/"],
    ] as const;
    for (const [entry, to] of near) {
      const r = await look([entry], to, true);
      expect({ to, refused: r.refused, asks: r.asks }).toEqual({ to, refused: true, asks: 0 });
      expect(r.w.puts).toEqual([]);
      expect(r.words).toContain(REFUSED);
      expect((await look([entry], to, false)).refused).toBe(false);
    }
    for (const [entry, to] of [
      ["online.bank.test", "https://www.other.test/"],
      ["online.bank.co.uk", "https://www.shop.co.uk/"],
      ["10.0.0.7", "http://10.0.0.8/"],
      ["mine.github.io", "https://yours.github.io/"],
      ["online.bank.test", "file:///tmp/page.html"],
    ] as const) {
      expect({ to, refused: (await look([entry], to, true)).refused }).toEqual({
        to,
        refused: false,
      });
    }
  });

  // Mutation: 600 ms, as before → nothing is waited for the second time → red.
  test("an answer more than 350 ms old proves nothing about what was shown since", async () => {
    const at = { t: 0, slept: 0 };
    const gate = new PageGate({
      call: async () => ({ window: CHROME.id, app: CHROME.app, pages: [ORDINARY] }),
      patterns: [],
      sleep: async (ms) => {
        at.t += ms;
        at.slept += 1;
      },
      now: () => at.t,
    });
    const target = { id: CHROME.id, app: CHROME.app, browser: true };
    await gate.settle(target);
    expect(at.slept).toBe(1);
    at.t += 350;
    await gate.settle(target);
    expect(at.slept).toBe(1);
    at.t += 351;
    await gate.settle(target);
    expect(at.slept).toBe(2);
  });

  // Mutation: forget the pages between two looks → every one of them waits → red.
  test("two looks in a row wait for the page once", async () => {
    const w = world();
    await w.run("desktop_tree");
    expect(w.slept.length).toBe(2);
    // The second ask is 5 s of the person's: without it nothing else is waited for.
    w.hooks.ask = () => {
      w.at.t -= 5_000;
    };
    await w.run("desktop_tree");
    expect(w.slept.length).toBe(2);
  });
});

const dialog = (text: string) =>
  new DesktopHelperError("dialog_choice", "", {
    dialog: "Alert",
    buttons: 2,
    presses: [{ label: "Delete", id: "", default: true, cancel: false }],
    text,
  });

describe("an act on a page that changed", () => {
  const ACTS: readonly (readonly [string, Record<string, unknown>])[] = [
    ["desktop_type", { text: "hello" }],
    ["desktop_keys", { keys: "down" }],
    ["desktop_keys", { keys: "cmd+w" }],
    ["desktop_mouse", { action: "click", at: { x: 0, y: 0 } }],
    ["desktop_focus", {}],
    ["desktop_close", {}],
  ];
  // Review round 9, finding 1. Mutation: no check after the answer → it lands on the
  // vault → red.
  test("ask → the person goes to the vault → allows: nothing is sent", async () => {
    for (const [name, input] of ACTS) {
      const w = world();
      await w.run("desktop_shot");
      const before = w.calls.length;
      w.hooks.ask = () => void w.goes(VAULT);
      const r = await w.run(name, { window: CHROME.id, ...input });
      expect(r.isError).toBe(true);
      expect(r.content).toContain("never read, captured or controlled");
      expect(JSON.stringify(r)).not.toContain("vault");
      const sent = w.calls.slice(before).filter((c) => OP_CLASS[c.op] === "act");
      expect(sent).toEqual([]);
    }
  });

  // Mutation: check only the first send → the second, after the dialog's own ask, lands
  // on the vault → red.
  test("the vault opens while a dialog's button is asked about: it is not pressed", async () => {
    const w = world();
    await w.run("desktop_shot");
    let sends = 0;
    w.hooks.input = () => {
      sends += 1;
      throw dialog("Delete it?");
    };
    let asks = 0;
    w.hooks.ask = () => {
      asks += 1;
      if (asks === 2) w.goes(VAULT);
    };
    const r = await w.run("desktop_keys", { window: CHROME.id, keys: "enter" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("never read, captured or controlled");
    expect(asks).toBe(2);
    expect(sends).toBe(1);
  });

  // The words of a dialog are read by the helper as it acts. Mutation: no check after
  // that refusal → the vault's own dialog is in the next ask → red.
  test("a dialog of the vault, met by an act: its words are in no ask", async () => {
    const w = world();
    await w.run("desktop_shot");
    w.hooks.input = () => {
      w.goes(VAULT, -10);
      throw dialog(SECRET);
    };
    const r = await w.run("desktop_keys", { window: CHROME.id, keys: "enter" });
    expect(r.isError).toBe(true);
    expect(w.asked.length).toBe(2);
    expect(JSON.stringify([r, w.asked.map(({ preview: _, ...a }) => a)])).not.toContain(SECRET);
  });
});

describe("titles", () => {
  // Review round 9, finding 3. Mutation: show the title of the list → red.
  test("a listed page left while its window is listed: its title is in no list", async () => {
    const w = world({ windows: [{ ...CHROME, title: "My vault — hunter2" }] });
    const model = await w.run("desktop_windows", {});
    expect(model.content).toContain("w-chrome · Google Chrome · «Page example.test»");
    expect(model.content).not.toContain("hunter2");
    const phone = await w.set.windowsForPerson("s1");
    expect(JSON.stringify(phone)).not.toContain("hunter2");
  });

  // The title may change after the address does. Mutation: take it from the first
  // answer, or from one answer only → red.
  test("a title that lags behind the address is not taken for the new page's", async () => {
    for (let when = -400; when < 800; when += 5) {
      // Into the vault, its title first and the address after; then out of it, the address
      // first and the title after.
      for (const [from, to, titleAfter] of [
        [ORDINARY, VAULT, -50],
        [VAULT, ORDINARY, 100],
      ] as const) {
        const w = world();
        w.hooks.ask = () => {
          w.goes(from, -60_000);
          w.goes(to, when);
          const turns = w.at.t + when + titleAfter;
          w.hooks.title = () =>
            (w.at.t < turns ? from : to) === VAULT ? "My vault — hunter2" : "Ordinary";
        };
        const r = await w.run("desktop_windows", {});
        expect(r.content).not.toContain("hunter2");
      }
    }
  });

  // An ask, the helper's capsule and the phone's pause view all show it. Mutation: the
  // listed title in the ask → red.
  test("an ask and a token carry the title of the page that was checked", async () => {
    const w = world({ windows: [{ ...CHROME, title: "My vault — hunter2" }] });
    await w.run("desktop_type", { window: CHROME.id, text: "hello" });
    expect(JSON.stringify(w.asked)).toContain("Page example.test");
    expect(w.armed.length).toBe(1);
    await w.set.viewOpen("s1", CHROME.id, CHROME.app, { id: "d" }, "A");
    expect(w.armed.length).toBe(2);
    expect(JSON.stringify([w.asked.map(({ preview: _, ...r }) => r), w.armed])).not.toContain(
      "hunter2",
    );
  });
});

describe("the tabs of a window", () => {
  const bounds = { x: 10, y: 10, w: 100, h: 20 };
  const MAC: readonly (readonly [number, string, string, string?])[] = [
    [0, "AXWindow", "Page"],
    [1, "AXTabGroup", ""],
    [2, "AXRadioButton", "Front title", "1"],
    [3, "AXStaticText", "Front title"],
    [2, "AXRadioButton", "Bank hunter2", "0"],
    [3, "AXButton", "Close Bank hunter2"],
    [4, "AXStaticText", "hunter2", "hunter2"],
    [2, "AXRadioButton", "No state hunter2"],
    // The header of a group of tabs lists their titles.
    [2, "AXTabGroup", "Bank hunter2, Mail hunter2"],
    [3, "AXStaticText", "Mail hunter2"],
    [2, "AXButton", "2 tabs, Mail hunter2", "hunter2"],
    [1, "AXTabGroup", "Pinned hunter2"],
    [2, "AXWebArea", "A side page"],
    [3, "AXTabGroup", "Size and colour"],
    [1, "AXGroup", "toolbar"],
    [2, "AXWebArea", "Page"],
    [3, "AXRadioButton", "Express delivery", "0"],
    [1, "AXButton", "Downloads"],
  ];
  const WIN: typeof MAC = MAC.map(([depth, role, name, value]) => [
    depth,
    {
      AXRadioButton: "tab",
      AXWebArea: "document",
      AXStaticText: "text",
      AXTabGroup: "tab group",
    }[role] ?? "pane",
    name,
    value,
  ]);
  const nodesOf = (rows: typeof MAC, windows: boolean) =>
    rows.map(([depth, role, name, value], i) => ({
      i,
      depth,
      role,
      name,
      bounds,
      ...(value === undefined ? {} : windows ? { selected: value === "1" } : { value }),
    }));

  // Review round 10, medium 2: which site a tab in the background has is not known.
  // Mutations, each red: give every name; hide by the tab alone and not what is in it; a
  // tab that does not say counts as selected; hide the radio buttons of the page too. Round
  // 11, each red: name the strip or a group in it (on either system), or what else is in it;
  // hide the tab lists of the page too.
  test("only the selected tab has a title, on both systems; the others can be used", async () => {
    for (const [rows, windows] of [
      [MAC, false],
      [WIN, true],
    ] as const) {
      const w = world();
      w.hooks.nodes = nodesOf(rows, windows);
      const { content } = await w.run("desktop_tree");
      expect(content).not.toContain("hunter2");
      for (const kept of [
        "Front title",
        "Express delivery",
        "Downloads",
        "toolbar",
        "A side page",
        "Size and colour",
      ]) {
        expect(content).toContain(kept);
      }
      expect(content.split(HIDDEN_TAB_NAME).length).toBe(3);
      const click = { window: CHROME.id, action: "click", node: 4 };
      const r = await w.run("desktop_mouse", click);
      expect(r.isError).not.toBe(true);
      expect(JSON.stringify([r, w.asked.map(({ preview: _, ...a }) => a)])).not.toContain(
        "hunter2",
      );
      // The helper finds the tab again by its real name.
      expect(JSON.stringify(w.ops("input").at(-1)?.args)).toContain("Bank hunter2");
    }
  });

  // Mutation: hide them in any window → red.
  test("another app's radio buttons and tabs keep their names", async () => {
    const w = world();
    w.hooks.nodes = nodesOf(MAC, false);
    const { content } = await w.run("desktop_tree", { window: NOTES.id });
    expect(content).toContain("Bank hunter2");
  });
});

describe("a live picture", () => {
  // Review round 10, low: two answers of a slow Windows helper (1.5 s each) and the time
  // between them. Mutation: the 2 s of one answer, at the open or at the start → red.
  test("a slow helper has the time to answer twice before a picture is given up", async () => {
    const limits: number[] = [];
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return timeout(ms);
    });
    try {
      const w = world();
      const id = await view(w);
      expect(limits.length).toBe(1);
      expect((await w.set.liveStart("s1", id, "v=0", "A")).ok).toBe(true);
      expect(limits.length).toBe(3);
      expect(Math.min(...limits)).toBeGreaterThanOrEqual(2 * 1_500 + DESKTOP_PAGE_STEADY_MS);
    } finally {
      spy.mockRestore();
    }
  });

  const view = async (w: ReturnType<typeof world>) => {
    const opened = await w.set.viewOpen("s1", CHROME.id, CHROME.app, { id: "dev" }, "A");
    if (!opened.ok) throw new Error(opened.reason);
    return opened.viewId;
  };

  // Mutation: check only before the start → the phone gets the answer and connects → red.
  test("the vault opens while the picture starts: the phone gets no answer", async () => {
    const w = world();
    const id = await view(w);
    w.hooks.after = (op) => {
      if (op === "stream_start") w.goes(VAULT);
    };
    expect(await w.set.liveStart("s1", id, "v=0", "A")).toEqual({ ok: false, reason: "gone" });
    expect(w.ops("stream_stop").length).toBe(1);
    expect(w.lines.at(-1)).toContain("result=refused reason=gone detail=never-page");
  });

  // Mutation: start at the first fine answer → the vault is still drawn → red.
  test("it starts only once the page has been there long enough", async () => {
    const w = world({ lag: 250 });
    w.goes(VAULT, -60_000);
    w.goes(ORDINARY);
    const left = w.at.t;
    await w.set.liveStart("s1", await view(w), "v=0", "A");
    expect(w.ops("stream_start").length).toBe(1);
    expect(w.at.t - left).toBeGreaterThan(DESKTOP_PAGE_STEADY_MS);
  });

  // Review round 9, low 7. Mutation: log the reason alone → red.
  test("«page-unknown» says which case it was, never the address or the title", async () => {
    const w = world();
    const id = await view(w);
    expect((await w.set.liveStart("s1", id, "v=0", "A")).ok).toBe(true);
    w.goes("");
    for (let i = 0; i < 2; i++) {
      for (const tick of [...w.ticks]) tick();
      for (let k = 0; k < 20; k++) await Promise.resolve();
    }
    const end = w.lines.find((l) => l.startsWith("desktop view end")) ?? "";
    expect(end).toContain("reason=page-unknown detail=no-address");
    expect(w.lines.some((l) => l.startsWith("live stop") && l.includes("detail=no-address"))).toBe(
      true,
    );
    expect(await w.set.viewOpen("s1", CHROME.id, CHROME.app, { id: "dev" }, "A")).toEqual({
      ok: false,
      reason: "page-unknown",
    });
    expect(w.lines.at(-1)).toBe(
      "desktop view refused app=Google Chrome reason=page-unknown detail=no-address",
    );
    expect(w.lines.join("\n")).not.toMatch(/example|Page /);
  });
});

/** Every tool, on a browser window where it takes one. */
const EVERY: Record<string, Record<string, unknown>> = {
  desktop_windows: {},
  desktop_shot: { window: CHROME.id },
  desktop_tree: { window: CHROME.id },
  desktop_type: { window: CHROME.id, text: "hello" },
  desktop_keys: { window: CHROME.id, keys: "down" },
  desktop_mouse: { window: CHROME.id, action: "click", at: { x: 0, y: 0 } },
  // Refused for a browser; it goes through the same two functions on another window.
  desktop_do: {
    window: NOTES.id,
    steps: [{ do: "keys", keys: "down" }],
    crop: true,
  },
  desktop_focus: { window: CHROME.id },
  desktop_launch: { app: "Notes" },
  desktop_close: { window: CHROME.id },
  desktop_clipboard: { action: "read" },
};

describe("nothing goes round the gate", () => {
  // Every tool and every person's entry, on a browser window: each look has the page asked
  // right before and right after it, each act right before. Mutation: call the helper
  // directly from a tool → red. A tool that is not here fails the last assertion.
  for (const whole of [false, true]) {
    const under = whole ? " under the whole-computer consent" : "";
    test(`every look is between two page checks, every act after one${under}`, async () => {
      const w = world(whole ? { atThePc: true } : {});
      if (whole) await w.consent();
      const inputs = {
        ...EVERY,
      };
      expect(w.tools.map((t) => t.name).sort()).toEqual(Object.keys(inputs).sort());
      for (const { name } of w.tools) await w.run(name, inputs[name] ?? {});
      // What the consent lends is not asked, a browser's window too (browser-asks-simplify
      // D7: an ordinary app for the desktop); its page is still checked, below.
      const asks = (about: RegExp) => w.asked.filter((a) => about.test(a.title ?? "")).length;
      expect(asks(/Scratch|Notes/) === 0).toBe(whole);
      expect(asks(/Google Chrome|Page example/) === 0).toBe(whole);
      const opened = await w.set.viewOpen("s1", CHROME.id, CHROME.app, { id: "dev" }, "A");
      if (!opened.ok) throw new Error(opened.reason);
      await w.set.liveStart("s1", opened.viewId, "v=0", "A");
      const seen = new Set<string>();
      for (const [i, call] of w.calls.entries()) {
        const kind = OP_CLASS[call.op];
        if (kind !== "look" && kind !== "act") continue;
        seen.add(call.op);
        if (call.args.window === NOTES.id) continue;
        expect(w.calls[i - 1]).toMatchObject({ op: "page", args: { window: CHROME.id } });
        if (kind === "look") {
          expect(w.calls[i + 1]).toMatchObject({ op: "page", args: { window: CHROME.id } });
        }
      }
      const all = Object.entries(OP_CLASS).filter(([, kind]) => kind === "look" || kind === "act");
      expect([...seen].sort()).toEqual(all.map(([op]) => op).sort());
      // A window that is not a browser's costs no question.
      expect(w.ops("page").some((c) => c.args.window === NOTES.id)).toBe(false);
    });
  }

  // feat/desktop-whole-pc: the consent is for apps, never for a listed page. Mutation: the
  // gate finds no page refused (`verdict` always `undefined`) → red.
  test("under the consent a listed page is in no picture, tree, list or live view", async () => {
    const w = world({ atThePc: true });
    w.goes(VAULT, -60_000);
    await w.consent();
    const out: string[] = [];
    for (const { name } of w.tools) {
      const input = EVERY[name] ?? {};
      const result = await w.run(name, input);
      out.push(JSON.stringify(result));
      if (input.window === CHROME.id) expect([name, result.isError]).toEqual([name, true]);
    }
    // Notes was lent, so the consent stood all along; and the rest is what nobody saw.
    expect(w.ops("input").length).toBeGreaterThan(0);
    const opened = await w.set.viewOpen("s1", CHROME.id, CHROME.app, { id: "dev" }, "A");
    out.push(JSON.stringify(opened));
    expect(opened.ok).toBe(false);
    const touched = w.calls.filter(
      (c) => c.args.window === CHROME.id && ["look", "act"].includes(OP_CLASS[c.op]),
    );
    expect(touched).toEqual([]);
    expect(w.ops("stream_start")).toEqual([]);
    expect(w.puts).not.toContain(VAULT);
    for (const ask of w.asked) out.push(`${ask.title} ${JSON.stringify(ask)}`);
    for (const secret of [SECRET, "My vault", CHROME.title, "bitwarden"]) {
      expect(out.join("\n")).not.toContain(secret);
    }
  });

  // Mutation: hand out the title the list gave → red.
  test("a browser window's title does not leave the gate with the list", async () => {
    const gate = new PageGate({
      call: async () => ({ windows: [CHROME, NOTES], displays: [] }),
      patterns: [],
      sleep: async () => {},
      now: () => 0,
    });
    expect((await gate.windows()).map((w) => w.title)).toEqual(["", "Scratch"]);
    // A look, a list or an act cannot be sent as if it were none.
    for (const op of ["shot", "windows", "input", "page"]) {
      await expect(gate.plain(op as never, {})).rejects.toThrow("page gate");
    }
  });

  // The source itself: a look or an act is sent to a helper in ONE file. Mutations, each
  // red: `options.backend.call("shot", …)` or `link.call("tree", …)` anywhere else;
  // `link.call(op, …)` with a variable; `const { call } = desktopLink`; the link handed to
  // a new file.
  test("no other source file sends a look, a list or an act to a helper", async () => {
    const root = join(import.meta.dir, "..", "..", "..");
    const plain = Object.entries(OP_CLASS).flatMap(([op, kind]) => (kind === "plain" ? [op] : []));
    const namesLink = /\b(Desktop(Backend|Link|HelperOp)|createDesktopLink|desktopLink)\b/;
    const named: string[] = [];
    const found: string[] = [];
    for (const pattern of ["packages/*/src/**/*.{ts,tsx}", "apps/*/src/**/*.{ts,tsx}"]) {
      for await (const path of new Glob(pattern).scan({ cwd: root })) {
        let text = await Bun.file(join(root, path)).text();
        if (!namesLink.test(text)) continue;
        named.push(path);
        if (path.endsWith("desktop-page-gate.ts")) continue;
        const allowed =
          // The toolset's backend is handed to the gate, once, and used nowhere else.
          path.endsWith("tools/src/desktop.ts")
            ? /new PageGate\(\{[\s\S]*?\n {2}\}\);/
            : // The one wrapper, which is that backend.
              path.endsWith("cli/src/desktop-link.ts")
              ? /withIdentities\(op, await link\.call\(op, args, signal\)\)/
              : undefined;
        if (allowed !== undefined) {
          expect(text).toMatch(allowed);
          text = text.replace(allowed, "");
        }
        text = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
        const sent = new RegExp(`\\.call\\b(?!\\(\\s*["'](${plain.join("|")})["'],)`);
        if (sent.test(text) || /\{[^{}]*\bcall\b[^{}]*\}\s*=[^=>]/.test(text)) found.push(path);
        // Asking the link for a fresh helper process sees no window and acts on none.
        const bare = text.replace("options.backend.replaceWhenIdle?.(nothingArmed);", "");
        if (
          path.endsWith("tools/src/desktop.ts") &&
          /\bbackend\b(?!: DesktopBackend;)/.test(bare)
        ) {
          found.push(`${path}: backend`);
        }
      }
    }
    expect(found).toEqual([]);
    expect(named.sort()).toEqual([
      "packages/cli/src/desktop-link.ts",
      "packages/cli/src/serve.ts",
      "packages/cli/src/worker.ts",
      "packages/tools/src/desktop-page-gate.ts",
      "packages/tools/src/desktop-wire.ts",
      "packages/tools/src/desktop.ts",
    ]);
  });
});
