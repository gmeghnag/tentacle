/**
 * `devices reset` against a concurrent first-read migrator (docs/feat/windows-secrets.md
 * D3/D4, failure-mode row "Migration vs a replacing writer"): a migrator that renames
 * the OLD key back over a just-replaced identity is detected by the replacer's
 * read-back, retried once, and reported when it still loses — never "success" with
 * the revoked key. The race is injected through the fake DPAPI: its second `protect`
 * (the post-quantum half, written after the identity's rename) puts the old bytes back.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretDeps } from "@tentacle/exec";
import {
  IDENTITY_FILENAME,
  deviceDir,
  loadOrCreateIdentity,
  readIdentity,
  replaceIdentity,
} from "../src/device-store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** XOR "DPAPI" whose `protect` calls numbered `at` (1-based) put `old` back at `path`. */
function racing(path: string, old: string, at: readonly number[]): SecretDeps {
  let calls = 0;
  return {
    platform: "win32",
    dpapi: {
      protect: (b) => {
        calls += 1;
        if (at.includes(calls)) {
          writeFileSync(path, old);
        }
        return b.map((x) => x ^ 0x5a);
      },
      unprotect: (b) => b.map((x) => x ^ 0x5a),
    },
  };
}

function setup(): { cfg: string; path: string; old: string; oldKey: Uint8Array } {
  const cfg = mkdtempSync(join(tmpdir(), "win-replace-"));
  dirs.push(cfg);
  const plain: SecretDeps = {
    platform: "win32",
    dpapi: { protect: (b) => b.map((x) => x ^ 0x5a), unprotect: (b) => b.map((x) => x ^ 0x5a) },
  };
  const made = loadOrCreateIdentity(cfg, { name: "laptop", secrets: plain });
  const path = join(deviceDir(cfg), IDENTITY_FILENAME);
  return {
    cfg,
    path,
    old: readFileSync(path, "utf8"),
    oldKey: made.ok ? made.identity.publicKey : new Uint8Array(),
  };
}

describe("replaceIdentity vs a migrator renaming the old key back", () => {
  test("one lost race: retried, and the NEW key is what is on disk", () => {
    const { cfg, path, old, oldKey } = setup();
    const result = replaceIdentity(cfg, {
      name: "laptop",
      secrets: racing(path, old, [2]),
    });
    expect(result.ok).toBe(true);
    const onDisk = readIdentity(cfg, racing(path, old, []));
    expect(onDisk.ok && result.ok && onDisk.identity.publicKey).toEqual(
      result.ok ? result.identity.publicKey : new Uint8Array(),
    );
    expect(result.ok && Array.from(result.identity.publicKey)).not.toEqual(Array.from(oldKey));
  });

  test("a race lost twice is reported, never success with the revoked key", () => {
    const { cfg, path, old, oldKey } = setup();
    const result = replaceIdentity(cfg, {
      name: "laptop",
      secrets: racing(path, old, [2, 4]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("overwritten");
    }
    expect(oldKey.length).toBeGreaterThan(0);
  });
});
