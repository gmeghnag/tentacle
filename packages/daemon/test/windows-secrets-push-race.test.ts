/**
 * Push re-registration vs a concurrent first-read migrator (docs/feat/windows-secrets.md
 * D3/D4, failure-mode row "Migration vs a replacing writer"): a migrator that renames
 * the OLD record back over a re-registration is detected by read-back, retried once,
 * and reported when it still loses. The race is injected through `platform`, read
 * right after the store's rename: the getter puts the old bytes back (`times` times).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretDeps } from "@tentacle/exec";
import { pushPathOf, readPushRegistration, writePushRegistration } from "../src/push-store.ts";

const xor = (b: Uint8Array): Uint8Array => b.map((x) => x ^ 0x5a);
const DEVICE = `${"0".repeat(15)}1`;
const KEY = Buffer.from(new Uint8Array(32).fill(3)).toString("base64url");
const PSK = Buffer.from(new Uint8Array(32).fill(5)).toString("base64url");
const reg = (token: string) => ({
  deviceId: DEVICE,
  token,
  env: "sandbox",
  key: KEY,
  psk: PSK,
  registeredAt: 1,
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function racing(path: string, old: string, times: number): SecretDeps {
  let raced = 0;
  return {
    get platform(): NodeJS.Platform {
      if (raced < times && readFileSync(path, "utf8") !== old) {
        raced += 1;
        writeFileSync(path, old);
      }
      return "win32";
    },
    dpapi: { protect: xor, unprotect: xor },
  };
}

function setup(): { cfg: string; path: string; old: string } {
  const cfg = mkdtempSync(join(tmpdir(), "win-push-race-"));
  dirs.push(cfg);
  const plain: SecretDeps = { platform: "win32", dpapi: { protect: xor, unprotect: xor } };
  writePushRegistration(cfg, reg("a".repeat(64)), plain);
  const path = pushPathOf(cfg, DEVICE);
  return { cfg, path, old: readFileSync(path, "utf8") };
}

describe("writePushRegistration vs a migrator renaming the old record back", () => {
  test("one lost race: written again, the NEW token is what is on disk", () => {
    const { cfg, path, old } = setup();
    const result = writePushRegistration(cfg, reg("b".repeat(64)), racing(path, old, 1));
    expect(result.ok).toBe(true);
    const onDisk = readPushRegistration(cfg, DEVICE, {
      platform: "win32",
      dpapi: { protect: xor, unprotect: xor },
    });
    expect(onDisk.ok && onDisk.registration.token).toBe("b".repeat(64));
  });

  test("a race lost twice is reported, never success with the old token", () => {
    const { cfg, path, old } = setup();
    const result = writePushRegistration(cfg, reg("b".repeat(64)), racing(path, old, 2));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("overwritten");
    }
  });
});
