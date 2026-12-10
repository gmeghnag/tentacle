/**
 * docs/feat/web-inline-visuals.md — the pure decisions: which row is which
 * visual, the image's byte rules, the width quantiser, the renderer request.
 * Mutations: image sniff → claimed MIME; cap `>` → `>=`; lane → "wide" (all red).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderRequestScript } from "../../mobile/src/diagram-renderer-page.ts";
import { diagramThemeVariables } from "../../mobile/src/diagram-theme.ts";
import { darkPalette } from "../../mobile/src/theme.ts";
import { VISUAL_LANE, rowLane } from "../src/block-lane.ts";
import { isWebBlockRow, visualKind } from "../src/scene3d-web.ts";
import {
  IMAGE_MAX_BYTES,
  WEB_MONO,
  imageDataUri,
  imageMetaOf,
  quantizeWidth,
  requestOfScript,
  webDiagramVariables,
} from "../src/visual-web.ts";
import { PNG, bashRow, chartRow, diagramRow, imageRow, meta } from "./support/visual-fixtures.ts";

describe("visualKind", () => {
  test("classifies chart / diagram / image; a plain tool is null", () => {
    expect(visualKind(chartRow())).toBe("chart");
    expect(visualKind(diagramRow())).toBe("diagram");
    expect(visualKind(imageRow())).toBe("image");
    expect(visualKind(bashRow())).toBeNull();
  });

  test("forged args and error/denied calls are null (the generic row)", () => {
    expect(visualKind(chartRow("c", { args: '{"x":1}' }))).toBeNull();
    expect(visualKind(chartRow("c", { status: "error" }))).toBeNull();
    expect(visualKind(chartRow("c", { status: "denied" }))).toBeNull();
    expect(visualKind(diagramRow("d", { args: "not json" }))).toBeNull();
    expect(visualKind(diagramRow("d", { status: "error" }))).toBeNull();
    expect(visualKind(diagramRow("d", { status: "running", output: undefined }))).toBeNull();
    expect(visualKind(imageRow("i", { status: "error" }))).toBeNull();
  });

  test("diagrams and images are blocks (never folded into «Ran N tools»)", () => {
    expect(isWebBlockRow(diagramRow())).toBe(true);
    expect(isWebBlockRow(imageRow())).toBe(true);
    expect(isWebBlockRow(chartRow())).toBe(true);
    expect(isWebBlockRow(bashRow())).toBe(false);
  });
});

describe("image rows", () => {
  test("svg / html / pdf / other kinds and oversize are not inline; the cap is exact", () => {
    expect(
      imageMetaOf(imageRow("i", { artifact: meta({ kind: "svg", mimeType: "image/svg+xml" }) })),
    ).toBeNull();
    expect(
      imageMetaOf(imageRow("i", { artifact: meta({ kind: "html", mimeType: "text/html" }) })),
    ).toBeNull();
    expect(
      imageMetaOf(imageRow("i", { artifact: meta({ kind: "future", mimeType: "image/png" }) })),
    ).toBeNull();
    expect(
      imageMetaOf(imageRow("i", { artifact: meta({ size: IMAGE_MAX_BYTES }) })),
    ).not.toBeNull();
    expect(
      imageMetaOf(imageRow("i", { artifact: meta({ size: IMAGE_MAX_BYTES + 1 }) })),
    ).toBeNull();
  });

  test("the SNIFFED bytes decide: a PNG is a data URI; SVG bytes claimed as PNG are not", () => {
    expect(imageDataUri(PNG)?.startsWith("data:image/png;base64,")).toBe(true);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    expect(imageDataUri(svg)).toBeNull();
    expect(imageDataUri(new Uint8Array(0))).toBeNull();
    expect(imageDataUri(new Uint8Array(IMAGE_MAX_BYTES + 1).fill(0x89))).toBeNull();
  });
});

describe("column width and lanes", () => {
  test("the quantiser floors to 8 px steps; unmeasured is 0", () => {
    expect(quantizeWidth(720)).toBe(720);
    expect(quantizeWidth(723.9)).toBe(720);
    expect(quantizeWidth(359)).toBe(352);
    expect(quantizeWidth(0)).toBe(0);
    expect(quantizeWidth(Number.NaN)).toBe(0);
    expect(quantizeWidth(-5)).toBe(0);
  });

  test("a visual tool row sits in the prose lane (same left edge as prose); other tools stay wide", () => {
    expect(VISUAL_LANE).toBe("prose");
    expect(rowLane({ kind: "tool", visual: true })).toEqual({ lane: "prose", align: "start" });
    expect(rowLane({ kind: "tool" })).toEqual({ lane: "wide", align: "start" });
  });
});

describe("the renderer request", () => {
  test("the service's inject script is turned back into the frame's JSON request", () => {
    const req = { id: "r1", source: "flowchart TD\nA-->B", variables: { fontFamily: "Menlo" } };
    const sent = requestOfScript(renderRequestScript(req));
    expect(JSON.parse(sent ?? "null")).toEqual(req);
  });

  test("any other script is never posted", () => {
    expect(requestOfScript("alert(1);true;")).toBeNull();
    expect(requestOfScript('window["__tentacleDiagram"](nope);true;')).toBeNull();
    expect(requestOfScript('window["__tentacleDiagram"]({"a":1});true;')).toBeNull();
  });
});

describe("webDiagramVariables", () => {
  // Live Chrome check (10/12): the phone's `ui-monospace` is a Safari-only family,
  // so Chrome drew every diagram label in Times. The web passes its own mono stack.
  test("the phone's theme with the page's mono stack, every other variable unchanged", () => {
    const phone = diagramThemeVariables(darkPalette, "filled");
    const web = webDiagramVariables(darkPalette, "filled");
    expect(web.fontFamily).toBe(WEB_MONO);
    const css = readFileSync(join(import.meta.dir, "../src/styles.css"), "utf8");
    expect(css).toContain(`--mono: ${WEB_MONO};`);
    expect(phone.fontFamily).not.toBe(WEB_MONO);
    const rest: Record<string, string> = { ...web, fontFamily: phone.fontFamily ?? "" };
    expect(rest).toEqual({ ...phone });
  });
});
