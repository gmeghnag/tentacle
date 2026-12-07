/**
 * A record its store REFUSES keeps its bytes on win32 (docs/fix/windows-native-fails.md S1):
 * `readSecretFile` seals a plain file only when the store's own predicate accepts it. Each
 * row plants a refused plain record, reads through the store with fake-win32 secret deps, and
 * checks the file is byte-identical and nothing else appeared. Mutation: a caller's predicate
 * forced to `true` seals the refused bytes, so its row fails.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Dpapi, SecretDeps } from "@tentacle/exec";
import { readAppsKey } from "../src/apps-key.ts";
import {
  IDENTITY_FILENAME,
  PQ_IDENTITY_FILENAME,
  deviceDir,
  loadOrCreateIdentity,
  readIdentity,
} from "../src/device-store.ts";
import { livePathOf, readLiveRegistration } from "../src/live-store.ts";
import { pushPathOf, readPushRegistration } from "../src/push-store.ts";

const xor: Dpapi = {
  protect: (b) => b.map((x) => x ^ 0x5a),
  unprotect: (b) => b.map((x) => x ^ 0x5a),
};
const WIN: SecretDeps = { platform: "win32", dpapi: xor };
const DEVICE = "d".repeat(16);

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "win-refused-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const TOO_NEW = `${JSON.stringify({ v: 999, note: "a newer build's record" })}\n`;

/** Plants `text` at `path`, runs `read`, and asserts the bytes and the directory are unchanged. */
function untouched(path: string, text: string, read: () => unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  const before = readdirSync(dirname(path)).sort();
  read();
  expect(readFileSync(path, "utf8")).toBe(text);
  expect(readdirSync(dirname(path)).sort()).toEqual(before);
}

describe("a refused plain record keeps its bytes (win32)", () => {
  test("identity.json (v too new)", () => {
    const cfg = fresh();
    untouched(join(deviceDir(cfg), IDENTITY_FILENAME), TOO_NEW, () => readIdentity(cfg, WIN));
  });

  test("identity-pq.json (v too new)", () => {
    const cfg = fresh();
    // A valid identity reaches the seed read; only the seed is refused.
    loadOrCreateIdentity(cfg, { name: "laptop", secrets: { platform: "linux", dpapi: xor } });
    untouched(join(deviceDir(cfg), PQ_IDENTITY_FILENAME), TOO_NEW, () => readIdentity(cfg, WIN));
  });

  test("live registration (v too new)", () => {
    const cfg = fresh();
    untouched(livePathOf(cfg, DEVICE), TOO_NEW, () => readLiveRegistration(cfg, DEVICE, WIN));
  });

  test("push registration (v too new)", () => {
    const cfg = fresh();
    untouched(pushPathOf(cfg, DEVICE), TOO_NEW, () => readPushRegistration(cfg, DEVICE, WIN));
  });

  test("publisher key (not a v2 key)", async () => {
    const cfg = fresh();
    const path = join(cfg, "apps", "publisher-v2.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, TOO_NEW);
    const before = readdirSync(dirname(path)).sort();
    const result = await readAppsKey(cfg, WIN);
    expect(result.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(TOO_NEW);
    expect(readdirSync(dirname(path)).sort()).toEqual(before);
  });
});
