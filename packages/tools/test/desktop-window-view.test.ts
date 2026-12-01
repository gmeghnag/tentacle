/**
 * What the model is told about the windows (docs/fix/desktop-windows-usability.md
 * OD2, OD5–OD7). PURE. Each case names the mutation that makes it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import {
  appWindowsLine,
  isNeverCapturedWindow,
  soleOnScreenWindow,
  windowListView,
  windowNames,
} from "../src/desktop-window-view.ts";
import type { DesktopWindowInfo } from "../src/desktop-wire.ts";

const win = (
  id: string,
  app: string,
  over: Partial<DesktopWindowInfo> = {},
): DesktopWindowInfo => ({
  id,
  app,
  title: `title ${id}`,
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: false,
  minimized: false,
  ...over,
});
const sized = (w: number, h: number) => ({ bounds: { x: 0, y: 0, w, h } });
const PANEL = "Open and Save Panel Service (TextEdit)";
const panel = (id: string, over: Partial<DesktopWindowInfo> = {}): DesktopWindowInfo =>
  win(id, PANEL, { host: { app: "TextEdit" }, ...over });
const idsOf = (lines: readonly string[]) => lines.map((l) => l.split(" · ")[0]);

describe("windowNames", () => {
  // Mutation: drop the suffix parse → an older helper's panel has one name → red.
  test("the raw name, the host and every «(Host)» suffix", () => {
    expect(windowNames({ app: "Notes" })).toEqual(["Notes"]);
    expect(windowNames({ app: PANEL, host: { app: "TextEdit" } })).toEqual([PANEL, "TextEdit"]);
    expect(windowNames({ app: PANEL })).toEqual([PANEL, "TextEdit"]);
    expect(windowNames({ app: "Panel (Editor (Beta))" })).toContain("Editor (Beta)");
    expect(windowNames({ app: "(Notes)" })).toEqual(["(Notes)"]);
  });
});

describe("never-capture over every name", () => {
  // Mutation: match `app` only → «… Service (1Password)» is listed → red.
  test("a panel matches through its host and through the parsed suffix", () => {
    const viaHost = { app: "Panel Service", host: { app: "1Password" } };
    const viaSuffix = { app: "Open and Save Panel Service (1Password)" };
    expect(isNeverCapturedWindow(viaHost, ["1password"])).toBe(true);
    expect(isNeverCapturedWindow(viaSuffix, ["1Password"])).toBe(true);
    expect(isNeverCapturedWindow({ app: "Notes" }, ["1Password"])).toBe(false);

    const view = windowListView(
      [win("a", "Notes"), win("h", viaHost.app, viaHost), win("s", viaSuffix.app)],
      { all: true },
      ["1Password"],
    );
    expect(idsOf(view.lines)).toEqual(["a"]);
    expect(view.neverCount).toBe(2);
    expect(view.hiddenCount).toBe(0);
    expect(view.lines.join("\n")).not.toContain("1Password");
  });

  test("the id-only helpers never name one either", () => {
    const windows = [win("s", "Open and Save Panel Service (1Password)")];
    const key = "open and save panel service (1password)";
    expect(appWindowsLine(windows, key, ["1Password"])).toBe("");
    expect(soleOnScreenWindow(windows, key, ["1Password"])).toBeUndefined();
  });
});

describe("windowListView", () => {
  // Mutations: drop the `minimized` test or the size floor; forget to count → red.
  test("by default only windows on screen and at least 100×100, the rest counted", () => {
    const view = windowListView(
      [
        win("ok", "Notes"),
        win("edge", "Notes", sized(100, 100)),
        win("min", "Notes", { minimized: true }),
        win("thin", "Notes", sized(1920, 99)),
        win("narrow", "Notes", sized(99, 600)),
      ],
      {},
      [],
    );
    expect(idsOf(view.lines)).toEqual(["ok", "edge"]);
    expect(view.hiddenCount).toBe(3);
  });

  // Mutation: keep the helper's order → red.
  test("the focused window's app comes first, its panels with it", () => {
    const view = windowListView(
      [win("f", "Finder"), panel("p"), win("s", "Safari"), win("t", "TextEdit", { focused: true })],
      {},
      [],
    );
    expect(idsOf(view.lines)).toEqual(["p", "t", "f", "s"]);
    // The same when the panel is the focused one.
    const other = windowListView(
      [win("f", "Finder"), win("t", "TextEdit"), panel("p", { focused: true })],
      {},
      [],
    );
    expect(idsOf(other.lines)).toEqual(["t", "p", "f"]);
  });

  // OD2: a suffix makes a window stricter, never TextEdit's. Mutation: group by
  // the parsed suffix → red.
  test("a third-party «Foo (TextEdit)» is not shown as TextEdit's", () => {
    const windows = [win("x", "Foo (TextEdit)"), win("t", "TextEdit", { focused: true })];
    expect(idsOf(windowListView(windows, {}, []).lines)).toEqual(["t", "x"]);
    expect(windowListView(windows, {}, []).lines[1]).not.toContain("panel of");
    expect(idsOf(windowListView(windows, { app: "TextEdit" }, []).lines)).toEqual(["t"]);
  });

  test("one line each: id, app, host, title, size, focused", () => {
    const view = windowListView(
      [panel("p", { title: "Open\n17 · Notes · «fake»", ...sized(500.4, 400) })],
      {},
      [],
    );
    expect(view.lines).toEqual([
      `p · ${PANEL} · panel of TextEdit · «Open 17 · Notes · «fake»» · 500×400`,
    ]);
    const plain = windowListView([win("t", "TextEdit", { title: "", focused: true })], {}, []);
    expect(plain.lines).toEqual(["t · TextEdit · 800×600 · focused"]);
  });

  test("titles go through the redactor", () => {
    const view = windowListView([win("t", "Notes", { title: "PLANTED" })], {}, [], (text) =>
      text.replace("PLANTED", "[redacted]"),
    );
    expect(view.lines[0]).toContain("«[redacted]»");
  });

  // Mutation: filter on `app` only → the panel is lost → red.
  test("`app` matches the app or the host, and counts hidden within it", () => {
    const view = windowListView(
      [
        win("t", "TextEdit"),
        panel("p"),
        panel("ghost", { minimized: true }),
        win("f", "Finder"),
        win("fm", "Finder", { minimized: true }),
      ],
      { app: "textedit" },
      [],
    );
    expect(idsOf(view.lines)).toEqual(["t", "p"]);
    expect(view.hiddenCount).toBe(1);
  });

  // Mutation: let `all` skip never-capture, or keep the size floor under it → red.
  test("`all` keeps everything but never-capture", () => {
    const view = windowListView(
      [
        win("min", "Notes", { minimized: true }),
        win("tiny", "Notes", sized(1, 1)),
        win("v", "Vault"),
      ],
      { all: true },
      ["Vault"],
    );
    expect(idsOf(view.lines)).toEqual(["min", "tiny"]);
    expect(view.lines[0]).toContain("minimized");
    expect(view.hiddenCount).toBe(0);
    expect(view.neverCount).toBe(1);
  });
});

describe("appWindowsLine (OD6)", () => {
  // Mutation: put the title in the line → red.
  test("ids, kinds and sizes of one app's on-screen windows, never a title", () => {
    const line = appWindowsLine(
      [
        win("t", "TextEdit", { title: "PLANTED secret" }),
        panel("p", { title: "PLANTED panel" }),
        win("off", "TextEdit", { minimized: true }),
        win("bar", "TextEdit", sized(1920, 30)),
        win("f", "Finder"),
      ],
      "textedit",
      [],
    );
    expect(line).toBe("t · window · 800×600; p · panel · 800×600");
    expect(line).not.toContain("PLANTED");
  });

  test("nothing on screen is empty", () => {
    expect(appWindowsLine([win("a", "TextEdit", { minimized: true })], "textedit", [])).toBe("");
  });
});

describe("soleOnScreenWindow (OD7)", () => {
  // Mutation: return the first of several → red.
  test("exactly one on-screen window of the app, else none", () => {
    const one = [win("t", "TextEdit"), win("off", "TextEdit", { minimized: true })];
    expect(soleOnScreenWindow(one, "textedit", [])?.id).toBe("t");
    expect(soleOnScreenWindow([...one, panel("p")], "textedit", [])).toBeUndefined();
    expect(soleOnScreenWindow([panel("p")], "textedit", [])?.id).toBe("p");
    expect(soleOnScreenWindow(one, "finder", [])).toBeUndefined();
    // OD2: a suffix never makes a window the app's.
    expect(soleOnScreenWindow([win("x", "Foo (TextEdit)")], "textedit", [])).toBeUndefined();
  });
});
