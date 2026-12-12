/**
 * The 3D scene in the TUI (docs/feat/scene3d-tui-browser.md, slice S3) — the
 * PURE half: the ONE row a `scene3d` call draws, which thing `Ctrl+X Ctrl+O`
 * opens, the confirm a pod-originated scene asks, and the self-contained HTML a
 * browser gets. No I/O, no React (AGENTS §7); `os-open.ts` writes and spawns.
 *
 * A scene row is built from the tool call's OWN arguments, re-validated in
 * client mode (a pod can forge them): invalid JSON, an invalid spec, a newer
 * `v`, or a call still running falls back to the generic row and is never
 * openable. The row encodes nothing by hue (owner rule): the state is a WORD,
 * and the glyph is always `●`.
 */
import { createHash } from "node:crypto";
import {
  type Notice,
  artifactCsp,
  canonicalSceneJson,
  info,
  scene3dPageInfo,
  scene3dPageStamp,
  scene3dStandaloneBlock,
  summarizeScene,
  unavailableHere,
  validateScene,
} from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import stringWidth from "string-width";
import { sanitizePasted } from "./paste.ts";
import type { DisplayItem, ToolStatus } from "./state.ts";
import { fitSubtitle } from "./tool-expand.ts";

/** The row's glyph, always the same: the state is a word, never a colour. */
const GLYPH = "●";
/** The idle hint: the chord that opens the scene in a browser. */
export const SCENE_HINT_IDLE = "^X^O open in browser";
/** Below this the line carries only `● Scene <title>`. */
const HINT_MIN_COLS = 24;

export interface SceneRowView {
  readonly title: string;
  readonly objects: number;
  readonly variants: number;
  readonly size: readonly [number, number, number] | null;
  /** The scene animates in the browser (a kept physics block): the `· physics` token. */
  readonly physics: boolean;
  /** Moving mechanisms (a kept motion block, docs/eval/scene3d-motion.md): the `· motion` token. */
  readonly motion: boolean;
}

/** The call's view AND the canonical scene the browser gets (never the raw args). */
export interface ScenePayload {
  readonly view: SceneRowView;
  readonly canonical: string;
}

export type SceneRowState =
  | { readonly kind: "idle" }
  | { readonly kind: "saved"; readonly path: string };

/** What the chord opens: the newest artifact, or a settled, valid scene. */
export type Openable =
  | { readonly kind: "artifact"; readonly meta: ArtifactMeta }
  | { readonly kind: "scene"; readonly callId: string; readonly args: string };

/** The confirm `^X^O` raises for a pod-originated scene (never remembered). */
export interface SceneConfirm {
  readonly kind: "scene";
  readonly text: string;
  readonly callId: string;
  readonly args: string;
}

/** What a scene key does next, decided before any byte is written. */
export type SceneOpenStep =
  | { readonly kind: "confirm"; readonly text: string }
  | { readonly kind: "open" }
  | { readonly kind: "save-only" };

/** A runtime with no scene opener: said once, nothing written. */
export const NO_SCENE_OPENER: Notice = info(unavailableHere("opening 3D scenes"));

/** The scene's one line at a title budget, exactly `cols` wide at most. */
function titleAt(title: string, budget: number): string | null {
  if (budget < 1) {
    return null;
  }
  return fitSubtitle(title, budget);
}

/**
 * `sceneRowLine`'s assembly: the head plus ` · `-joined segments, title fitted
 * into what the rest leaves. `null` when not even one title column is left.
 */
function assemble(title: string, rest: readonly string[], cols: number): string | null {
  const head = `${GLYPH} Scene `;
  const tail = rest.length === 0 ? "" : ` · ${rest.join(" · ")}`;
  const budget = cols - stringWidth(head) - stringWidth(tail);
  const fitted = titleAt(title, budget);
  return fitted === null ? null : `${head}${fitted}${tail}`;
}

/**
 * The ONE row (English, the TUI's language; owner mockup A).
 *
 * Full: `● Scene <title> · 3D · <n> object(s) · <v> variants · 4.2 × 1.3 × 2.6 m
 * · ^X^O open in browser`. Fitting drops, in order, the size, the variants, the
 * object count, then shortens the hint to `^X^O`, truncating the title first.
 * Below 24 columns only `● Scene <title>`.
 *
 * A `saved` state's path is never truncated: when it cannot fit beside the head
 * it wraps whole onto a second row (`\n`), so it is always copyable.
 */
export function sceneRowLine(view: SceneRowView, cols: number, state: SceneRowState): string {
  const width = Math.max(1, Math.floor(cols));
  const title = sanitizePasted(view.title);
  if (width < HINT_MIN_COLS) {
    return assemble(title, [], width) ?? GLYPH;
  }
  // `3D · physics` for a scene that animates (docs/feat/scene3d-physics.md, TUI A):
  // never dropped by the fitting, like `3D`.
  const kind = view.physics ? ["3D", "physics"] : view.motion ? ["3D", "motion"] : ["3D"];
  const objects = `${view.objects} ${view.objects === 1 ? "object" : "objects"}`;
  const variants =
    view.variants > 0
      ? `${view.variants} ${view.variants === 1 ? "variant" : "variants"}`
      : undefined;
  const size = view.size === null ? undefined : `${view.size.map(num).join(" × ")} m`;
  const details = [objects, variants, size].filter((s): s is string => s !== undefined);
  const hintIdle = SCENE_HINT_IDLE;
  const hintShort = "^X^O";
  const hintSaved =
    state.kind === "saved" ? `saved ${state.path} · open it on the phone` : undefined;
  // Richest first: drop size, variants, then objects (the narrow widths where
  // the full hint cannot share the row with them), then shorten the hint.
  const detailSets: string[][] = [];
  for (let n = details.length; n >= 0; n--) {
    detailSets.push(details.slice(0, n));
  }
  const hints = hintSaved !== undefined ? [hintSaved] : [hintIdle, hintShort];
  for (const hint of hints) {
    for (const d of detailSets) {
      const line = assemble(title, [...kind, ...d, hint], width);
      if (line !== null) {
        return line;
      }
    }
  }
  if (hintSaved !== undefined) {
    // The path does not fit beside the head: keep the copyable path whole on a
    // second row (a path is atomic — only its row may exceed `cols`).
    const first =
      assemble(title, [...kind, ...details, hintShort], width) ?? assemble(title, [], width);
    return `${first ?? GLYPH}\n${hintSaved}`;
  }
  return assemble(title, [...kind, hintShort], width) ?? assemble(title, [], width) ?? GLYPH;
}

const num = (n: number): string => String(Number(n.toFixed(2)));

/**
 * `tool`'s scene, or `undefined` — the generic row's own arguments include that
 * fallback. Only a settled call draws: a running/queued call has no args yet.
 */
export function sceneRowView(tool: {
  readonly args: string;
  readonly status: ToolStatus;
}): SceneRowView | undefined {
  if (tool.status === "running" || tool.status === "queued") {
    return undefined;
  }
  return scenePayload(tool.args)?.view;
}

/** The validated view and the canonical scene the browser may be handed. */
export function scenePayload(rawArgs: string): ScenePayload | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(rawArgs);
  } catch {
    return undefined;
  }
  const validated = validateScene(raw, { mode: "client" });
  if (!validated.ok) {
    return undefined;
  }
  const summary = summarizeScene(validated.spec);
  return {
    view: {
      title: sanitizePasted(validated.spec.title),
      objects: summary.objects,
      variants: summary.variants,
      size: summary.size,
      physics: validated.spec.physics !== undefined,
      motion: validated.spec.motion !== undefined,
    },
    canonical: canonicalSceneJson(validated.spec),
  };
}

/**
 * `^X^O` opens "the newest thing you can open", by TRANSCRIPT POSITION across
 * artifacts and scenes (the later row wins). Within artifacts the existing
 * `newestArtifact` `createdAt` rule holds (its candidate keeps the row it was
 * found on); a scene counts only when `sceneRowView` is defined.
 */
export function newestOpenable(items: readonly DisplayItem[]): Openable | undefined {
  let artifact:
    | { readonly index: number; readonly createdAt: number; readonly meta: ArtifactMeta }
    | undefined;
  let scene: { readonly index: number; readonly callId: string; readonly args: string } | undefined;
  items.forEach((item, index) => {
    if (item.kind !== "tool") {
      return;
    }
    if (item.detail?.kind === "artifact") {
      const meta = item.detail.artifact;
      if (artifact === undefined || meta.createdAt >= artifact.createdAt) {
        artifact = { index, createdAt: meta.createdAt, meta };
      }
      return;
    }
    if (item.name !== "scene3d") {
      return;
    }
    if (sceneRowView(item) !== undefined) {
      scene = { index, callId: item.id, args: item.args };
    }
  });
  if (scene !== undefined && (artifact === undefined || scene.index > artifact.index)) {
    return { kind: "scene", callId: scene.callId, args: scene.args };
  }
  return artifact === undefined ? undefined : { kind: "artifact", meta: artifact.meta };
}

/**
 * The pod's scene asks first, every time (AGENTS §7: a pod is not trusted, and
 * the approval is never remembered). Locally: open, or write only where there
 * is no browser to open it with.
 */
export function sceneOpenStep(
  origin: "local" | "pod",
  available: boolean,
  title: string,
): SceneOpenStep {
  if (origin === "pod") {
    return {
      kind: "confirm",
      text: `Open "${title}" (3D scene from the pod) in your browser? tentacle's own viewer · no network · not remembered (y/N)`,
    };
  }
  return available ? { kind: "open" } : { kind: "save-only" };
}

/**
 * The self-contained page a browser opens: the CSP prefix as the FIRST bytes
 * (network off — the artifact opener's rule, `wrapArtifactBytes`), the committed
 * page, and the standalone data block before `</body>`. Refuses a page without
 * the `scene3dPageInfo` header, so a wrong asset never reaches a browser.
 */
export function sceneHtml(input: {
  readonly page: string;
  readonly scene: string;
  readonly locale: "en";
  readonly background: string;
}): string {
  if (scene3dPageInfo(input.page) === null) {
    throw new Error("not a scene3d viewer page: its header is missing");
  }
  const at = input.page.lastIndexOf("</body>");
  if (at < 0) {
    throw new Error("not a scene3d viewer page: no </body>");
  }
  const block = scene3dStandaloneBlock({
    scene: input.scene,
    variant: null,
    locale: input.locale,
    background: input.background,
    words: {
      reset: "Reset view",
      start: "Start",
      pause: "Pause",
      restart: "Restart",
      unavailable: "Can't animate this scene",
      newer: "Scene shown still: update the app",
      labelsOn: "Labels on",
      labelsOff: "Labels off",
      measures: "Measures",
      keysHint: "L labels · M measures",
    },
  });
  // `wasm`: Rapier's bundled wasm, our page only (docs/feat/scene3d-physics.md OD2).
  return (
    artifactCsp({ network: false, wasm: true }) +
    input.page.slice(0, at) +
    block +
    input.page.slice(at)
  );
}

/**
 * The cache file's name: OUR hash of the page build and the canonical scene —
 * never the title or the model's id. The same scene + build ⇒ the same file
 * (an idempotent re-open); the opener re-checks the shape before any write.
 */
export function sceneFileName(canonicalJson: string, page: string): string {
  const hash = createHash("sha256")
    .update(scene3dPageStamp(page))
    .update(canonicalJson)
    .digest("hex")
    .slice(0, 16);
  return `scene-${hash}.html`;
}

/** One notice for a failed write or open; never the raw stack. */
export function sceneOpenError(what: "write" | "open", error: unknown): string {
  const why = error instanceof Error ? error.message : String(error);
  const verb = what === "write" ? "save the scene file" : "open the scene";
  return `Couldn't ${verb} · ${why.slice(0, 200)}`;
}
