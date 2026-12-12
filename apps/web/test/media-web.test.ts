/**
 * docs/eval/session-video.md SV3 — the pure half of a presented video/audio on
 * the web: which rows play inline, the 5 MiB read-with-the-row cap, the download
 * name, and the reader (one read per call id, the bytes re-sniffed against the
 * meta, a `Blob` typed by it). The markup and the real-daemon journey are
 * `media-row.test.ts`.
 * Mutation: drop the re-sniff → the «mislabelled bytes» test is red.
 */
import { describe, expect, test } from "bun:test";
import type { ArtifactMeta } from "@tentacle/protocol";
import { MP4 } from "../../../packages/core/test/support/mp4-fixture.ts";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import {
  MEDIA_AUTO_BYTES,
  createMediaReader,
  mediaAutoRead,
  mediaDownloadName,
  mediaMetaOf,
  mediaWords,
} from "../src/visual-web.ts";
import { PNG, imageRow, meta } from "./support/visual-fixtures.ts";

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
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("which rows play inline", () => {
  test("a finished video/audio artifact of a known type; never an image, an unknown type or an older kind", () => {
    expect(mediaMetaOf(videoRow())?.artifactId).toBe("v8");
    expect(mediaMetaOf(videoRow({ kind: "audio", mimeType: "audio/mpeg" }))?.kind).toBe("audio");
    expect(mediaMetaOf(imageRow())).toBeNull();
    expect(mediaMetaOf(videoRow({ mimeType: "video/x-matroska" }))).toBeNull();
    expect(mediaMetaOf(videoRow({ kind: "hologram" }))).toBeNull();
    expect(mediaMetaOf(videoRow({}, { status: "error" } as Partial<ToolRow>))).toBeNull();
  });

  test("≤ 5 MiB is read with the row, larger waits for a click; the download is slug + type ext", () => {
    expect(mediaAutoRead(video({ size: MEDIA_AUTO_BYTES }))).toBe(true);
    expect(mediaAutoRead(video({ size: MEDIA_AUTO_BYTES + 1 }))).toBe(false);
    expect(mediaDownloadName(video({ source: "../../x.command" } as Partial<ArtifactMeta>))).toBe(
      "v8.mp4",
    );
    expect(mediaDownloadName(video({ kind: "audio", mimeType: "audio/mp4" }))).toBe("v8.m4a");
    expect(mediaWords("it-IT", video({ size: 6_300_000 })).load).toBe("Carica video · 6.3 MB");
  });
});

describe("the media reader", () => {
  test("one read per call id; done → a Blob of exactly the bytes, typed by the meta", async () => {
    let reads = 0;
    const reader = createMediaReader(async () => {
      reads += 1;
      return MP4;
    });
    reader.request("v1", video());
    reader.request("v1", video());
    await tick();
    reader.request("v1", video());
    expect(reads).toBe(1);
    const state = reader.state("v1");
    expect(state?.status).toBe("done");
    if (state?.status === "done") {
      expect(state.blob.type).toBe("video/mp4");
      expect(new Uint8Array(await state.blob.arrayBuffer())).toEqual(MP4);
    }
  });

  test("a refused read, a throw, and mislabelled bytes are remembered failures (no retry storm)", async () => {
    let reads = 0;
    const bodies: (() => Promise<Uint8Array>)[] = [
      () => Promise.reject(new Error("ArtifactUnavailable")),
      () => {
        throw new Error("no session");
      },
      async () => PNG, // claimed video/mp4, but the bytes are a PNG
      async () => MP4, // claimed audio/mpeg, but the bytes are an MP4
    ];
    const metas = [video(), video(), video(), video({ kind: "audio", mimeType: "audio/mpeg" })];
    for (const [i, body] of bodies.entries()) {
      const reader = createMediaReader(() => {
        reads += 1;
        return body();
      });
      reader.request("k", metas[i] ?? video());
      await tick();
      expect(reader.state("k")?.status).toBe("failed");
      reader.request("k", metas[i] ?? video());
    }
    expect(reads).toBe(4);
  });

  test("an unknown media type is never read", () => {
    let reads = 0;
    const reader = createMediaReader(async () => {
      reads += 1;
      return MP4;
    });
    reader.request("k", video({ mimeType: "video/x-matroska" }));
    expect(reads).toBe(0);
    expect(reader.state("k")).toBeUndefined();
  });
});
