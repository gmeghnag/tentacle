import { describe, expect, test } from "bun:test";
import { MAX_ARTIFACT_DURATION_MS as MAX_MEDIA_DURATION_MS } from "@tentacle/protocol";
import { classifyArtifact } from "../src/artifact-kind.ts";
import { sniffMedia } from "../src/media-sniff.ts";

import {
  MP4,
  ascii,
  be32,
  box,
  ftyp,
  mdat,
  mvhd,
  mvhd1,
  trak,
  zeros,
} from "./support/mp4-fixture.ts";

const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];

describe("sniffMedia — ISO-BMFF", () => {
  test("a faststart MP4 is video/mp4 with its size and duration (classifyArtifact)", () => {
    expect(classifyArtifact(MP4, { path: "render/v8.mp4" })).toEqual({
      kind: "video",
      mimeType: "video/mp4",
      width: 800,
      height: 600,
      durationMs: 2000,
    });
  });

  test("`moov` after `mdat` reads the same", () => {
    const bytes = new Uint8Array([
      ...ftyp("mp42", "isom"),
      ...mdat,
      ...box("moov", mvhd(600, 1800), trak("vide", 1920, 1080)),
    ]);
    expect(sniffMedia(bytes)).toEqual({
      kind: "video",
      mimeType: "video/mp4",
      width: 1920,
      height: 1080,
      durationMs: 3000,
    });
  });

  test("the dimensions come from the VIDEO track, not a sound track listed first", () => {
    const bytes = new Uint8Array([
      ...ftyp("isom"),
      ...box("moov", mvhd(1000, 500), trak("soun"), trak("vide", 640, 360)),
    ]);
    expect(sniffMedia(bytes)).toMatchObject({ kind: "video", width: 640, height: 360 });
  });

  test("an `M4A ` brand is audio/mp4, and so is a generic brand with only sound tracks", () => {
    const m4a = new Uint8Array([
      ...ftyp("M4A ", "M4A ", "mp42", "isom"),
      ...box("moov", mvhd(44100, 44100 * 190), trak("soun")),
    ]);
    expect(classifyArtifact(m4a, {})).toEqual({
      kind: "audio",
      mimeType: "audio/mp4",
      durationMs: 190_000,
    });
    const soundOnly = new Uint8Array([...ftyp("isom"), ...box("moov", trak("soun"))]);
    expect(sniffMedia(soundOnly)).toEqual({ kind: "audio", mimeType: "audio/mp4" });
  });

  test("a QuickTime brand is video/quicktime", () => {
    const mov = new Uint8Array([...ftyp("qt  ", "qt  "), ...box("moov", trak("vide", 4, 2))]);
    expect(sniffMedia(mov)).toEqual({
      kind: "video",
      mimeType: "video/quicktime",
      width: 4,
      height: 2,
    });
  });

  test("an ISO-BMFF brand that is not a known video/audio one stays `other`", () => {
    const raw = new Uint8Array([...ftyp("crx ", "crx "), ...box("moov", trak("vide", 8, 8))]);
    expect(sniffMedia(raw)).toBeUndefined();
    expect(classifyArtifact(raw, { path: "x.mp4" }).kind).toBe("other");
  });

  test("mvhd version 1 (64-bit duration); an over-24-h or unknown duration is omitted", () => {
    const v1 = new Uint8Array([...ftyp("isom"), ...box("moov", mvhd1(1000, 0, 2500))]);
    expect(sniffMedia(v1)?.durationMs).toBe(2500);
    const long = new Uint8Array([
      ...ftyp("isom"),
      ...box("moov", mvhd(1, MAX_MEDIA_DURATION_MS / 1000 + 1)),
    ]);
    expect(sniffMedia(long)?.durationMs).toBeUndefined();
    const unknown = new Uint8Array([...ftyp("isom"), ...box("moov", mvhd(1000, 0xffffffff))]);
    expect(sniffMedia(unknown)?.durationMs).toBeUndefined();
    const zeroScale = new Uint8Array([...ftyp("isom"), ...box("moov", mvhd(0, 2000))]);
    expect(sniffMedia(zeroScale)?.durationMs).toBeUndefined();
  });

  test("a 64-bit box size is followed; one past 4 GiB stops the walk", () => {
    const big = [...be32(1), ...ascii("mdat"), ...be32(0), ...be32(16 + 8), ...zeros(8)];
    const ok = new Uint8Array([
      ...ftyp("isom"),
      ...big,
      ...box("moov", mvhd(1000, 1000), trak("vide", 320, 240)),
    ]);
    expect(sniffMedia(ok)).toMatchObject({ width: 320, height: 240, durationMs: 1000 });
    const huge = [...be32(1), ...ascii("mdat"), ...be32(1), ...be32(0), ...zeros(8)];
    const stopped = new Uint8Array([
      ...ftyp("isom"),
      ...huge,
      ...box("moov", mvhd(1000, 1000), trak("vide", 320, 240)),
    ]);
    expect(sniffMedia(stopped)).toEqual({ kind: "video", mimeType: "video/mp4" });
  });

  test("a box whose size runs past the buffer stops the walk, keeping what was read", () => {
    const lying = [...be32(1_000_000), ...ascii("moov"), ...mvhd(1000, 2000)];
    expect(sniffMedia(new Uint8Array([...ftyp("isom"), ...lying]))).toEqual({
      kind: "video",
      mimeType: "video/mp4",
    });
    const tiny = [...be32(4), ...ascii("moov")];
    expect(sniffMedia(new Uint8Array([...ftyp("isom"), ...tiny]))).toEqual({
      kind: "video",
      mimeType: "video/mp4",
    });
  });

  test("truncated at EVERY offset: never throws; from a whole major brand on, still video", () => {
    for (let cut = 0; cut <= MP4.length; cut += 1) {
      const head = MP4.subarray(0, cut);
      const run = () => classifyArtifact(head, {});
      expect(run).not.toThrow();
      if (cut >= 16) {
        expect(run().kind).toBe("video");
      }
    }
  });

  test("a hostile nesting depth and box count are bounded (no stack overflow, no hang)", () => {
    let nested: number[] = trak("vide", 2, 2);
    for (let i = 0; i < 2000; i += 1) nested = box("moov", nested);
    expect(() => sniffMedia(new Uint8Array([...ftyp("isom"), ...nested]))).not.toThrow();
    const many = new Uint8Array([...ftyp("isom"), ...new Array(20_000).fill(box("free")).flat()]);
    expect(sniffMedia(many)).toEqual({ kind: "video", mimeType: "video/mp4" });
  });
});

describe("sniffMedia — MP3 and WAV", () => {
  test("ID3 and a bare MPEG audio frame are audio/mpeg", () => {
    const id3 = new Uint8Array([...ascii("ID3"), 4, 0, 0, 0, 0, 0, 0x21, ...zeros(64)]);
    expect(classifyArtifact(id3, { path: "a.mp3" })).toEqual({
      kind: "audio",
      mimeType: "audio/mpeg",
    });
    const frame = new Uint8Array([0xff, 0xfb, 0x90, 0x64, ...zeros(64)]);
    expect(sniffMedia(frame)).toEqual({ kind: "audio", mimeType: "audio/mpeg" });
  });

  test("AAC/ADTS and reserved MPEG headers are not mistaken for MP3", () => {
    expect(sniffMedia(new Uint8Array([0xff, 0xf1, 0x50, 0x80, ...zeros(8)]))).toBeUndefined();
    expect(sniffMedia(new Uint8Array([0xff, 0xfb, 0xf0, 0x64, ...zeros(8)]))).toBeUndefined();
  });

  test("UTF-16LE text with a BOM (FF FE) stays text, never audio/mpeg", () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from("hello world\r\n", "utf16le")]);
    expect(sniffMedia(utf16)).toBeUndefined();
    expect(classifyArtifact(utf16, { path: "notes.txt" }).kind).not.toBe("audio");
    const ffff = new Uint8Array([0xff, 0xff, 0x68, 0x00, ...zeros(8)]);
    expect(sniffMedia(ffff)).toBeUndefined();
  });

  test("RIFF/WAVE is audio/wav, its duration from the byte rate and the data size", () => {
    const fmt = [...ascii("fmt "), ...le32(16), 1, 0, 2, 0, ...le32(44100), ...le32(176400)];
    const wav = new Uint8Array([
      ...ascii("RIFF"),
      ...le32(0),
      ...ascii("WAVE"),
      ...fmt,
      4,
      0,
      16,
      0,
      ...ascii("data"),
      ...le32(352800),
      ...zeros(16),
    ]);
    expect(classifyArtifact(wav, {})).toEqual({
      kind: "audio",
      mimeType: "audio/wav",
      durationMs: 2000,
    });
  });

  test("the name never chooses the kind: text named .mp4 is text, a WebM stays other", () => {
    expect(classifyArtifact(new TextEncoder().encode("hello"), { path: "v.mp4" }).kind).toBe(
      "text",
    );
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, ...zeros(16)]);
    expect(classifyArtifact(webm, { path: "v.webm" }).kind).toBe("other");
  });
});
