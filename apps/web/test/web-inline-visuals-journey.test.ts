/**
 * CORE USER JOURNEY (AGENTS §8) of docs/feat/web-inline-visuals.md: the model
 * calls `chart`, `diagram`, `scene3d` and presents an image in one turn on a real
 * daemon (`SessionHost` + `Connection`, the web principal); the web client (the
 * page's own `startWebSession`) receives the tool rows, and the page draws each
 * visual IN the conversation — between the prose, in the prose column, no card,
 * no side panel. Cross-cutting rules crossed: the web grant (the real daemon's
 * allowlist), forward-compat (a refused read → the generic row), no persistence.
 *
 * Honest limit, pinned here: today's web grants do NOT admit `artifact/read`
 * (`web-allowlist.ts`), so with the REAL daemon the image row is the generic tool
 * row on both grants; the picture itself is proven by `image-render.test.ts`
 * through the reader's seam. When a grant admits the read, the first test's image
 * assertion flips and this test says so.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { SessionHost } from "@tentacle/daemon";
import {
  ToolRegistry,
  chartTool,
  createDiagramTool,
  presentTool,
  scene3dTool,
} from "@tentacle/tools";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { until } from "../../../packages/client/test/support/fakes.ts";
import { createParseCache } from "../../mobile/src/markdown.ts";
import type { Row } from "../../mobile/src/transcript-rows.ts";
import { REVENUE } from "../../mobile/test/chart-fixtures.ts";
import { visualKind } from "../src/scene3d-web.ts";
import { Prose } from "../src/transcript/Prose.tsx";
import { TranscriptTool } from "../src/transcript/Scene3dRow.tsx";
import { createImageReader } from "../src/visual-web.ts";
import { startWebSession } from "../src/web-session.ts";
import { done, newSpy, phoneOn, text, webDialer } from "./support/daemon.ts";
import { PNG } from "./support/visual-fixtures.ts";

const SCENE = {
  v: 1,
  title: "Balcone",
  objects: [{ id: "slab", type: "box", size: [4.2, 0.2, 1.3], at: [0, 0.1, 0] }],
};

const call = (id: string, name: string, args: unknown): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    const script: StreamEvent[][] = [
      [
        text("Ecco il quadro."),
        call("c1", "chart", REVENUE),
        call("d1", "diagram", { title: "Flusso di login", mermaid: "flowchart TD\n  A --> B" }),
        call("s1", "scene3d", SCENE),
        call("i1", "present", { title: "Foto del balcone", path: "out/photo.png", id: "photo" }),
        done,
      ],
      [text("Fatto."), done],
    ];
    for (const event of script[this.turn++] ?? [text("ok"), done]) yield event;
  }
}

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
  readConfinedBytes: async () => ({ bytes: PNG, realPath: "/ws/out/photo.png" }),
} as unknown as ExecutionEnvironment;

function visualHost(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/web-inline-visuals",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model: new Scripted(),
        tools: new ToolRegistry()
          .register(chartTool)
          .register(createDiagramTool({ parse: async () => ({ ok: true }) }))
          .register(scene3dTool)
          .register(presentTool),
        env,
        ...(ctx.artifacts ? { artifacts: ctx.artifacts } : {}),
      }),
      permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
      ...(ctx.reuse?.grants ? { grants: ctx.reuse.grants } : {}),
      settingsReport: { carried: {}, overridden: {} },
    }),
  });
}

/** The page's rows as Session.tsx renders them: prose as prose, tools through `TranscriptTool`. */
async function pageRows(
  scope: "chat" | "read",
): Promise<{ rows: readonly Row[]; markup: string[] }> {
  const host = visualHost();
  const phone = phoneOn(host);
  const web = await startWebSession({
    channelFactory: webDialer(() => host, newSpy(), scope),
    sessionId: "S",
    version: "0",
    onEnded: () => {},
  });
  if (web === null) throw new Error("the web session did not start");
  try {
    // A read grant cannot send: the phone's side drives the turn then (the same daemon session).
    if (scope === "chat") web.send("mostrami tutto");
    else phone.hosted.prompt("t1", [{ type: "text", text: "mostrami tutto" }]);
    await until(() => {
      const t = web.view().transcript;
      return t.turn === null && t.rows.some((r) => r.kind === "assistant" && r.text === "Fatto.");
    });
    const reader = createImageReader((meta) => web.readArtifact(meta));
    const cache = createParseCache();
    const rows = web.view().transcript.rows;
    for (const r of rows)
      if (r.kind === "tool" && visualKind(r) === "image") reader.request(r.id, r.artifact as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const markup = rows.map((row) => {
      if (row.kind === "assistant") {
        return renderToStaticMarkup(
          createElement(Prose, { parsed: cache.get(row.key, row.version, () => row.text) }),
        );
      }
      if (row.kind === "tool") {
        return renderToStaticMarkup(
          createElement(TranscriptTool, {
            row,
            live: null,
            onLive: () => {},
            dark: false,
            locale: "it-IT",
            images: reader,
            columnWidth: 600,
          }),
        );
      }
      return "";
    });
    const imageRow = rows.find((r) => r.kind === "tool" && r.name === "present");
    // The refusal is the daemon's (`Unauthorized`), not a missing artifact: the row HAS its meta.
    expect(imageRow?.kind === "tool" ? imageRow.artifact?.kind : null).toBe("image");
    expect(reader.state(imageRow?.kind === "tool" ? imageRow.id : "")?.status).toBe("failed");
    return { rows, markup };
  } finally {
    web.close();
  }
}

describe("journey: prose → chart → diagram → scene → image, inside the conversation", () => {
  test("every visual is drawn inline, in order, in the prose lane, none in a card or panel", async () => {
    const { rows, markup } = await pageRows("chat");
    const named = rows.flatMap((r, i) =>
      r.kind === "tool" ? [{ name: r.name, html: markup[i] ?? "" }] : [],
    );
    expect(named.map((n) => n.name)).toEqual(["chart", "diagram", "scene3d", "present"]);
    const by = Object.fromEntries(named.map((n) => [n.name, n.html]));
    expect(by.chart).toContain("<svg");
    expect(by.diagram).toContain("vis-diagram");
    expect(by.scene3d).toContain("s3-row");
    // The prose comes first, then the visuals, in the order the model called them.
    const first = rows.findIndex((r) => r.kind === "assistant");
    const firstTool = rows.findIndex((r) => r.kind === "tool");
    expect(first).toBeLessThan(firstTool);
    for (const n of ["chart", "diagram", "scene3d"]) {
      expect(by[n]).toContain("lane-prose");
      expect(by[n]).not.toContain("<details");
      expect(by[n]).not.toContain("<aside");
      expect(by[n]).not.toContain("lane-wide");
    }
    // The real daemon's web grants do not admit `artifact/read` today: the image row is the
    // generic tool row (nothing dropped, nothing blank). Flip this when a grant admits it.
    expect(by.present).toContain("<details");
  });

  test("a read-only grant shows the same page: visuals inline, the image row generic", async () => {
    const { rows, markup } = await pageRows("read");
    const named = rows.flatMap((r, i) =>
      r.kind === "tool" ? [{ name: r.name, html: markup[i] ?? "" }] : [],
    );
    const by = Object.fromEntries(named.map((n) => [n.name, n.html]));
    expect(by.chart).toContain("<svg");
    expect(by.diagram).toContain("vis-diagram");
    expect(by.scene3d).toContain("s3-row");
    expect(by.present).toContain("<details");
  });
});
