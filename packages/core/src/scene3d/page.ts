/**
 * The scene3d viewer page's contract (docs/feat/scene3d-phone-viewer.md, S2a):
 * where the ONE generated page lives, how a host talks to it, and how the page
 * is assembled. Pure — `scripts/gen-scene3d-renderer.ts` bundles the driver
 * (`packages/core/scene3d-viewer/driver.ts`, three.js) and writes the page; the
 * phone loads it under `artifactCsp()` (prepended by `htmlViewerProps`), the TUI
 * browser slice embeds a scene in it (`scene3dStandaloneBlock`).
 *
 * Every request carries the scene as a JSON STRING: the page parses and
 * re-validates it (`validateScene`, client mode) before drawing — model input is
 * data, never code.
 */

import type { Scene3dMarks } from "./labels.ts";

/** The page, relative to the repo root (the generator writes it, a test pins it). */
export const SCENE3D_RENDERER_PATH = "apps/mobile/assets/scene3d/renderer.html";

/** The driver's entry point on `window` (app mode). */
export const SCENE3D_GLOBAL = "__tentacleScene3d";

/** The `<script type="application/json">` id the page reads on load (standalone mode). */
export const SCENE3D_STANDALONE_ID = "tentacle-scene3d";

/** Why the page could not draw: an enum, never free text. */
export const SCENE3D_FAIL_CODES = ["webgl", "invalid", "render"] as const;
export type Scene3dFailCode = (typeof SCENE3D_FAIL_CODES)[number];

/** Poster sizes the page accepts (device pixels, each side). */
export const SCENE3D_POSTER_MIN = 16;
export const SCENE3D_POSTER_MAX = 2048;

export type Scene3dRequest =
  | {
      op: "poster";
      id: string;
      /** The canonical scene JSON. */
      scene: string;
      variant: number | null;
      width: number;
      height: number;
      /** `#rrggbb`, the conversation background. */
      background: string;
    }
  | {
      op: "show";
      id: string;
      scene: string;
      variant: number | null;
      background: string;
      /** Which marks to draw (docs/feat/scene3d-labels.md); a bad shape → the default. */
      marks: Scene3dMarks;
    }
  | { op: "variant"; variant: number | null }
  /** Labels / measures on or off on the shown scene: no rebuild, no reply. */
  | { op: "marks"; marks: Scene3dMarks }
  | { op: "reset" }
  /** A shown physics scene (docs/feat/scene3d-physics.md OD7). */
  | { op: "physics"; action: Scene3dPhysicsAction }
  /**
   * A shown MOTION scene's speed (docs/eval/scene3d-motion.md OD4): no reply,
   * the host computes the caption from the spec. A motion run uses the
   * `physics` request/reply above for start/pause/restart.
   */
  | { op: "speed"; speed: Scene3dMotionSpeed };

/** The speed chips of a motion scene: ¼, 1 and 4 × the comfortable time scale. */
export const SCENE3D_MOTION_SPEEDS = ["slow", "normal", "fast"] as const;
export type Scene3dMotionSpeed = (typeof SCENE3D_MOTION_SPEEDS)[number];

/** The physics run of a shown scene. `unavailable`: wasm blocked or init failed (static). */
export const SCENE3D_PHYSICS_STATES = ["idle", "running", "paused", "unavailable"] as const;
export type Scene3dPhysicsState = (typeof SCENE3D_PHYSICS_STATES)[number];

export const SCENE3D_PHYSICS_ACTIONS = ["start", "pause", "restart"] as const;
export type Scene3dPhysicsAction = (typeof SCENE3D_PHYSICS_ACTIONS)[number];

/**
 * What the page posts back: one per `poster`/`show` request, plus `moved` once
 * per user gesture on a shown scene (the host's ↺ appears after a rotation,
 * docs/feat/scene3d-phone-live.md), plus `physics` on every CHANGE of a shown
 * physics scene's run state (never per frame; `idle` first, after `ready`).
 */
export type Scene3dReply =
  | { t: "poster"; id: string; png: string }
  | { t: "ready"; id: string }
  | { t: "moved"; id: string }
  | { t: "failed"; id: string; code: Scene3dFailCode }
  | { t: "physics"; id: string; state: Scene3dPhysicsState };

/**
 * The script `injectJavaScript` runs: one call with the request as a JSON
 * literal (escaped by `JSON.stringify`), ending in `true` as react-native-webview
 * asks.
 */
export function scene3dRequestScript(req: Scene3dRequest): string {
  return `window[${JSON.stringify(SCENE3D_GLOBAL)}](${JSON.stringify(req)});true;`;
}

const HEADER = /^<!-- tentacle scene3d viewer · three ([0-9A-Za-z.+-]+) · sha256 ([0-9a-f]{64}) /;

/** The page's three version and driver-bundle hash (its header), or null. */
export function scene3dPageInfo(page: string): { three: string; sha: string } | null {
  const m = HEADER.exec(page);
  return m?.[1] !== undefined && m[2] !== undefined ? { three: m[1], sha: m[2] } : null;
}

/** A short stamp of the page build: a new build invalidates cached posters. */
export function scene3dPageStamp(page: string): string {
  return scene3dPageInfo(page)?.sha.slice(0, 16) ?? "unknown";
}

const PAGE_CSS =
  "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}" +
  "canvas{display:block;touch-action:none}";

/**
 * The page: header (three version + bundle hash), three's MIT notice and
 * Rapier's Apache-2.0 notice (minify drops comments), the bundle. A bundle that
 * could end (or re-open) its `<script>` element, or a notice that could end its
 * comment, is refused.
 */
export function scene3dPage(input: {
  readonly js: string;
  readonly threeVersion: string;
  readonly sha: string;
  readonly license: string;
  readonly rapierVersion: string;
  readonly rapierLicense: string;
}): string {
  if (/<\/?script/i.test(input.js)) {
    throw new Error("the scene3d bundle contains a <script> tag sequence; refusing to inline it");
  }
  for (const v of [input.threeVersion, input.rapierVersion]) {
    if (!/^[0-9A-Za-z.+-]+$/.test(v)) throw new Error(`not a version: ${v}`);
  }
  if (!/^[0-9a-f]{64}$/.test(input.sha)) throw new Error("not a sha256");
  if (input.license.includes("--") || input.rapierLicense.includes("--")) {
    throw new Error("the license text would end its comment");
  }
  return [
    `<!-- tentacle scene3d viewer · three ${input.threeVersion} · sha256 ${input.sha} · generated by scripts/gen-scene3d-renderer.ts — do not edit -->`,
    `<!-- three.js (bundled, minified):\n${input.license.trim()}\n-->`,
    `<!-- Rapier ${input.rapierVersion}, @dimforge/rapier3d-compat (bundled, minified; Apache-2.0):\n${input.rapierLicense.trim()}\n-->`,
    `<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"><style>${PAGE_CSS}</style></head><body>`,
    `<script>${input.js}</script>`,
    "</body></html>",
    "",
  ].join("\n");
}

/** What the standalone page draws: the scene, the preset, the toolbar's words. */
export interface Scene3dStandaloneData {
  /** The canonical scene JSON. */
  scene: string;
  variant: number | null;
  locale: "it" | "en";
  background: string;
  words: Scene3dStandaloneWords;
}

/** The standalone toolbar's words (the host's locale): ↺ and the physics controls + notices. */
export interface Scene3dStandaloneWords {
  reset: string;
  start: string;
  pause: string;
  restart: string;
  /** Notice: physics could not run (`unavailable` / an invalid block). */
  unavailable: string;
  /** Notice: a newer physics format (shown static). */
  newer: string;
  /** The labels toggle's word, labels shown / hidden (docs/feat/scene3d-labels.md). */
  labelsOn: string;
  labelsOff: string;
  /** The «Measures» chip. */
  measures: string;
  /** The key hint row, e.g. «L labels · M measures». */
  keysHint: string;
}

/**
 * The block a host appends to the page for standalone mode. `<` is escaped as
 * `<`, so no text inside it can close the element.
 */
export function scene3dStandaloneBlock(data: Scene3dStandaloneData): string {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return `<script type="application/json" id="${SCENE3D_STANDALONE_ID}">${json}</script>`;
}
