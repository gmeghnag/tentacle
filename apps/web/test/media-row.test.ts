/**
 * docs/feat/session-video.md SV3 — a presented video/audio's ROW on the web
 * (the pure half is `media-web.test.ts`): a prose-lane block, never autoplay,
 * a large file behind a click, an unplayable type the generic row.
 * The journey (AGENTS §8): the real daemon presents an MP4 → the page's own
 * `startWebSession` → the row is a `media` block in the prose lane and its
 * reader holds exactly the presented bytes.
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
import type { ArtifactMeta } from "@tentacle/protocol";
import { ToolRegistry, presentTool } from "@tentacle/tools";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { until } from "../../../packages/client/test/support/fakes.ts";
import { MP4 } from "../../../packages/core/test/support/mp4-fixture.ts";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import { isWebBlockRow, visualKind } from "../src/scene3d-web.ts";
import { TranscriptTool } from "../src/transcript/Scene3dRow.tsx";
import { type MediaReader, createMediaReader, mediaMetaOf } from "../src/visual-web.ts";
import { startWebSession } from "../src/web-session.ts";
import { done, newSpy, phoneOn, text, webDialer } from "./support/daemon.ts";
import { imageRow, meta } from "./support/visual-fixtures.ts";

const video = (over: Partial<ArtifactMeta> = {}): ArtifactMeta =>
  meta({
    artifactId: "v8",
    kind: "video",
    mimeType: "video/mp4",
    size: MP4.length,
    title: "V8 animation",
    width: 800,
    height: 600,
    durationMs: 2000,
    ...over,
  });
const videoRow = (over: Partial<ArtifactMeta> = {}, row: Partial<ToolRow> = {}): ToolRow =>
  imageRow("v1", { artifact: video(over), ...row });

const html = (row: ToolRow, media: MediaReader | null) =>
  renderToStaticMarkup(
    createElement(TranscriptTool, {
      row,
      live: null,
      onLive: () => {},
      dark: false,
      locale: "it-IT",
      media,
    }),
  );

describe("the media row's markup", () => {
  test("a playable media row is its own block (never folded into «Ran N tools»)", () => {
    expect(visualKind(videoRow())).toBe("media");
    expect(isWebBlockRow(videoRow())).toBe(true);
    expect(visualKind(videoRow({ mimeType: "video/x-matroska" }))).toBeNull();
  });

  test("a small video: a prose-lane block with its title, reading (never a <details> card)", () => {
    const out = html(
      videoRow(),
      createMediaReader(async () => MP4),
    );
    expect(out).toContain("vis-media-row");
    expect(out).toContain("lane-prose");
    expect(out).toContain("V8 animation");
    expect(out).toContain("Disegno…");
    expect(out).not.toContain("<details");
    expect(out).not.toContain("autoplay");
  });

  test("a large video waits for the click: «Carica video · N MB»", () => {
    const out = html(
      videoRow({ size: 6_300_000 }),
      createMediaReader(async () => MP4),
    );
    expect(out).toContain("Carica video · 6.3 MB");
  });

  test("no reader, or a type the page cannot play → the generic tool row", () => {
    expect(html(videoRow(), null)).not.toContain("vis-media-row");
    expect(
      html(
        videoRow({ mimeType: "video/x-matroska" }),
        createMediaReader(async () => MP4),
      ),
    ).not.toContain("vis-media-row");
  });
});

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    const script: StreamEvent[][] = [
      [
        text("Ecco il render."),
        {
          type: "tool_call",
          toolCall: {
            id: "p1",
            name: "present",
            arguments: JSON.stringify({ title: "V8 animation", path: "render/v8.mp4", id: "v8" }),
          },
        },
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
  readConfinedBytes: async () => ({ bytes: MP4, realPath: "/ws/render/v8.mp4" }),
} as unknown as ExecutionEnvironment;

function host(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/web-session-video",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model: new Scripted(),
        tools: new ToolRegistry().register(presentTool),
        env,
        ...(ctx.artifacts ? { artifacts: ctx.artifacts } : {}),
      }),
      permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
      ...(ctx.reuse?.grants ? { grants: ctx.reuse.grants } : {}),
      settingsReport: { carried: {}, overridden: {} },
    }),
  });
}

describe("journey: a presented MP4 plays in the web conversation", () => {
  test("the real daemon's video row is a media block; its reader holds exactly the bytes", async () => {
    const daemon = host();
    phoneOn(daemon); // session "S" exists before the page opens it (as web-inline-visuals-journey)
    const web = await startWebSession({
      channelFactory: webDialer(() => daemon, newSpy(), "chat"),
      sessionId: "S",
      version: "0",
      onEnded: () => {},
    });
    if (web === null) throw new Error("the web session did not start");
    try {
      web.send("fammi vedere il render");
      await until(() => {
        const t = web.view().transcript;
        return t.turn === null && t.rows.some((r) => r.kind === "assistant" && r.text === "Fatto.");
      });
      const row = web.view().transcript.rows.find((r) => r.kind === "tool" && r.name === "present");
      if (row?.kind !== "tool") throw new Error("no present row");
      expect(row.artifact).toMatchObject({
        kind: "video",
        mimeType: "video/mp4",
        durationMs: 2000,
      });
      expect(visualKind(row)).toBe("media");
      const reader = createMediaReader((m) => web.readArtifact(m));
      const m = mediaMetaOf(row);
      if (m === null) throw new Error("not playable");
      reader.request(row.id, m);
      await until(() => reader.state(row.id)?.status !== "loading");
      const state = reader.state(row.id);
      expect(state?.status).toBe("done");
      if (state?.status === "done") {
        expect(state.src).toBe(`data:video/mp4;base64,${Buffer.from(MP4).toString("base64")}`);
      }
      expect(html(row, reader)).toContain("lane-prose");
    } finally {
      web.close();
    }
  });
});
