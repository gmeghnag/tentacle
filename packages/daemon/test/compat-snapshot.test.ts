/**
 * The vendored client snapshots (`scripts/compat-vendor.ts`, docs/feat/protocol-n-minus-1.md
 * J1) are never edited by hand: every file under `compat/<tag>/` is listed in its
 * `MANIFEST.json` with the sha256 the script wrote, and nothing else is there.
 * CI needs no git tags for this: it re-hashes the committed bytes.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { MIN_PROTOCOL_VERSION } from "@tentacle/protocol";
import { type Manifest, sha256 } from "../../../scripts/compat-vendor.ts";

const ROOT = join(import.meta.dir, "compat");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe("vendored compat snapshots match their manifests", () => {
  for (const tag of readdirSync(ROOT)) {
    test(`${tag}: every byte is the script's`, () => {
      const dir = join(ROOT, tag);
      const manifest = JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8")) as Manifest;
      expect(manifest.tag).toBe(tag);
      const onDisk = files(dir)
        .map((f) => relative(dir, f))
        .filter((f) => f !== "MANIFEST.json")
        .sort();
      expect(onDisk).toEqual(manifest.files.map((f) => f.path).sort());
      for (const f of manifest.files) {
        expect({ path: f.path, sha256: sha256(readFileSync(join(dir, f.path), "utf8")) }).toEqual(
          f,
        );
      }
    });
  }

  test("the snapshot of the MIN app's release is present (J1 runs on it)", () => {
    const tags = readdirSync(ROOT);
    expect(tags).toContain("v0.16.0");
    expect(MIN_PROTOCOL_VERSION).toBe(44); // v0.16.0's protocol: prune both when MIN rises
  });
});
