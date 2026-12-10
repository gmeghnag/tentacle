/**
 * The phone's scene3d poster cache (docs/feat/scene3d-phone-viewer.md): a poster's
 * identity, an in-memory LRU of 32 poster uris, and the file naming of the
 * persistent copy (`Paths.cache/scene3d/`). Pure: no React, no FileSystem.
 *
 * A poster is the scene drawn at one preset, size and colour scheme, by one
 * build of the viewer page: all of those are in its identity. The page's build
 * stamp names the file's FOLDER — it is known once the page is loaded, and a new
 * build (a new driver, a new three) never reuses an old poster file.
 */
import { sha256Hex } from "./hash.ts";

export const SCENE3D_CACHE_MAX = 32;

export interface Scene3dPosterIdentity {
  readonly canonical: string;
  readonly scheme: "light" | "dark";
  /** The background the poster is drawn on (`#rrggbb`). */
  readonly background: string;
  readonly variant: number | null;
  readonly width: number;
  readonly height: number;
}

/** `v1|<scheme>|<background>|<variant or base>|<w>x<h>|<sha256(canonical)>`. */
export function scene3dPosterKey(p: Scene3dPosterIdentity): string {
  const sha = sha256Hex(new TextEncoder().encode(p.canonical));
  const variant = p.variant === null ? "base" : `v${p.variant}`;
  return `v1|${p.scheme}|${p.background.toLowerCase()}|${variant}|${p.width}x${p.height}|${sha}`;
}

/** A filename part: `|` → `-`, anything else outside `[A-Za-z0-9._-]` → `_`, no dot runs. */
function filePart(value: string): string {
  const safe = value.replace(/\|/g, "-").replace(/[^A-Za-z0-9._-]/g, "_");
  return safe === "" ? "_" : safe.replace(/\.{2,}/g, (dots) => "_".repeat(dots.length));
}

/** Where a poster lives, relative to the cache root: `scene3d/<page stamp>/<key>.png`. */
export function scene3dPosterPath(stamp: string, key: string): string {
  return `scene3d/${filePart(stamp)}/${filePart(key)}.png`;
}

/** The in-memory LRU of poster uris (`file:` or `data:`). */
export interface Scene3dCache {
  get(key: string): string | undefined;
  put(key: string, uri: string): void;
  readonly size: number;
}

export function createScene3dCache(max: number = SCENE3D_CACHE_MAX): Scene3dCache {
  const held = new Map<string, string>();
  return {
    get(key) {
      const value = held.get(key);
      if (value === undefined) return undefined;
      held.delete(key);
      held.set(key, value);
      return value;
    },
    put(key, uri) {
      held.delete(key);
      held.set(key, uri);
      while (held.size > max) {
        const oldest = held.keys().next().value;
        if (oldest === undefined) break;
        held.delete(oldest);
      }
    },
    get size() {
      return held.size;
    },
  };
}
