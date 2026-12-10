/**
 * The gallery's scene3d tile (docs/feat/scene3d-gallery.md): which artifact gets
 * a drawn tile, and the poster job it asks the renderer for. Pure, React-free
 * (AGENTS §7) — `ArtifactGallery.tsx` only renders what this decides.
 *
 * The bytes are the canonical scene the tool presented; a pod can forge them, so
 * they are re-validated here in `client` mode and the job carries the
 * RE-CANONICALIZED form. A tile is the BASE preset drawn at the tile's own box
 * (OD4: no crop, no letterbox) on the tile's colour.
 */
import { SCENE3D_CAPS, canonicalSceneJson, validateScene } from "@tentacle/core";
import { type ArtifactMeta, artifactKindOf } from "@tentacle/protocol";
import { chartScheme } from "./chart-row.ts";
import { SCENE3D_CACHE_MAX, scene3dPosterKey } from "./scene3d-cache.ts";
import type { Scene3dPosterJob } from "./scene3d-render-service.ts";
import { scene3dBackground } from "./scene3d-row.ts";
import type { Palette } from "./theme.ts";

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Only a `scene3d` artifact whose bytes a scene can be: never fetch what could not draw. */
export function wantsScene3dThumbnail(meta: ArtifactMeta): boolean {
  return artifactKindOf(meta) === "scene3d" && meta.size <= SCENE3D_CAPS.maxBytes;
}

/**
 * The scenes whose tile gets a poster: the newest version of each scene artifact,
 * newest first, at most `max` (the poster LRU's size: more would evict each
 * other). Older ones keep the kind's symbol.
 */
export function scene3dThumbMetas(
  list: readonly ArtifactMeta[],
  max: number = SCENE3D_CACHE_MAX,
): ArtifactMeta[] {
  const newest = new Map<string, ArtifactMeta>();
  for (const meta of list) {
    if (!wantsScene3dThumbnail(meta)) continue;
    const held = newest.get(meta.artifactId);
    if (held === undefined || meta.version > held.version) newest.set(meta.artifactId, meta);
  }
  return [...newest.values()]
    .sort((a, b) => b.createdAt - a.createdAt || a.artifactId.localeCompare(b.artifactId))
    .slice(0, Math.max(0, max));
}

export interface Scene3dThumbOptions {
  /** The tile's art box, in points. */
  readonly box: { readonly width: number; readonly height: number };
  readonly pixelRatio: number;
  readonly palette: Palette;
  /** The tile's colour: the poster's page background (HEX-guarded). */
  readonly background: string;
}

const clampPx = (points: number, ratio: number): number =>
  Math.max(16, Math.min(2048, Math.round((Number.isFinite(points) ? points : 0) * ratio)));

/** The tile's poster job, or null: not a scene, not JSON, invalid here, or a newer spec. */
export function scene3dThumbJob(
  meta: ArtifactMeta,
  bytes: Uint8Array,
  options: Scene3dThumbOptions,
): Scene3dPosterJob | null {
  if (artifactKindOf(meta) !== "scene3d") return null;
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const r = validateScene(raw, { mode: "client" });
  if (!r.ok) return null;
  const scheme = chartScheme(options.palette);
  const background = HEX.test(options.background)
    ? options.background.toLowerCase()
    : scene3dBackground(options.palette, scheme);
  const ratio =
    Number.isFinite(options.pixelRatio) && options.pixelRatio > 0 ? options.pixelRatio : 1;
  const width = clampPx(options.box.width, Math.min(ratio, 3));
  const height = clampPx(options.box.height, Math.min(ratio, 3));
  const canonical = canonicalSceneJson(r.spec);
  return {
    key: scene3dPosterKey({ canonical, scheme, background, variant: null, width, height }),
    canonical,
    variant: null,
    width,
    height,
    background,
  };
}
