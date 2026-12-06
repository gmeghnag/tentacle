/**
 * The guard on the seam (docs/feat/pq-native-computer.md, decision O4): the
 * computer must not reach `@noble/post-quantum` at all — not directly, not
 * through the reference module — and the phone must not reach the Bun-only
 * backend. `@noble/post-quantum` has no independent audit and no constant-time
 * claim (docs/eval/pq-auth.md D1), so "which backend does the daemon run" is a
 * security property, and this pins it in the source tree rather than trusting a
 * bundle inspection that only one build path runs.
 *
 * `kem.ts` stays the ONLY noble-PQ module — the phone's adapter
 * (`nobleKem(random)`) — and is reached only through the `./kem` subpath.
 */
import { describe, expect, test } from "bun:test";
import { relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");

/** Every source file of one package, relative to the repo root. */
function sources(...globs: string[]): string[] {
  const out: string[] = [];
  for (const glob of globs) {
    for (const file of new Bun.Glob(glob).scanSync({ cwd: ROOT }))
      out.push(file.replaceAll("\\", "/"));
  }
  return out.sort();
}

const COMPUTER = sources(
  "packages/*/src/**/*.ts",
  "packages/*/src/**/*.tsx",
  "apps/relay/src/**/*.ts",
  "apps/apps-host/src/**/*.ts",
);
const PHONE = sources("apps/mobile/src/**/*.ts", "apps/mobile/src/**/*.tsx");

/** A file's text, or "" for a path that no longer exists. */
async function text(file: string): Promise<string> {
  const handle = Bun.file(resolve(ROOT, file));
  return (await handle.exists()) ? await handle.text() : "";
}

/** The files (relative to the root) whose text matches `pattern`. */
async function matching(files: readonly string[], pattern: RegExp): Promise<string[]> {
  const hits: string[] = [];
  for (const file of files) {
    if (pattern.test(await text(file)))
      hits.push(relative(".", resolve(ROOT, file)).replaceAll("\\", "/"));
  }
  return hits.sort();
}

describe("noble is off the computer path", () => {
  test("the scan itself is not vacuous: it sees the transport and the phone", async () => {
    // A walk that found nothing would pass every assertion below for free.
    expect(COMPUTER.length).toBeGreaterThan(50);
    expect(PHONE.length).toBeGreaterThan(50);
    expect(COMPUTER).toContain("packages/transport/src/noise-channel.ts");
    expect(PHONE).toContain("apps/mobile/src/connection.ts");
  });

  test("only kem.ts imports @noble/post-quantum in the computer's sources", async () => {
    expect(await matching(COMPUTER, /@noble\/post-quantum/)).toEqual([
      "packages/transport/src/kem.ts",
    ]);
  });

  test("no computer source imports the reference module (./kem.ts or the ./kem subpath)", async () => {
    expect(await matching(COMPUTER, /from "\.\/kem\.ts"|@tentacle\/transport\/kem/)).toEqual([]);
  });

  test("no phone source imports the Bun-only backend", async () => {
    expect(await matching(PHONE, /pq-bun/)).toEqual([]);
  });

  test("the phone still imports the noble adapter through the subpath", async () => {
    // The listed gap (D1): the phone keeps noble below iOS 26 until P3–P4.
    // Pinned so the guard above cannot be satisfied by deleting the phone's
    // adapter instead. Two importers: the ONE selector that picks CryptoKit or
    // noble per process (docs/feat/pq-ios-cryptokit.md O1) and the dev-only
    // timing probe — connect and pairing only receive the chosen `kem`.
    expect(await matching(PHONE, /@tentacle\/transport\/kem/)).toEqual([
      "apps/mobile/src/kem-timing-expo.ts",
      "apps/mobile/src/pq-select.ts",
    ]);
  });
});
