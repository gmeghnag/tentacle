/** The scene3d poster cache (docs/feat/scene3d-phone-viewer.md): identity, file path, LRU. */
import { describe, expect, test } from "bun:test";
import {
  type Scene3dPosterIdentity,
  createScene3dCache,
  scene3dPosterKey,
  scene3dPosterPath,
} from "../src/scene3d-cache.ts";

const BASE: Scene3dPosterIdentity = {
  canonical: '{"v":1,"title":"x","objects":[]}',
  scheme: "light",
  background: "#FFFFFF",
  variant: null,
  width: 800,
  height: 600,
};

describe("scene3dPosterKey", () => {
  test("changes with the scheme, background, variant, size and scene", () => {
    const k = scene3dPosterKey(BASE);
    const others = [
      { ...BASE, scheme: "dark" as const },
      { ...BASE, background: "#000000" },
      { ...BASE, variant: 0 },
      { ...BASE, width: 801 },
      { ...BASE, height: 601 },
      { ...BASE, canonical: '{"v":1,"title":"y","objects":[]}' },
    ].map(scene3dPosterKey);
    for (const o of others) expect(o).not.toBe(k);
    expect(new Set(others).size).toBe(others.length);
    expect(scene3dPosterKey({ ...BASE })).toBe(k);
    expect(k.startsWith("v1|light|#ffffff|base|800x600|")).toBe(true);
  });
});

describe("scene3dPosterPath", () => {
  test("a new page stamp is a new file; nothing climbs out of the cache folder", () => {
    const k = scene3dPosterKey(BASE);
    expect(scene3dPosterPath("aaaa", k)).not.toBe(scene3dPosterPath("bbbb", k));
    const p = scene3dPosterPath("../..", "../../etc|passwd");
    expect(p.startsWith("scene3d/")).toBe(true);
    expect(p).not.toContain("..");
    expect(p.split("/")).toHaveLength(3);
  });
});

describe("createScene3dCache", () => {
  test("an LRU: a hit moves a key young, the oldest goes first", () => {
    const c = createScene3dCache(2);
    c.put("a", "uri-a");
    c.put("b", "uri-b");
    expect(c.get("a")).toBe("uri-a");
    c.put("c", "uri-c");
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe("uri-a");
    expect(c.size).toBe(2);
  });
});
