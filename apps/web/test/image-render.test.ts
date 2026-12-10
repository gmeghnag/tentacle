/**
 * docs/feat/web-inline-visuals.md OD4 — a presented image: read once per call id
 * through the session, drawn as `<img data:image/png…>` with its title as alt; a
 * refused read, SVG bytes or an SVG artifact → the generic tool row.
 * Mutation: sniff the claimed MIME instead of the bytes → the SVG-bytes test is red.
 */
import { describe, expect, test } from "bun:test";
import type { ArtifactMeta } from "@tentacle/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import { TranscriptTool } from "../src/transcript/Scene3dRow.tsx";
import { type ImageReader, createImageReader } from "../src/visual-web.ts";
import { PNG, imageRow, meta } from "./support/visual-fixtures.ts";

const html = (row: ToolRow, images: ImageReader | null) =>
  renderToStaticMarkup(
    createElement(TranscriptTool, {
      row,
      live: null,
      onLive: () => {},
      dark: false,
      locale: "it-IT",
      images,
    }),
  );
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the image reader", () => {
  test("one read per call id across repeated requests; done → a data URI", async () => {
    let reads = 0;
    const reader = createImageReader(async () => {
      reads += 1;
      return PNG;
    });
    reader.request("i1", meta());
    reader.request("i1", meta());
    await tick();
    reader.request("i1", meta());
    expect(reads).toBe(1);
    const state = reader.state("i1");
    expect(state?.status).toBe("done");
    if (state?.status === "done") expect(state.uri.startsWith("data:image/png;base64,")).toBe(true);
  });

  test("a refused read, a throw, SVG bytes and a non-image are remembered failures (no retry storm)", async () => {
    let reads = 0;
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const bodies: (() => Promise<Uint8Array>)[] = [
      () => Promise.reject(new Error("MethodNotFound")),
      () => {
        throw new Error("sync");
      },
      async () => svg,
      async () => new Uint8Array([1, 2, 3]),
    ];
    const reader = createImageReader(async (m: ArtifactMeta) => {
      reads += 1;
      return (bodies[Number(m.callId)] ?? bodies[0] ?? (async () => PNG))();
    });
    for (let i = 0; i < bodies.length; i += 1) reader.request(`k${i}`, meta({ callId: String(i) }));
    await tick();
    for (let i = 0; i < bodies.length; i += 1) {
      expect(reader.state(`k${i}`)?.status).toBe("failed");
      reader.request(`k${i}`, meta({ callId: String(i) }));
    }
    expect(reads).toBe(bodies.length);
  });
});

describe("the image row (server markup)", () => {
  test("a read image is an <img data:…> with the title as alt, in the prose lane, no <details>", async () => {
    const reader = createImageReader(async () => PNG);
    reader.request("i1", meta());
    await tick();
    const out = html(imageRow(), reader);
    expect(out).toMatch(/<img[^>]*class="vis-image"[^>]*src="data:image\/png;base64,/);
    expect(out).toContain('alt="Foto del balcone"');
    expect(out).toContain("lane-prose");
    expect(out).not.toContain("<details");
  });

  test("before the read lands: a quiet note; a failed read: the generic row", async () => {
    const pending = createImageReader(() => new Promise<Uint8Array>(() => {}));
    pending.request("i1", meta());
    expect(html(imageRow(), pending)).toContain("vis-note");
    const refused = createImageReader(async () => {
      throw new Error("denied");
    });
    refused.request("i1", meta());
    await tick();
    const out = html(imageRow(), refused);
    expect(out).toContain("<details");
    expect(out).not.toContain("<img");
  });

  test("an SVG artifact, or no reader at all, is the generic row (nothing is read)", () => {
    const never = createImageReader(() => {
      throw new Error("must not be called");
    });
    const svgRow = imageRow("i", { artifact: meta({ kind: "svg", mimeType: "image/svg+xml" }) });
    expect(html(svgRow, never)).toContain("<details");
    expect(never.state("i")).toBeUndefined();
    expect(html(imageRow(), null)).toContain("<details");
  });
});
