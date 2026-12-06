/**
 * D5 (docs/feat/windows-secrets.md): when DPAPI fails, the daemon's stores say so
 * through the registered notice sink (the daemon's `onNotice`), once per line.
 * DPAPI is a fake, so every branch runs on any OS.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Dpapi, DpapiError, type SecretDeps, setSecretNoticeSink } from "@tentacle/exec";
import { loadOrCreateAppsKey } from "../src/apps-key.ts";
import { loadOrCreateIdentity, readIdentity } from "../src/device-store.ts";
import { writeLiveRegistration } from "../src/live-store.ts";
import { readPushRegistration, writePushRegistration } from "../src/push-store.ts";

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
const WIN_DOWN: SecretDeps = { platform: "win32", dpapi: down };
const LINUX: SecretDeps = { platform: "linux", dpapi: xor };

const DEVICE = `${"0".repeat(15)}1`;
const K = Buffer.from(new Uint8Array(32).fill(3)).toString("base64url");
const P = Buffer.from(new Uint8Array(32).fill(5)).toString("base64url");
const PUSH = {
  deviceId: DEVICE,
  token: "a".repeat(64),
  env: "sandbox",
  key: K,
  psk: P,
  registeredAt: 1,
};

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "win-notices-"));
  dirs.push(dir);
  return dir;
};
const lines: string[] = [];
beforeEach(() => {
  lines.length = 0;
  setSecretNoticeSink((line) => lines.push(line));
});
afterEach(() => {
  setSecretNoticeSink(undefined);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const told = (needle: string): boolean => lines.some((l) => l.includes(needle));

describe("DPAPI failure notices reach the sink", () => {
  test("identity created while DPAPI is down", () => {
    const made = loadOrCreateIdentity(fresh(), { name: "laptop", secrets: WIN_DOWN });
    expect(made.ok).toBe(true);
    expect(told("DPAPI unavailable")).toBe(true);
  });

  test("a plain identity that cannot be sealed on read", () => {
    const cfg = fresh();
    loadOrCreateIdentity(cfg, { name: "laptop", secrets: LINUX });
    expect(readIdentity(cfg, WIN_DOWN).ok).toBe(true);
    expect(told("could not be sealed")).toBe(true);
  });

  test("the same line is delivered once, not on every read", () => {
    const cfg = fresh();
    loadOrCreateIdentity(cfg, { name: "laptop", secrets: LINUX });
    readIdentity(cfg, WIN_DOWN);
    const first = lines.length;
    expect(first).toBeGreaterThan(0);
    readIdentity(cfg, WIN_DOWN);
    expect(lines.length).toBe(first);
  });

  test("push: write and read", () => {
    const cfg = fresh();
    writePushRegistration(cfg, PUSH, WIN_DOWN);
    expect(told("DPAPI unavailable")).toBe(true);
    lines.length = 0;
    const cfg2 = fresh();
    writePushRegistration(cfg2, PUSH, LINUX);
    readPushRegistration(cfg2, DEVICE, WIN_DOWN);
    expect(told("could not be sealed")).toBe(true);
  });

  test("live: write", () => {
    const live = { deviceId: DEVICE, startToken: "b".repeat(64), env: "sandbox", registeredAt: 1 };
    writeLiveRegistration(fresh(), live, WIN_DOWN);
    expect(told("DPAPI unavailable")).toBe(true);
  });

  test("the publisher key written plain while DPAPI is down", async () => {
    expect((await loadOrCreateAppsKey(fresh(), WIN_DOWN)).ok).toBe(true);
    expect(told("DPAPI unavailable")).toBe(true);
  });
});
