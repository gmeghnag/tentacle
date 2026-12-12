/**
 * docs/feat/visual-api.md V3: an MCP `image` block reaches the user as an
 * artifact through `present`'s sink, its type SNIFFED (never the server's
 * claim); the model is told what was shown. RED on the old `flattenMcpResult`
 * (which dropped every image as `[non-text MCP content: image]`).
 */
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import {
  type ArtifactPresentInput,
  CHART_MIME_TYPE,
  type ToolContext,
  VISUAL_META_KEY,
  canonicalChartJson,
  encodePng,
  validateChartSpec,
} from "@tentacle/core";
import type { McpClient } from "../src/client.ts";
import { mcpToolToTool } from "../src/tool-adapter.ts";
import type { McpCallResult } from "../src/types.ts";
import { MCP_IMAGES_PER_CALL } from "../src/visual-result.ts";

const PNG = encodePng(2, 1, new Uint8Array(6), "rgb", (b) => new Uint8Array(deflateSync(b)));
const b64 = (bytes: Uint8Array | string): string => Buffer.from(bytes).toString("base64");

function spySink(fail = false): {
  presented: ArtifactPresentInput[];
  artifacts: NonNullable<ToolContext["artifacts"]>;
} {
  const presented: ArtifactPresentInput[] = [];
  return {
    presented,
    artifacts: {
      present: async (input) => {
        if (fail) throw new Error("store full");
        presented.push(input);
        return { artifactId: `a${presented.length}` } as unknown as Awaited<
          ReturnType<NonNullable<ToolContext["artifacts"]>["present"]>
        >;
      },
    },
  };
}

async function run(result: McpCallResult, ctx: Partial<ToolContext>) {
  const client = { callTool: async () => result } as unknown as McpClient;
  const tool = mcpToolToTool("srv", client, { name: "snap" });
  return tool.execute({}, { toolCallId: "c1", ...ctx } as ToolContext);
}

describe("MCP image content → artifacts (V3)", () => {
  test("a PNG is presented with its SNIFFED type; the text stays the model's result", async () => {
    const sink = spySink();
    const out = await run(
      {
        content: [
          { type: "text", text: "here it is" },
          { type: "image", data: b64(PNG), mimeType: "image/jpeg" },
        ],
      },
      { artifacts: sink.artifacts },
    );
    expect(sink.presented).toHaveLength(1);
    const p = sink.presented[0];
    expect(p?.kind).toBe("image");
    expect(p?.mimeType).toBe("image/png"); // the claim said jpeg: the sniff decides
    expect(p?.callId).toBe("c1");
    expect(p?.title).toBe("mcp__srv__snap image");
    expect([p?.width, p?.height]).toEqual([2, 1]);
    expect(out.content).toBe("here it is\n[image shown to the user: mcp__srv__snap image]");
    expect(out.content).not.toContain("non-text");
  });

  test("HTML claimed as PNG is never presented (never rendered as markup)", async () => {
    const sink = spySink();
    const html = "<!doctype html><html><script>alert(1)</script></html>";
    const out = await run(
      { content: [{ type: "image", data: b64(html), mimeType: "image/png" }] },
      { artifacts: sink.artifacts },
    );
    expect(sink.presented).toHaveLength(0);
    expect(out.content).toContain("is not an image (text/html");
  });

  test("an SVG is presented as `svg`, never as an inline image", async () => {
    const sink = spySink();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
    await run({ content: [{ type: "image", data: b64(svg) }] }, { artifacts: sink.artifacts });
    expect(sink.presented[0]?.kind).toBe("svg");
  });

  test("over the byte cap: not decoded, not presented, a note", async () => {
    const sink = spySink();
    const huge = "A".repeat(28 * 1024 * 1024);
    const out = await run(
      { content: [{ type: "image", data: huge }] },
      { artifacts: sink.artifacts },
    );
    expect(sink.presented).toHaveLength(0);
    expect(out.content).toContain("byte cap");
  });

  test("many images: at most the cap, the rest counted in one note", async () => {
    const sink = spySink();
    const content = Array.from({ length: MCP_IMAGES_PER_CALL + 3 }, () => ({
      type: "image",
      data: b64(PNG),
    }));
    const out = await run({ content }, { artifacts: sink.artifacts });
    expect(sink.presented).toHaveLength(MCP_IMAGES_PER_CALL);
    expect(out.content).toContain("[3 more image(s) not shown");
  });

  test("no artifact store (a sub-agent): a note, nothing presented", async () => {
    const out = await run({ content: [{ type: "image", data: b64(PNG) }] }, {});
    expect(out.content).toBe("[1 image(s) not shown: no artifact store here]");
  });

  test("a store failure is a note, never an error", async () => {
    const sink = spySink(true);
    const out = await run(
      {
        content: [
          { type: "text", text: "t" },
          { type: "image", data: b64(PNG) },
        ],
      },
      { artifacts: sink.artifacts },
    );
    expect(out.isError).toBe(false);
    expect(out.content).toContain("(store full)");
  });

  test("a result without images is unchanged", async () => {
    const out = await run({ content: [{ type: "audio", data: "x" }] }, {});
    expect(out.content).toBe("[non-text MCP content: audio]");
    expect(out.details).toBeUndefined();
  });
});

/**
 * Review round 1 finding 1: the ROW's card comes only from
 * `result.details.kind === "artifact"` (`daemon/src/mapping.ts`), so an MCP
 * result that presented something must carry it there, exactly as `present`
 * does. One card per row: the LAST presented (a resumed transcript's join keeps
 * one meta per call id too); every presented artifact is in the gallery.
 */
describe("the presented artifact reaches the ROW (details)", () => {
  test("one image ⇒ `details` = its meta", async () => {
    const sink = spySink();
    const out = await run(
      { content: [{ type: "image", data: b64(PNG) }] },
      { artifacts: sink.artifacts },
    );
    expect(out.details).toEqual({ kind: "artifact", artifact: { artifactId: "a1" } } as never);
  });

  test("several images ⇒ the row's card is the last presented; all are presented", async () => {
    const sink = spySink();
    const html = b64("<!doctype html><html></html>");
    const out = await run(
      {
        content: [
          { type: "image", data: b64(PNG) },
          { type: "image", data: b64(PNG) },
          { type: "image", data: html },
        ],
      },
      { artifacts: sink.artifacts },
    );
    expect(sink.presented).toHaveLength(2);
    expect(out.details).toEqual({ kind: "artifact", artifact: { artifactId: "a2" } } as never);
  });

  test("an image AND a `_meta` chart ⇒ the chart (presented last) is the row's card", async () => {
    const sink = spySink();
    const out = await run(
      {
        content: [{ type: "image", data: b64(PNG) }],
        _meta: { [VISUAL_META_KEY]: { kind: "chart", v: 1, spec: CHART } },
      },
      { artifacts: sink.artifacts },
    );
    expect(sink.presented.map((p) => p.kind)).toEqual(["image", "chart"]);
    expect(out.details).toEqual({ kind: "artifact", artifact: { artifactId: "a2" } } as never);
  });

  test("nothing presented (store failure / no store / not an image) ⇒ no `details`", async () => {
    const failed = await run(
      { content: [{ type: "image", data: b64(PNG) }] },
      { artifacts: spySink(true).artifacts },
    );
    expect(failed.details).toBeUndefined();
    const none = await run({ content: [{ type: "image", data: b64(PNG) }] }, {});
    expect(none.details).toBeUndefined();
    const html = await run(
      { content: [{ type: "image", data: b64("<html></html>") }] },
      { artifacts: spySink().artifacts },
    );
    expect(html.details).toBeUndefined();
  });
});

const CHART = {
  type: "line",
  title: "Revenue",
  labels: ["jan", "feb"],
  datasets: [{ label: "R", data: [1, 2] }],
};

const withMeta = (envelope: unknown): McpCallResult => ({
  content: [{ type: "text", text: "t" }],
  _meta: { [VISUAL_META_KEY]: envelope },
});

describe("MCP `_meta` visual spec → our validator → artifact (V4)", () => {
  test("a valid chart spec is presented as the CANONICAL chart artifact", async () => {
    const sink = spySink();
    const out = await run(withMeta({ kind: "chart", v: 1, spec: CHART }), {
      artifacts: sink.artifacts,
    });
    const checked = validateChartSpec(CHART);
    expect(checked.ok).toBe(true);
    const p = sink.presented[0];
    expect(p?.kind).toBe("chart");
    expect(p?.mimeType).toBe(CHART_MIME_TYPE);
    if (checked.ok && p !== undefined) {
      expect(new TextDecoder().decode(p.bytes)).toBe(canonicalChartJson(checked.spec));
    }
    expect(out.content).toBe("t\n[chart shown to the user: Revenue]");
  });

  test("an invalid spec, an unknown kind or a wrong v: nothing presented, one note", async () => {
    const bad: unknown[] = [
      { kind: "chart", v: 1, spec: { type: "line" } },
      { kind: "html", v: 1, spec: "<script>" },
      { kind: "chart", v: 2, spec: CHART },
      "not an object",
    ];
    for (const envelope of bad) {
      const sink = spySink();
      const out = await run(withMeta(envelope), { artifacts: sink.artifacts });
      expect(sink.presented).toHaveLength(0);
      expect(out.content.startsWith("t\n[visual not shown: ")).toBe(true);
    }
  });

  test("no tentacle `_meta` key ⇒ unchanged", async () => {
    const out = await run({ content: [{ type: "text", text: "t" }], _meta: { other: 1 } }, {});
    expect(out.content).toBe("t");
  });
});
