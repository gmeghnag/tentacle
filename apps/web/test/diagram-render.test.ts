/**
 * docs/feat/web-inline-visuals.md OD3 — a `diagram` row: caption + placeholder
 * until the (here, faked) renderer answers, then an inert `<img data:image/svg+xml>`;
 * never `innerHTML`, no frame inside the row; a refused render shows the source;
 * a running call stays the generic row. The renderer's slot is the real phone
 * service driven through its port, exactly as `DiagramRenderHost` does.
 */
import { describe, expect, test } from "bun:test";
import { diagramModel, lintDiagram, summarizeDiagram } from "@tentacle/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDiagramCache } from "../../mobile/src/diagram-cache.ts";
import { createDiagramRenderService } from "../../mobile/src/diagram-render-service.ts";
import { diagramRowView } from "../../mobile/src/diagram-row.ts";
import { lightPalette } from "../../mobile/src/theme.ts";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import { diagramRenderService } from "../src/transcript/DiagramRow.tsx";
import { TranscriptTool } from "../src/transcript/Scene3dRow.tsx";
import { requestOfScript, svgDataUri } from "../src/visual-web.ts";
import { DIAGRAM_SOURCE, diagramRow } from "./support/visual-fixtures.ts";

const html = (row: ToolRow) =>
  renderToStaticMarkup(
    createElement(TranscriptTool, {
      row,
      live: null,
      onLive: () => {},
      dark: false,
      locale: "it-IT",
      columnWidth: 600,
    }),
  );

describe("the diagram row (server markup)", () => {
  test("a settled call: caption + placeholder (no <details>, no <iframe>, no <img> yet), prose lane", () => {
    const out = html(diagramRow());
    expect(out).toContain("Flusso di login");
    expect(out).toContain("vis-placeholder");
    expect(out).not.toContain("<details");
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("<img");
    expect(out).toContain("lane-prose");
  });

  test("a running call, forged args and a failed call stay the generic tool row", () => {
    for (const r of [
      diagramRow("d", { status: "running", output: undefined }),
      diagramRow("d", { args: "{not json" }),
      diagramRow("d", { status: "error" }),
    ]) {
      const out = html(r);
      expect(out).toContain("<details");
      expect(out).not.toContain("vis-diagram");
    }
  });
});

describe("answered rows", () => {
  /** Ask the page's service for this row's render and answer it (ok SVG of w×h, or a refusal). */
  const answer = (row: ToolRow, reply: (id: string) => unknown) => {
    const view = diagramRowView(row, { palette: lightPalette, fontScale: 1 });
    if (view === null) throw new Error("fixture row must draw");
    const posted: string[] = [];
    const detach = diagramRenderService.attach({
      inject: (s) => {
        const r = requestOfScript(s);
        if (r !== null) posted.push(r);
      },
      reload: () => {},
    });
    diagramRenderService.request({
      key: view.renderKey,
      source: view.source.canonical,
      variables: {},
    });
    const id = (JSON.parse(posted[0] ?? "{}") as { id: string }).id;
    diagramRenderService.receive(JSON.stringify(reply(id)));
    detach();
  };

  test("an answered diagram is an inert <img data:image/svg+xml> at its size, never inline markup", () => {
    const row = diagramRow("d-ok", {
      args: JSON.stringify({ title: "Uno", mermaid: "flowchart TD\n  A --> B" }),
      output: undefined,
    });
    const lint = lintDiagram("flowchart TD\n  A --> B");
    if (!lint.ok) throw new Error("lint");
    const settled = {
      ...row,
      output: summarizeDiagram(diagramModel(lint.canonical, lint.type), lint.type, { title: "Uno" })
        .line,
    } as ToolRow;
    answer(settled, (id) => ({
      id,
      ok: true,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"><script>alert(1)</script></svg>',
      w: 300,
      h: 200,
    }));
    const out = html(settled);
    expect(out).toMatch(
      /<img[^>]*class="vis-diagram-img"[^>]*src="data:image\/svg\+xml;charset=utf-8,/,
    );
    expect(out).toContain('width="300"');
    expect(out).toContain('height="200"');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<svg");
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("vis-more");
  });

  test("a diagram taller than the cap is clipped with «Show all» (in place, no overlay)", () => {
    const src = "flowchart TD\n  A --> C";
    const lint = lintDiagram(src);
    if (!lint.ok) throw new Error("lint");
    const settled = {
      ...diagramRow("d-tall"),
      args: JSON.stringify({ title: "Alto", mermaid: src }),
      output: summarizeDiagram(diagramModel(lint.canonical, lint.type), lint.type, {
        title: "Alto",
      }).line,
    } as ToolRow;
    answer(settled, (id) => ({
      id,
      ok: true,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 1600"><g/></svg>',
      w: 400,
      h: 1600,
    }));
    const out = html(settled);
    expect(out).toContain("data-clipped");
    expect(out).toContain("vis-more");
    expect(out).toContain("Mostra tutto");
    expect(out).toContain('height="420"');
  });

  test("mermaid's refusal shows the source under the caption (never an error row)", () => {
    const src = "flowchart TD\n  A --> D";
    const lint = lintDiagram(src);
    if (!lint.ok) throw new Error("lint");
    const settled = {
      ...diagramRow("d-bad"),
      args: JSON.stringify({ title: "Rotto", mermaid: src }),
      output: summarizeDiagram(diagramModel(lint.canonical, lint.type), lint.type, {
        title: "Rotto",
      }).line,
    } as ToolRow;
    answer(settled, (id) => ({ id, ok: false, line: 2, message: "Parse error" }));
    const out = html(settled);
    expect(out).toContain('<pre class="vis-source">');
    expect(out).toContain("A --&gt; D");
    expect(out).not.toContain("<details");
    expect(out).not.toContain("<img");
  });
});

describe("the renderer protocol the host speaks", () => {
  const SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><script>alert(1)</script></svg>';

  test("a request goes out as JSON, the answer becomes a render; the SVG reaches the page only as an <img> data URI", () => {
    const posted: string[] = [];
    const service = createDiagramRenderService({ cache: createDiagramCache() });
    service.attach({
      inject: (script) => {
        const req = requestOfScript(script);
        if (req !== null) posted.push(req);
      },
      reload: () => {},
    });
    service.request({ key: "k", source: DIAGRAM_SOURCE, variables: {} });
    expect(posted.length).toBe(1);
    const id = (JSON.parse(posted[0] ?? "{}") as { id: string }).id;
    service.receive(JSON.stringify({ id, ok: true, svg: SVG, w: 200, h: 100 }));
    const state = service.state("k");
    expect(state?.status).toBe("done");
    if (state?.status === "done") {
      const uri = svgDataUri(state.render.svg);
      expect(uri.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
      // The markup is percent-encoded into an attribute value: nothing of it can become DOM.
      expect(uri).not.toContain("<");
    }
  });

  test("a refusal fails the key for good (the row then shows the source)", () => {
    const posted: string[] = [];
    const service = createDiagramRenderService({ cache: createDiagramCache() });
    service.attach({
      inject: (script) => {
        const req = requestOfScript(script);
        if (req !== null) posted.push(req);
      },
      reload: () => {},
    });
    service.request({ key: "k", source: DIAGRAM_SOURCE, variables: {} });
    const id = (JSON.parse(posted[0] ?? "{}") as { id: string }).id;
    service.receive(JSON.stringify({ id, ok: false, line: 2, message: "Parse error" }));
    expect(service.state("k")).toEqual({ status: "failed", retry: false });
  });

  test("an answer with another id is ignored", () => {
    const service = createDiagramRenderService({ cache: createDiagramCache() });
    service.attach({ inject: () => {}, reload: () => {} });
    service.request({ key: "k", source: DIAGRAM_SOURCE, variables: {} });
    service.receive(JSON.stringify({ id: "forged", ok: true, svg: SVG, w: 200, h: 100 }));
    expect(service.state("k")?.status).toBe("rendering");
  });
});
