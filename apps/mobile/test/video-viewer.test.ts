/**
 * SV2 of docs/feat/session-video.md: a presented video is a still POSTER in the
 * transcript and plays in the isolated file viewer the user tapped open
 * (decision 2 as amended, option A: the tap is the gesture; nothing plays in the
 * transcript). Audio rides the same viewer and keeps its symbol in the row.
 */
import { describe, expect, test } from "bun:test";
import { artifactCard } from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import { openTarget, viewerBody, viewerText } from "../src/artifact-open.ts";
import {
  IMAGE_BAND_MAX,
  IMAGE_BAND_MIN,
  bandHeight,
  mediaA11yLabel,
  previewCardView,
  previewSource,
  wantsPreview,
} from "../src/artifact-preview.ts";
import { fileViewerProps, navigationPredicate, viewerFor } from "../src/artifact-viewer.ts";

const W = 358;

function meta(over: Partial<ArtifactMeta>): ArtifactMeta {
  return {
    artifactId: "v8",
    version: 1,
    sha256: "d".repeat(64),
    size: 72_283,
    mimeType: "video/mp4",
    kind: "video",
    title: "V8 animation",
    callId: "call-1",
    createdAt: 0,
    width: 800,
    height: 600,
    durationMs: 2000,
    ...over,
  };
}

const VIDEO = meta({});
const AUDIO = meta({
  kind: "audio",
  mimeType: "audio/mp4",
  title: "Engine sound",
  durationMs: 190_000,
  width: undefined,
  height: undefined,
});

describe("the viewer: a video or audio opens the isolated FILE viewer", () => {
  test("video and audio → `media`, scripts off, no Run-scripts tap", () => {
    expect(viewerFor(VIDEO)).toEqual({ kind: "media", scripts: false, canRunScripts: false });
    expect(viewerFor(AUDIO)).toEqual({ kind: "media", scripts: false, canRunScripts: false });
  });

  test("the card's tap opens the viewer (not Share-only)", () => {
    expect(openTarget(artifactCard(VIDEO))).toEqual({ kind: "viewer", viewer: "media" });
    expect(openTarget(artifactCard(AUDIO))).toEqual({ kind: "viewer", viewer: "media" });
  });

  test("the viewer wants the FILE (never decoded as text)", () => {
    expect(viewerText("media", new Uint8Array([0, 0, 0, 0x20]))).toBeNull();
  });

  test("a kept copy renders the media body; no kept copy is too big", () => {
    const target = { kind: "viewer", viewer: "media" } as const;
    expect(
      viewerBody({ kind: "ready", fileUri: "file:///c/x.mp4", text: null }, "media", target),
    ).toBe("media");
    expect(viewerBody({ kind: "ready", fileUri: "", text: null }, "media", target)).toBe("too-big");
  });

  test("the props are the PDF's isolation verbatim: one file, scripts off, no bridge", () => {
    const uri = "file:///cache/artifacts/mbp/abc.mp4";
    const props = fileViewerProps(uri);
    expect(props).toEqual({
      uri,
      baseUrl: "about:blank",
      javaScriptEnabled: false,
      incognito: true,
      sharedCookiesEnabled: false,
      allowFileAccess: false,
      allowsLinkPreview: false,
      mediaPlaybackRequiresUserAction: true,
      javaScriptCanOpenWindowsAutomatically: false,
      dataDetectorTypes: "none",
      originWhitelist: ["*"],
    });
    // No read grant wider than the file itself.
    expect(Object.keys(props)).not.toContain("allowingReadAccessToURL");
    const allow = navigationPredicate(props);
    expect(allow(uri)).toBe(true);
    for (const other of [
      "about:blank",
      "file:///cache/artifacts/mbp/",
      "file:///cache/artifacts/mbp/other.mp4",
      "https://evil.example/x.mp4",
      "blob:x",
      undefined,
    ]) {
      expect(allow(other)).toBe(false);
    }
  });
});

describe("the transcript row: a still poster, never a player", () => {
  test("a video's preview is a QuickLook frame; audio has none (its symbol)", () => {
    expect(previewSource(VIDEO)).toBe("page");
    expect(previewSource(AUDIO)).toBe("none");
    expect(wantsPreview(VIDEO)).toBe(true);
    expect(wantsPreview(AUDIO)).toBe(false);
  });

  test("the band is shaped by the meta's aspect before any byte (clamped like an image)", () => {
    expect(bandHeight(VIDEO, 200)).toBe(150);
    expect(bandHeight(VIDEO, W)).toBe(Math.min(IMAGE_BAND_MAX, Math.round((W * 600) / 800)));
    expect(bandHeight(meta({ width: 1080, height: 1920 }), W)).toBe(IMAGE_BAND_MAX);
    expect(bandHeight(meta({ width: 1920, height: 200 }), W)).toBe(IMAGE_BAND_MIN);
  });

  test("ready: the frame covers the band, with the play badge; nothing else", () => {
    const view = previewCardView(
      VIDEO,
      {
        kind: "ready",
        preview: { kind: "picture", uri: "file:///p/v8.png", width: 358, height: 268 },
      },
      W,
    );
    expect(view.band?.fill).toEqual({ kind: "picture", uri: "file:///p/v8.png", align: "cover" });
    expect(view.playBadge).toBe(true);
    expect(view.trailing).toBe("chevron");
    expect(view.disabled).toBe(false);
  });

  test("no badge while loading/failed, and none on a non-media card", () => {
    expect(previewCardView(VIDEO, { kind: "loading" }, W).playBadge).toBe(false);
    expect(previewCardView(VIDEO, { kind: "failed" }, W).playBadge).toBe(false);
    const pdf = meta({ kind: "pdf", mimeType: "application/pdf", title: "r" });
    const ready = {
      kind: "ready",
      preview: { kind: "picture", uri: "file:///p/r.png", width: 358, height: 500 },
    } as const;
    expect(previewCardView(pdf, ready, W).playBadge).toBe(false);
  });
});

describe("VoiceOver", () => {
  test("a video says what it is, how long, and that a double-tap opens it", () => {
    expect(mediaA11yLabel(VIDEO)).toBe("Video, 2 seconds, V8 animation. Double-tap to open.");
    expect(previewCardView(VIDEO, { kind: "loading" }, W).a11yLabel).toBe(
      "Video, 2 seconds, V8 animation. Double-tap to open.",
    );
    expect(mediaA11yLabel(AUDIO)).toBe(
      "Audio, 3 minutes 10 seconds, Engine sound. Double-tap to open.",
    );
    expect(mediaA11yLabel(meta({ durationMs: 1000 }))).toBe(
      "Video, 1 second, V8 animation. Double-tap to open.",
    );
    expect(mediaA11yLabel(meta({ durationMs: 60_000 }))).toBe(
      "Video, 1 minute, V8 animation. Double-tap to open.",
    );
    expect(mediaA11yLabel(meta({ durationMs: undefined }))).toBe(
      "Video, V8 animation. Double-tap to open.",
    );
    // Not a media kind: no media label (the card keeps its own).
    expect(mediaA11yLabel(meta({ kind: "pdf", mimeType: "application/pdf" }))).toBeNull();
  });
});
