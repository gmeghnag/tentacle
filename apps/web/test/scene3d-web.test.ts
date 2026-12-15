/**
 * docs/feat/web-scene3d-view.md T5: the web's scene3d decisions, pure.
 * Mutation: let the live reducer keep the previous key on a click → red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SCENE3D_MARKS_DEFAULT, summarizeScene, validateScene } from "@tentacle/core";
import { scene3dRowView } from "../../mobile/src/scene3d-row.ts";
import { darkPalette, lightPalette } from "../../mobile/src/theme.ts";
import type { ToolRow, Row as TranscriptRow } from "../../mobile/src/transcript-rows.ts";
import {
  WEB_SCENE3D_WIDTH,
  type WebScene3dLive,
  frameReply,
  isSceneBlock,
  isWebBlockRow,
  liveUpdates,
  memoLoad,
  overlayKey,
  rowOptions,
  visibilityRequest,
  webLiveReduce,
  webScene3dWords,
} from "../src/scene3d-web.ts";
import { railItems } from "../src/step-view.ts";

const SCENE = {
  v: 1,
  title: "Balcone",
  objects: [{ id: "slab", type: "box", size: [4.2, 0.2, 1.3], at: [0, 0.1, 0] }],
  variants: [{ name: "Sera", lights: { preset: "evening" } }],
};
const summary = (raw: unknown): string => {
  const r = validateScene(raw, { mode: "tool" });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return summarizeScene(r.spec).line;
};
const sceneRow = (key: string, over: Record<string, unknown> = {}): ToolRow =>
  ({
    kind: "tool",
    key,
    id: key,
    name: "scene3d",
    label: "scene3d",
    args: JSON.stringify(SCENE),
    status: "ok",
    output: summary(SCENE),
    ...over,
  }) as unknown as ToolRow;
const bash = (key: string): ToolRow =>
  ({
    kind: "tool",
    key,
    id: key,
    name: "bash",
    label: "bash",
    args: "{}",
    status: "ok",
  }) as unknown as ToolRow;

describe("isSceneBlock / isWebBlockRow (OD9)", () => {
  test("a settled scene3d call with valid args is a block", () => {
    expect(isSceneBlock(sceneRow("s"))).toBe(true);
    expect(isWebBlockRow(sceneRow("s"))).toBe(true);
  });

  test("running, error, denied, a non-summary output or forged args are not", () => {
    for (const status of ["running", "queued", "error", "denied"])
      expect(isSceneBlock(sceneRow("s", { status }))).toBe(false);
    expect(isSceneBlock(sceneRow("s", { output: "objects[0].size: bad" }))).toBe(false);
    expect(isSceneBlock(sceneRow("s", { args: '{"v":1,"title":"x","objects":"no"}' }))).toBe(false);
    expect(isSceneBlock(sceneRow("s", { args: "not json" }))).toBe(false);
    expect(isSceneBlock(bash("b"))).toBe(false);
  });

  test("a scene the tool repaired is a block too (docs/fix/scene3d-repaired-scene-rows.md)", () => {
    const args = readFileSync(
      join(
        import.meta.dir,
        "../../../packages/core/test/fixtures/scene3d/stringified/string-version.json",
      ),
      "utf8",
    );
    const repaired = sceneRow("r", { args, output: 'Scene "Block": 1 object' });
    expect(isSceneBlock(repaired)).toBe(true);
    expect(isWebBlockRow(repaired)).toBe(true);
    expect(scene3dRowView(repaired, rowOptions(false, 1, "en", null))?.kind).toBe("scene");
  });

  test("a scene between two tools is never folded into «Ran N tools»", () => {
    const rows: TranscriptRow[] = [bash("a"), bash("b"), sceneRow("s"), bash("c"), bash("d")];
    const { items } = railItems({
      rows,
      running: false,
      isBlock: isWebBlockRow,
      openGroups: [],
      openSteps: [],
    });
    expect(
      items.map((i) => (i.kind === "groupHeader" ? i.text : i.kind === "row" ? i.row.key : i.kind)),
    ).toEqual(["Ran 2 tools", "s", "Ran 2 tools"]);
  });
});

describe("rowOptions (OD6)", () => {
  test("720 CSS px (the prose column) × the device ratio, 4:3, the scheme's palette, the locale", () => {
    const o = rowOptions(true, 2, "it-IT", null);
    expect(o).toEqual({
      palette: darkPalette,
      width: WEB_SCENE3D_WIDTH,
      pixelRatio: 2,
      locale: "it-IT",
      selected: null,
    });
    expect(WEB_SCENE3D_WIDTH).toBe(720);
    const v = scene3dRowView(sceneRow("s"), o);
    expect(v?.kind === "scene" ? [v.poster.width, v.poster.height] : null).toEqual([1440, 1080]);
    expect(rowOptions(false, 1, "en", 0).palette).toBe(lightPalette);
  });

  test("the ratio is clamped by the row (≤ 3×, ≤ 2048 px); a bad ratio is 1×", () => {
    const at = (dpr: number) => {
      const v = scene3dRowView(sceneRow("s"), rowOptions(false, dpr, "en", null));
      return v?.kind === "scene" ? v.poster.width : null;
    };
    expect(at(5)).toBe(2048);
    expect(at(Number.NaN)).toBe(720);
    expect(at(0)).toBe(720);
  });
});

describe("webLiveReduce (OD7): one live scene per page", () => {
  const run = (...events: Parameters<typeof webLiveReduce>[1][]): WebScene3dLive =>
    events.reduce<WebScene3dLive>(webLiveReduce, null);

  test("click A → A live in its row; click B → B live, A back to its poster", () => {
    expect(run({ t: "click", key: "a" })).toEqual({ key: "a", where: "row" });
    expect(run({ t: "click", key: "a" }, { t: "click", key: "b" })).toEqual({
      key: "b",
      where: "row",
    });
  });

  test("expand → the overlay; close → nothing live", () => {
    expect(run({ t: "click", key: "a" }, { t: "expand", key: "a" })).toEqual({
      key: "a",
      where: "full",
    });
    expect(run({ t: "expand", key: "b" })).toEqual({ key: "b", where: "full" });
    expect(run({ t: "click", key: "a" }, { t: "expand", key: "a" }, { t: "close" })).toBeNull();
  });

  test("release of the live key → nothing; of another key → unchanged", () => {
    expect(run({ t: "click", key: "a" }, { t: "release", key: "a" })).toBeNull();
    expect(run({ t: "click", key: "a" }, { t: "release", key: "b" })).toEqual({
      key: "a",
      where: "row",
    });
  });

  test("a row's release does not close the overlay it expanded into", () => {
    expect(run({ t: "expand", key: "a" }, { t: "release", key: "a" })).toEqual({
      key: "a",
      where: "full",
    });
  });

  test("unmount of the live key clears row or overlay; of a non-live key → unchanged", () => {
    expect(run({ t: "click", key: "a" }, { t: "unmount", key: "a" })).toBeNull();
    expect(run({ t: "expand", key: "a" }, { t: "unmount", key: "a" })).toBeNull();
    expect(run({ t: "expand", key: "a" }, { t: "unmount", key: "b" })).toEqual({
      key: "a",
      where: "full",
    });
  });
});

describe("frameReply: the source check, then the strict acceptor", () => {
  const frame = { name: "frame" };
  const pending = new Set(["l1"]);
  const ready = JSON.stringify({ t: "ready", id: "l1" });

  test("a reply from the frame with a pending id is accepted", () => {
    expect(frameReply({ source: frame, data: ready }, frame, pending)).toEqual({
      t: "ready",
      id: "l1",
    });
  });

  test("another source, no frame, non-string data, an unknown id → null", () => {
    expect(frameReply({ source: { name: "other" }, data: ready }, frame, pending)).toBeNull();
    expect(frameReply({ source: null, data: ready }, null, pending)).toBeNull();
    expect(
      frameReply({ source: frame, data: { t: "ready", id: "l1" } }, frame, pending),
    ).toBeNull();
    expect(
      frameReply({ source: frame, data: JSON.stringify({ t: "ready", id: "x" }) }, frame, pending),
    ).toBeNull();
  });
});

describe("webScene3dWords (OD8)", () => {
  test("Italian and English pointer words; the rest is the phone's", () => {
    const it = webScene3dWords("it-IT");
    expect([it.tap, it.hint, it.fullScreen]).toEqual([
      "Clicca per ruotare",
      "Trascina per ruotare · rotella per lo zoom",
      "Schermo intero",
    ]);
    const en = webScene3dWords("en-US");
    expect([en.tap, en.hint, en.failed]).toEqual([
      "Click to rotate",
      "Drag to rotate · scroll to zoom",
      "Can't show this scene",
    ]);
    expect(webScene3dWords("de").tap).toBe("Click to rotate");
  });
});

describe("overlayKey (OD11)", () => {
  const k = (
    key: string,
    mod: Partial<Record<"ctrlKey" | "metaKey" | "altKey", boolean>> = {},
  ) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mod,
  });
  const both = { labels: true, measures: true };

  test("Esc closes; L / M toggle when the scene has them", () => {
    expect(overlayKey(k("Escape"), both)).toBe("close");
    expect(overlayKey(k("l"), both)).toBe("labels");
    expect(overlayKey(k("M"), both)).toBe("measures");
    expect(overlayKey(k("l"), { labels: false, measures: true })).toBeNull();
    expect(overlayKey(k("m"), { labels: true, measures: false })).toBeNull();
    expect(overlayKey(k("x"), both)).toBeNull();
  });

  test("a modified key is never ours (Cmd+L, Ctrl+M, Alt+Esc)", () => {
    expect(overlayKey(k("l", { metaKey: true }), both)).toBeNull();
    expect(overlayKey(k("m", { ctrlKey: true }), both)).toBeNull();
    expect(overlayKey(k("Escape", { altKey: true }), both)).toBeNull();
  });
});

describe("liveUpdates / visibilityRequest / memoLoad", () => {
  const base = { variant: null, marks: SCENE3D_MARKS_DEFAULT };

  test("nothing before show; a preset or marks change is one request each", () => {
    expect(liveUpdates(null, { variant: 0, marks: base.marks })).toEqual([]);
    expect(liveUpdates(base, base)).toEqual([]);
    expect(liveUpdates(base, { ...base, marks: { ...base.marks } })).toEqual([]);
    const marks = { ...base.marks, measures: !base.marks.measures };
    expect(liveUpdates(base, { variant: 0, marks })).toEqual([
      { op: "variant", variant: 0 },
      { op: "marks", marks },
    ]);
  });

  test("a hidden tab pauses physics; a shown one asks nothing", () => {
    expect(visibilityRequest(true)).toEqual({ op: "physics", action: "pause" });
    expect(visibilityRequest(false)).toBeNull();
  });

  test("the loader is shared while it succeeds, and retried after a failure", async () => {
    let calls = 0;
    let fail = true;
    const load = memoLoad(async () => {
      calls += 1;
      if (fail) throw new Error("offline");
      return "page";
    });
    await expect(load()).rejects.toThrow("offline");
    fail = false;
    expect(await load()).toBe("page");
    expect(await load()).toBe("page");
    expect(calls).toBe(2);
  });
});
