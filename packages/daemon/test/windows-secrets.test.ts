/**
 * The daemon's sealed secret files on win32 (docs/feat/windows-secrets.md D1/D3):
 * identity, post-quantum seed, push and Live Activity records. DPAPI is a fake
 * (reversible XOR, or one that fails), so every branch runs on any OS.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Dpapi, DpapiError, type SecretDeps } from "@tentacle/exec";
import {
  IDENTITY_FILENAME,
  PQ_IDENTITY_FILENAME,
  deviceDir,
  loadOrCreateIdentity,
  readIdentity,
  replaceIdentity,
} from "../src/device-store.ts";
import { livePathOf, readLiveRegistration, writeLiveRegistration } from "../src/live-store.ts";
import { pushPathOf, readPushRegistration, writePushRegistration } from "../src/push-store.ts";

const xor: Dpapi = {
  protect: (b) => b.map((x) => x ^ 0x5a),
  unprotect: (b) => b.map((x) => x ^ 0x5a),
};
const down: Dpapi = {
  protect: () => {
    throw new DpapiError("protect", 5);
  },
  unprotect: () => {
    throw new DpapiError("unprotect", 13);
  },
};
const WIN: SecretDeps = { platform: "win32", dpapi: xor };
const WIN_DOWN: SecretDeps = { platform: "win32", dpapi: down };
const LINUX: SecretDeps = { platform: "linux", dpapi: xor };

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "win-secrets-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const text = (path: string): string => readFileSync(path, "utf8");
const SEALED = "tentacle-dpapi:1:";

describe("identity.json + identity-pq.json", () => {
  const files = (cfg: string): [string, string] => [
    join(deviceDir(cfg), IDENTITY_FILENAME),
    join(deviceDir(cfg), PQ_IDENTITY_FILENAME),
  ];

  test("created sealed: no key material as text, reads back as the same identity", () => {
    const cfg = fresh();
    const made = loadOrCreateIdentity(cfg, { name: "laptop", secrets: WIN });
    expect(made.ok).toBe(true);
    for (const f of files(cfg)) {
      expect(text(f).startsWith(SEALED)).toBe(true);
      expect(text(f)).not.toContain("privateKey");
      expect(text(f)).not.toContain("seed");
    }
    const again = readIdentity(cfg, WIN);
    expect(again.ok && made.ok && again.identity.publicKey).toEqual(
      made.ok ? made.identity.publicKey : new Uint8Array(),
    );
  });

  test("a legacy plain identity is sealed on read; the key is unchanged", () => {
    const cfg = fresh();
    const plain = loadOrCreateIdentity(cfg, { name: "laptop", secrets: LINUX });
    expect(text(files(cfg)[0]).startsWith("{")).toBe(true);
    const read = readIdentity(cfg, WIN);
    expect(read.ok && plain.ok && read.identity.privateKey).toEqual(
      plain.ok ? plain.identity.privateKey : new Uint8Array(),
    );
    for (const f of files(cfg)) {
      expect(text(f).startsWith(SEALED)).toBe(true);
    }
  });

  test("a sealed identity DPAPI cannot open is refused (not missing), and neither file changes", () => {
    const cfg = fresh();
    loadOrCreateIdentity(cfg, { name: "laptop", secrets: WIN });
    const before = files(cfg).map(text);
    const read = readIdentity(cfg, WIN_DOWN);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.missing).toBeUndefined();
    // the creator must not mint a new key behind it either
    const again = loadOrCreateIdentity(cfg, { name: "laptop", secrets: WIN_DOWN });
    expect(again.ok).toBe(false);
    expect(files(cfg).map(text)).toEqual(before);
  });

  test("a sealed identity copied to a non-Windows host is refused, untouched", () => {
    const cfg = fresh();
    loadOrCreateIdentity(cfg, { name: "laptop", secrets: WIN });
    const before = files(cfg).map(text);
    expect(readIdentity(cfg, LINUX).ok).toBe(false);
    expect(loadOrCreateIdentity(cfg, { name: "laptop", secrets: LINUX }).ok).toBe(false);
    expect(files(cfg).map(text)).toEqual(before);
  });

  test("replaceIdentity seals both halves", () => {
    const cfg = fresh();
    loadOrCreateIdentity(cfg, { name: "laptop", secrets: WIN });
    const replaced = replaceIdentity(cfg, { name: "laptop", secrets: WIN });
    expect(replaced.ok).toBe(true);
    for (const f of files(cfg)) {
      expect(text(f).startsWith(SEALED)).toBe(true);
    }
  });

  test("DPAPI down at create: plain files (the explicit fallback), a working identity", () => {
    const cfg = fresh();
    const made = loadOrCreateIdentity(cfg, { name: "laptop", secrets: WIN_DOWN });
    expect(made.ok).toBe(true);
    expect(text(files(cfg)[0]).startsWith("{")).toBe(true);
  });
});

describe("push + Live Activity records", () => {
  const DEVICE = `${"0".repeat(15)}1`;
  const K = Buffer.from(new Uint8Array(32).fill(3)).toString("base64url");
  const P = Buffer.from(new Uint8Array(32).fill(5)).toString("base64url");
  const push = (cfg: string, secrets: SecretDeps) =>
    writePushRegistration(
      cfg,
      { deviceId: DEVICE, token: "a".repeat(64), env: "sandbox", key: K, psk: P, registeredAt: 1 },
      secrets,
    );

  test("push: written sealed (no token/psk as text), read back", () => {
    const cfg = fresh();
    expect(push(cfg, WIN).ok).toBe(true);
    const path = pushPathOf(cfg, DEVICE);
    expect(text(path).startsWith(SEALED)).toBe(true);
    expect(text(path)).not.toContain("a".repeat(64));
    expect(readPushRegistration(cfg, DEVICE, WIN).ok).toBe(true);
  });

  test("push: a legacy plain record is sealed on read", () => {
    const cfg = fresh();
    push(cfg, LINUX);
    const path = pushPathOf(cfg, DEVICE);
    expect(text(path).startsWith("{")).toBe(true);
    expect(readPushRegistration(cfg, DEVICE, WIN).ok).toBe(true);
    expect(text(path).startsWith(SEALED)).toBe(true);
  });

  test("push: DPAPI cannot open it → unreadable, bytes unchanged", () => {
    const cfg = fresh();
    push(cfg, WIN);
    const path = pushPathOf(cfg, DEVICE);
    const before = text(path);
    const read = readPushRegistration(cfg, DEVICE, WIN_DOWN);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.missing).toBeUndefined();
    expect(!read.ok && read.reason).toContain("unreadable");
    expect(text(path)).toBe(before);
  });

  const live = (cfg: string, secrets: SecretDeps) =>
    writeLiveRegistration(
      cfg,
      { deviceId: DEVICE, startToken: "b".repeat(64), env: "sandbox", registeredAt: 1 },
      secrets,
    );

  test("live: sealed on write, legacy plain sealed on read, unopenable → unreadable untouched", () => {
    const cfg = fresh();
    expect(live(cfg, WIN).ok).toBe(true);
    const path = livePathOf(cfg, DEVICE);
    expect(text(path).startsWith(SEALED)).toBe(true);
    expect(text(path)).not.toContain("b".repeat(64));
    const before = text(path);
    const refused = readLiveRegistration(cfg, DEVICE, WIN_DOWN);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.missing).toBeUndefined();
    expect(text(path)).toBe(before);

    const cfg2 = fresh();
    live(cfg2, LINUX);
    expect(readLiveRegistration(cfg2, DEVICE, WIN).ok).toBe(true);
    expect(text(livePathOf(cfg2, DEVICE)).startsWith(SEALED)).toBe(true);
  });

  test("a write whose read-back differs fails and leaves the old record", () => {
    const cfg = fresh();
    push(cfg, WIN);
    const path = pushPathOf(cfg, DEVICE);
    const before = text(path);
    const lying: SecretDeps = {
      platform: "win32",
      dpapi: { protect: xor.protect, unprotect: (b) => b.map((x) => x ^ 0x11) },
    };
    const r = push(cfg, lying);
    expect(r.ok).toBe(false);
    expect(text(path)).toBe(before);
  });
});
