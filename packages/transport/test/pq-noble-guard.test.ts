/**
 * The guard that keeps the JavaScript post-quantum library out of the repo
 * (docs/feat/pq-native-android.md Design 4, A12). Every end is native now: the
 * computer runs Bun's BoringSSL, the phone CryptoKit or aws-lc compiled into
 * the app. That library has no independent audit and no constant-time claim
 * (docs/eval/pq-auth.md D1), so "no end can reach it" is a security property,
 * pinned here over every TRACKED file rather than trusted to one build's bundle.
 *
 * Markdown is exempt: history docs and changelog fragments may name it. The
 * guard also keeps the phone off the Bun-only backend.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");
/** Built from parts, so this file does not match itself. */
const PACKAGE = ["@noble", "post-quantum"].join("/");
const NAME = Buffer.from(PACKAGE.slice(1));

function tracked(): string[] {
  const listing = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT, stdout: "pipe" });
  if (listing.exitCode !== 0) throw new Error("git ls-files failed");
  return listing.stdout.toString().split("\0").filter(Boolean).sort();
}

/** A tracked file's bytes, or null when the working tree no longer has it. */
async function bytesOf(file: string): Promise<Buffer | null> {
  const handle = Bun.file(resolve(ROOT, file));
  return (await handle.exists()) ? Buffer.from(await handle.arrayBuffer()) : null;
}

/** The tracked non-Markdown files whose bytes name the package. */
async function namingFiles(files: readonly string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const file of files) {
    if (file.endsWith(".md")) continue;
    const bytes = await bytesOf(file);
    if (bytes?.includes(NAME)) hits.push(file);
  }
  return hits;
}

const FILES = tracked();

describe("the JavaScript post-quantum library is gone from every end", () => {
  test("the scan itself is not vacuous: it sees sources, tests, manifests and the lockfile", () => {
    // A listing that found nothing would pass every assertion below for free.
    expect(FILES.length).toBeGreaterThan(500);
    for (const file of [
      "packages/transport/src/noise-channel.ts",
      "apps/mobile/src/connection.ts",
      "packages/transport/package.json",
      "bun.lock",
    ]) {
      expect(FILES).toContain(file);
    }
  });

  test("no tracked file outside Markdown names it", async () => {
    expect(await namingFiles(FILES)).toEqual([]);
  });

  test("the lockfile does not resolve it, and no package.json lists it", async () => {
    expect((await Bun.file(resolve(ROOT, "bun.lock")).text()).includes(PACKAGE)).toBe(false);
    for (const manifest of FILES.filter((f) => f.endsWith("package.json"))) {
      const json = JSON.parse(await Bun.file(resolve(ROOT, manifest)).text()) as Record<
        string,
        Record<string, string> | undefined
      >;
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        expect({ manifest, field, has: PACKAGE in (json[field] ?? {}) }).toEqual({
          manifest,
          field,
          has: false,
        });
      }
    }
  });

  test("the detector finds the package name where it is written", async () => {
    // Non-vacuity of `namingFiles`: this very file spells it only in parts.
    const self = "packages/transport/test/pq-noble-guard.test.ts";
    expect(await namingFiles([self])).toEqual([]);
    expect(Buffer.from(`import "${PACKAGE}/ml-kem.js"`).includes(NAME)).toBe(true);
  });

  test("no phone source imports the Bun-only backend", async () => {
    const phone = FILES.filter((f) => /^apps\/mobile\/src\/.*\.tsx?$/.test(f));
    expect(phone.length).toBeGreaterThan(50);
    const hits: string[] = [];
    for (const file of phone) {
      if ((await bytesOf(file))?.includes("pq-bun")) hits.push(file);
    }
    expect(hits).toEqual([]);
  });
});
