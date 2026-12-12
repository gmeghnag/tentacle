/**
 * Charts, diagrams and images inline in the web conversation
 * (docs/feat/web-inline-visuals.md), pure and React-free (AGENTS §7): which tool
 * rows draw as a diagram or an image, the image's byte decision, the column
 * width quantiser, the words, and the diagram renderer's request. The phone's
 * pure modules (`chart-row.ts`, `diagram-row.ts`, `diagram-render-service.ts`,
 * `diagram-display.ts`) decide everything else, unchanged; the `.tsx` rows only
 * map these to elements.
 */
import { formatArtifactSize, sniffImageType, sniffMedia } from "@tentacle/core";
import { type ArtifactMeta, artifactKindOf } from "@tentacle/protocol";
import { chartLang } from "../../mobile/src/chart-hero.ts";
import {
  type DiagramRenderRequest,
  RENDERER_GLOBAL,
} from "../../mobile/src/diagram-renderer-page.ts";
import { diagramRowView } from "../../mobile/src/diagram-row.ts";
import type { DiagramStyle } from "../../mobile/src/diagram-settings-store.ts";
import {
  type DiagramThemeVariables,
  diagramThemeVariables,
} from "../../mobile/src/diagram-theme.ts";
import { type Palette, lightPalette } from "../../mobile/src/theme.ts";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";

/** A presented image above this many bytes stays the generic row (OD4). */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** The image types drawn inline: by the SNIFFED bytes, never the MIME the daemon says. */
const INLINE_IMAGE_MIMES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

/** The page's mono stack (`styles.css` `--mono`, pinned equal by a test). */
export const WEB_MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

/**
 * The phone's diagram theme with the page's mono stack: its `ui-monospace` is a
 * Safari-only family, so Chrome would draw every label in its default serif.
 */
export function webDiagramVariables(palette: Palette, style: DiagramStyle): DiagramThemeVariables {
  return { ...diagramThemeVariables(palette, style), fontFamily: WEB_MONO };
}

/** A diagram call that draws (valid, not failed or denied): a block of its own. */
export function isDiagramBlock(row: ToolRow): boolean {
  return diagramRowView(row, { palette: lightPalette, fontScale: 1 }) !== null;
}

/**
 * The presented image this row may draw: an `image` artifact of a finished call,
 * within the cap, whose CLAIMED type is not SVG/HTML (an untrusted-markup kind is
 * never read for inline use). `null` → the generic row, and nothing is read.
 */
export function imageMetaOf(row: ToolRow): ArtifactMeta | null {
  const meta = row.artifact;
  if (meta === undefined || row.status === "error" || row.status === "denied") return null;
  if (artifactKindOf(meta) !== "image") return null;
  if (meta.size > IMAGE_MAX_BYTES) return null;
  if (!INLINE_IMAGE_MIMES.includes(meta.mimeType)) return null;
  return meta;
}

/** An image row: a block of its own, never folded into «Ran N tools». */
export function isImageBlock(row: ToolRow): boolean {
  return imageMetaOf(row) !== null;
}

const CHUNK = 0x8000;

/** `data:` URI of the bytes, only when they SNIFF as png/jpeg/gif/webp and fit the cap; else `null`. */
export function imageDataUri(bytes: Uint8Array): string | null {
  if (bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) return null;
  const sniffed = sniffImageType(bytes);
  if (sniffed.kind !== "image" || !INLINE_IMAGE_MIMES.includes(sniffed.mimeType)) return null;
  return dataUri(sniffed.mimeType, bytes);
}

function dataUri(mimeType: string, bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

/**
 * A rendered diagram as an inert image source: scripts never run inside an
 * `<img>`, so even a hostile SVG from the renderer is drawn «scripts off»
 * (OD3) — and the markup is never put in the DOM (no `innerHTML`).
 */
export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** What an image row shows: nothing yet, the picture, or «could not» (the generic row). */
export type ImageState =
  | { readonly status: "loading" }
  | { readonly status: "done"; readonly uri: string }
  | { readonly status: "failed" };

export interface ImageReader {
  state(key: string): ImageState | undefined;
  /** One read per key for the reader's life: a repeat call, done or failed, does nothing (no retry storm). */
  request(key: string, meta: ArtifactMeta): void;
  subscribe(key: string, listener: () => void): () => void;
}

/**
 * Presented images, read once each (OD4): `read` is `RemoteSession.readArtifact`
 * (bytes verified against `meta`); the bytes are sniffed again here, and a refused
 * read, a throw, or bytes that are not png/jpeg/gif/webp within the cap is a
 * remembered failure.
 */
export function createImageReader(read: (meta: ArtifactMeta) => Promise<Uint8Array>): ImageReader {
  const states = new Map<string, ImageState>();
  const listeners = new Map<string, Set<() => void>>();
  const set = (key: string, state: ImageState) => {
    states.set(key, state);
    for (const l of listeners.get(key) ?? []) l();
  };
  return {
    state: (key) => states.get(key),
    request(key, meta) {
      if (states.has(key)) return;
      set(key, { status: "loading" });
      let pending: Promise<Uint8Array>;
      try {
        pending = read(meta);
      } catch {
        set(key, { status: "failed" });
        return;
      }
      pending.then(
        (bytes) => {
          const uri = imageDataUri(bytes);
          set(key, uri === null ? { status: "failed" } : { status: "done", uri });
        },
        () => set(key, { status: "failed" }),
      );
    },
    subscribe(key, listener) {
      const group = listeners.get(key) ?? new Set<() => void>();
      group.add(listener);
      listeners.set(key, group);
      return () => {
        group.delete(listener);
        if (group.size === 0) listeners.delete(key);
      };
    },
  };
}

/**
 * A presented video/audio up to this size is read WITH its row; a larger one
 * waits for a click (docs/eval/session-video.md SV3: the phone's poster cap).
 */
export const MEDIA_AUTO_BYTES = 5 * 1024 * 1024;

/** The media types played inline (`<video>`/`<audio>`), with the download's extension. */
const INLINE_MEDIA_EXT: Readonly<Record<string, string>> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

/**
 * The presented video/audio this row may play: a `video`/`audio` artifact of a
 * finished call whose sniffed type the page knows. `null` → the generic row.
 */
export function mediaMetaOf(row: ToolRow): ArtifactMeta | null {
  const meta = row.artifact;
  if (meta === undefined || row.status === "error" || row.status === "denied") return null;
  return playable(meta) ? meta : null;
}

function playable(meta: ArtifactMeta): boolean {
  const kind = artifactKindOf(meta);
  return (kind === "video" || kind === "audio") && INLINE_MEDIA_EXT[meta.mimeType] !== undefined;
}

/** A media row: a block of its own, never folded into «Ran N tools». */
export function isMediaBlock(row: ToolRow): boolean {
  return mediaMetaOf(row) !== null;
}

/** Which element plays it: a `<video>` or an `<audio>`. */
export function mediaElementOf(meta: ArtifactMeta): "video" | "audio" {
  return artifactKindOf(meta) === "video" ? "video" : "audio";
}

/** Read with the row (≤ `MEDIA_AUTO_BYTES`), or only on a click. */
export function mediaAutoRead(meta: ArtifactMeta): boolean {
  return meta.size <= MEDIA_AUTO_BYTES;
}

/** The download's name: the artifact's slug (never a model path) + the type's extension. */
export function mediaDownloadName(meta: ArtifactMeta): string {
  return `${meta.artifactId}.${INLINE_MEDIA_EXT[meta.mimeType] ?? "bin"}`;
}

/** What a media row shows once asked (absent = not read yet): reading, the bytes, or «could not». */
export type MediaState =
  | { readonly status: "loading" }
  | { readonly status: "done"; readonly src: string }
  | { readonly status: "failed" };

export interface MediaReader {
  state(key: string): MediaState | undefined;
  /** One read per key for the reader's life (no retry storm), like `ImageReader`. */
  request(key: string, meta: ArtifactMeta): void;
  subscribe(key: string, listener: () => void): () => void;
}

/**
 * Presented media, read once each: `read` is `RemoteSession.readArtifact` (bytes
 * verified against `meta`); the bytes are sniffed AGAIN here and must be the
 * type the meta claims, so the `<video>` only ever gets what the card says.
 * Held as a `data:` URI of the verified bytes, in this JS map only: no object
 * URL (web-attachments OD12, pinned by `no-persist.test.ts`; CSP `media-src data:`).
 */
export function createMediaReader(read: (meta: ArtifactMeta) => Promise<Uint8Array>): MediaReader {
  const states = new Map<string, MediaState>();
  const listeners = new Map<string, Set<() => void>>();
  const set = (key: string, state: MediaState) => {
    states.set(key, state);
    for (const l of listeners.get(key) ?? []) l();
  };
  return {
    state: (key) => states.get(key),
    request(key, meta) {
      if (states.has(key) || !playable(meta)) return;
      set(key, { status: "loading" });
      let pending: Promise<Uint8Array>;
      try {
        pending = read(meta);
      } catch {
        set(key, { status: "failed" });
        return;
      }
      pending.then(
        (bytes) => {
          const ok = sniffMedia(bytes)?.mimeType === meta.mimeType;
          set(
            key,
            ok ? { status: "done", src: dataUri(meta.mimeType, bytes) } : { status: "failed" },
          );
        },
        () => set(key, { status: "failed" }),
      );
    },
    subscribe(key, listener) {
      const group = listeners.get(key) ?? new Set<() => void>();
      group.add(listener);
      listeners.set(key, group);
      return () => {
        group.delete(listener);
        if (group.size === 0) listeners.delete(key);
      };
    },
  };
}

/** The measured column width, in whole steps of 8 px (a resize never re-lays-out per pixel); 0 until measured. */
export function quantizeWidth(px: number): number {
  return Number.isFinite(px) && px > 0 ? Math.floor(px / 8) * 8 : 0;
}

/**
 * The renderer frame's request from the script the phone's service hands its
 * port (`renderRequestScript`: `window["__tentacleDiagram"](<json>);true;`), as
 * the JSON string the frame's driver reads from `postMessage`; `null` for any
 * other script (never posted).
 */
export function requestOfScript(script: string): string | null {
  const head = `window[${JSON.stringify(RENDERER_GLOBAL)}](`;
  const tail = ");true;";
  if (!script.startsWith(head) || !script.endsWith(tail)) return null;
  const body = script.slice(head.length, script.length - tail.length);
  try {
    const req = JSON.parse(body) as DiagramRenderRequest;
    return typeof req.id === "string" ? JSON.stringify(req) : null;
  } catch {
    return null;
  }
}

export interface VisualWords {
  readonly chart: string;
  readonly table: string;
  readonly showAll: string;
  readonly loading: string;
}

const WORDS = {
  it: { chart: "Grafico", table: "Tabella", showAll: "Mostra tutto", loading: "Disegno…" },
  en: { chart: "Chart", table: "Table", showAll: "Show all", loading: "Drawing…" },
} as const;

export function visualWords(locale: string): VisualWords {
  return WORDS[chartLang(locale)];
}

export interface MediaWords {
  /** The click that reads a large file: `Load video · 12.3 MB`. */
  readonly load: string;
  readonly download: string;
  /** The `<video>` refused the bytes (codec, or a CSP not deployed): the file stays. */
  readonly unplayable: string;
  readonly failed: string;
}

/** A media row's words, from its card (`Video`/`Audio` and the size, `@tentacle/core`). */
export function mediaWords(locale: string, meta: ArtifactMeta): MediaWords {
  const size = formatArtifactSize(meta.size);
  const video = mediaElementOf(meta) === "video";
  return chartLang(locale) === "it"
    ? {
        load: `Carica ${video ? "video" : "audio"} · ${size}`,
        download: "Scarica",
        unplayable: "Non si riproduce qui",
        failed: "Non letto",
      }
    : {
        load: `Load ${video ? "video" : "audio"} · ${size}`,
        download: "Download",
        unplayable: "Can't play here",
        failed: "Couldn't read it",
      };
}
