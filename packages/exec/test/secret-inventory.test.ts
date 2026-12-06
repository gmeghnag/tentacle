/**
 * The D1 inventory of docs/feat/windows-secrets.md, pinned: every module that
 * writes a secret to disk goes through the DPAPI seam. A NEW secret writer is a
 * conscious choice — add it here (sealed) or to the "stays file" list with a
 * reason; this test is the place a reviewer sees it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");
const src = (rel: string): string => readFileSync(join(root, rel), "utf8");

/** Secrets sealed on Windows: file → what proves it uses the seam. */
const SEALED: Record<string, readonly string[]> = {
  "packages/cli/src/connect-keys.ts": ["readSecretFile", "sealForWrite", "verifyWritten"],
  "packages/cli/src/relay-secret.ts": ["readSecretFile", "sealForWrite", "verifyWritten"],
  "packages/daemon/src/apps-key.ts": ["readSecretFile", "sealForWrite", "verifyWritten"],
  "packages/daemon/src/push-store.ts": ["readSecretFile", "sealForWrite", "verifyWritten"],
  "packages/daemon/src/live-store.ts": ["readSecretFile", "sealForWrite", "verifyWritten"],
  "packages/daemon/src/device-store.ts": ["readSecretFile", "sealForWrite", "verifyWritten"],
};

/** Secrets that deliberately stay plain files, with the reason (D1). */
const STAYS_FILE: Record<string, string> = {
  "packages/cli/src/control-socket.ts":
    "ephemeral, rotated every start, guarded by the socket ACL (W5)",
  "packages/cli/src/browser-host.ts": "per-start hub token, the pipe is W5's",
};

describe("secret inventory (docs/feat/windows-secrets.md D1)", () => {
  for (const [file, needles] of Object.entries(SEALED)) {
    test(`${file} reads and writes through the DPAPI seam`, () => {
      const text = src(file);
      for (const needle of needles) {
        expect(text).toContain(needle);
      }
    });
  }

  test("the 'stays a plain file' list names a reason for every entry", () => {
    for (const [file, why] of Object.entries(STAYS_FILE)) {
      expect(why.length).toBeGreaterThan(10);
      expect(src(file).length).toBeGreaterThan(0);
    }
  });
});
