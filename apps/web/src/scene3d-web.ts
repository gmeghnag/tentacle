/**
 * scene3d rows on the web (docs/feat/web-scene3d-view.md), pure and React-free
 * (AGENTS §7): which rows are scenes, which ONE scene is live, which frame
 * messages count, the words, the row options, the overlay's keys. The `.tsx`
 * (`transcript/Scene3dRow.tsx`) only maps these to elements; the phone's pure
 * modules (`scene3d-row.ts`, `scene3d-render-service.ts`, `scene3d-live.ts`,
 * `scene3d-display.ts`) decide everything else, unchanged.
 */
import {
  type Scene3dMarkKind,
  type Scene3dMarks,
  type Scene3dRequest,
  marksKey,
} from "@tentacle/core";
import { chartLang } from "../../mobile/src/chart-hero.ts";
import { chartRowSpec } from "../../mobile/src/chart-row.ts";
import { type Scene3dAccepted, parseScene3dMessage } from "../../mobile/src/scene3d-bridge.ts";
import { type Scene3dUiWords, scene3dUiWords } from "../../mobile/src/scene3d-display.ts";
import { type Scene3dRowOptions, scene3dRowView } from "../../mobile/src/scene3d-row.ts";
import { darkPalette, lightPalette } from "../../mobile/src/theme.ts";
import { isBlockRow } from "../../mobile/src/tool-steps.ts";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import { isDiagramBlock, isImageBlock, isMediaBlock } from "./visual-web.ts";

/** The poster's CSS width: the prose column's (docs/feat/web-inline-visuals.md OD5); the box is `max-width` this, so a resize never re-renders. */
export const WEB_SCENE3D_WIDTH = 720;

/** The row options: the scheme's palette, 720 CSS px × the device ratio (clamped by the row), the locale, the preset. */
export function rowOptions(
  dark: boolean,
  pixelRatio: number,
  locale: string,
  selected: number | null,
): Scene3dRowOptions {
  return {
    palette: dark ? darkPalette : lightPalette,
    width: WEB_SCENE3D_WIDTH,
    pixelRatio,
    locale,
    selected,
  };
}

/** A scene3d call that draws (or says «newer»): a block of its own, never folded into «Ran N tools» (OD9). */
export function isSceneBlock(row: ToolRow): boolean {
  return scene3dRowView(row, rowOptions(false, 1, "en", null)) !== null;
}

/** The web's block predicate for `groupRows`: the phone's blocks, plus scenes, diagrams, images and media. */
export function isWebBlockRow(row: ToolRow): boolean {
  return (
    isBlockRow(row) ||
    isSceneBlock(row) ||
    isDiagramBlock(row) ||
    isImageBlock(row) ||
    isMediaBlock(row)
  );
}

/** Which visual a tool row draws as inline (docs/feat/web-inline-visuals.md); `null` → the generic row. */
export type VisualKind = "chart" | "diagram" | "scene" | "image" | "media";

export function visualKind(row: ToolRow): VisualKind | null {
  if (chartRowSpec(row) !== null) return "chart";
  if (isDiagramBlock(row)) return "diagram";
  if (isSceneBlock(row)) return "scene";
  if (isImageBlock(row)) return "image";
  if (isMediaBlock(row)) return "media";
  return null;
}

/** Which ONE scene is live (OD7): in its row, or in the full-window overlay. */
export type WebScene3dLive = { readonly key: string; readonly where: "row" | "full" } | null;

export type WebScene3dLiveEvent =
  /** A poster (or a chip on a still row) clicked: that row goes live, any other back to its poster. */
  | { readonly t: "click"; readonly key: string }
  /** ⤢: into the overlay (a new frame; the row back to its poster). */
  | { readonly t: "expand"; readonly key: string }
  /** Esc or ✕ on the overlay. */
  | { readonly t: "close" }
  /** The row's live frame failed: back to its poster (only if it is live in its row). */
  | { readonly t: "release"; readonly key: string }
  /** The row left the transcript: nothing of it stays live (row or overlay). */
  | { readonly t: "unmount"; readonly key: string };

export function webLiveReduce(s: WebScene3dLive, e: WebScene3dLiveEvent): WebScene3dLive {
  switch (e.t) {
    case "click":
      return { key: e.key, where: "row" };
    case "expand":
      return { key: e.key, where: "full" };
    case "close":
      return null;
    case "release":
      // Only the row's own live view: the overlay has its own frame and its own exits.
      return s !== null && s.key === e.key && s.where === "row" ? null : s;
    case "unmount":
      return s !== null && s.key === e.key ? null : s;
  }
}

/**
 * A `message` event's data, only when it is a string from THIS frame's window
 * (another tab, an extension or another frame is ignored); else null. The poster
 * host hands it to the service, whose acceptor is the strict one.
 */
export function frameData(
  e: { readonly source: unknown; readonly data: unknown },
  frame: unknown,
): string | null {
  if (frame === null || frame === undefined || e.source !== frame) return null;
  return typeof e.data === "string" ? e.data : null;
}

/** `frameData`, then the phone's strict acceptor with the pending ids. */
export function frameReply(
  e: { readonly source: unknown; readonly data: unknown },
  frame: unknown,
  pending: ReadonlySet<string>,
): Scene3dAccepted | null {
  const data = frameData(e, frame);
  return data === null ? null : parseScene3dMessage(data, pending);
}

export type WebScene3dWords = Omit<Scene3dUiWords, "tap" | "hint"> & {
  readonly tap: string;
  readonly hint: string;
};

const POINTER = {
  it: { tap: "Clicca per ruotare", hint: "Trascina per ruotare · rotella per lo zoom" },
  en: { tap: "Click to rotate", hint: "Drag to rotate · scroll to zoom" },
} as const;

/** The phone's words, with the pointer words of the web (OD8). */
export function webScene3dWords(locale: string): WebScene3dWords {
  return { ...scene3dUiWords(locale), ...POINTER[chartLang(locale)] };
}

/** A key on the overlay (OD11): Esc closes; L / M toggle labels / measures when the scene has them. */
export function overlayKey(
  e: {
    readonly key: string;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly altKey: boolean;
  },
  has: { readonly labels: boolean; readonly measures: boolean },
): "close" | Scene3dMarkKind | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === "Escape") return "close";
  const which = marksKey(e.key);
  return which !== null && has[which] ? which : null;
}

/** What a live frame shows, once `show` went out. */
export interface WebScene3dShown {
  readonly variant: number | null;
  readonly marks: Scene3dMarks;
}

/** The requests that bring a shown frame to the wanted preset and marks (none before `show`). */
export function liveUpdates(
  shown: WebScene3dShown | null,
  want: WebScene3dShown,
): Scene3dRequest[] {
  if (shown === null) return [];
  const out: Scene3dRequest[] = [];
  if (shown.variant !== want.variant) out.push({ op: "variant", variant: want.variant });
  if (shown.marks.labels !== want.marks.labels || shown.marks.measures !== want.marks.measures)
    out.push({ op: "marks", marks: want.marks });
  return out;
}

/** The tab hidden pauses a running world (OD10): never runs unseen. */
export function visibilityRequest(hidden: boolean): Scene3dRequest | null {
  return hidden ? { op: "physics", action: "pause" } : null;
}

/** A memoised loader whose failure is forgotten, so the next caller retries (the lazy page chunk). */
export function memoLoad<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (pending === null) {
      const p = load();
      pending = p;
      p.catch(() => {
        if (pending === p) pending = null;
      });
    }
    return pending;
  };
}
