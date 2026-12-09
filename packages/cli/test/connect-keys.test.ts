/**
 * The key stores, with a FAKE command runner: the real Keychain is never touched.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Dpapi, DpapiError, type SecretDeps } from "@tentacle/exec";
import { encodeBase64Url } from "@tentacle/protocol";
import { expectPosixMode } from "../../../scripts/test/support/posix-only.ts";
import {
  type CommandRun,
  KEYCHAIN_SERVICE,
  SECURITY_BIN,
  defaultKeyStores,
  dropKey,
  fileKeyStore,
  keychainKeyStore,
  loadKey,
  spawnRun,
  storeKey,
} from "../src/connect-keys.ts";
import { CONNECT_DIR, type ComputerRecord } from "../src/connect-store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "connect-keys-"));
  dirs.push(dir);
  return dir;
}

const ID = "ab".repeat(16);
/** A stored connect key: X25519 (32 B) ‖ ML-DSA-65 seed (32 B). */
const KEY = new Uint8Array(64).map((_, i) => i + 1);
const SECRET = encodeBase64Url(KEY);

interface Call {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly stdin: string | undefined;
}

/** A fake `security`: items by account. `broken` makes the stdin write do nothing. */
function fakeSecurity(over: { broken?: boolean; locked?: boolean } = {}) {
  const items = new Map<string, string>();
  const calls: Call[] = [];
  const run: CommandRun = async (cmd, args, stdin) => {
    calls.push({ cmd, args: [...args], stdin });
    const account = args[args.indexOf("-a") + 1] ?? "";
    if (over.locked) return { code: 36, stdout: "" };
    if (args[0] === "-i") {
      const added = /^add-generic-password -U -s (\S+) -a (\S+) -w (\S+)\n$/.exec(stdin ?? "");
      if (added && added[1] === KEYCHAIN_SERVICE && !over.broken) {
        items.set(added[2] ?? "", added[3] ?? "");
      }
      // `security -i` may exit 0 whatever its command did.
      return { code: 0, stdout: "" };
    }
    if (args[0] === "find-generic-password") {
      const value = items.get(account);
      return value === undefined ? { code: 44, stdout: "" } : { code: 0, stdout: `${value}\n` };
    }
    if (args[0] === "delete-generic-password") {
      return { code: items.delete(account) ? 0 : 44, stdout: "" };
    }
    return { code: 1, stdout: "" };
  };
  return { run, calls, items };
}

function record(keyStore: "keychain" | "file"): ComputerRecord {
  return {
    v: 2,
    name: "app",
    id: ID,
    computer: "workstation",
    computerKey: encodeBase64Url(new Uint8Array(32).fill(7)),
    computerPqId: encodeBase64Url(new Uint8Array(32).fill(8)),
    deviceId: "0123456789abcdef",
    addresses: ["ws://127.0.0.1:1/e2e"],
    keyStore,
  };
}

describe("keychain key store (D2)", () => {
  test("put, get and remove round-trip through `security`", async () => {
    const security = fakeSecurity();
    const store = keychainKeyStore(security.run);
    await store.put(ID, KEY);
    expect(security.items.get(ID)).toBe(SECRET);
    expect(await store.get(ID)).toEqual(KEY);
    await store.remove(ID);
    expect(await store.get(ID)).toBeUndefined();
    expect(security.calls.every((c) => c.cmd === SECURITY_BIN)).toBe(true);
  });

  test("the secret is in NO argv element of any call, only on stdin (§7)", async () => {
    const security = fakeSecurity();
    const store = keychainKeyStore(security.run);
    await store.put(ID, KEY);
    await store.get(ID);
    await store.remove(ID);
    const hex = Buffer.from(KEY).toString("hex");
    for (const call of security.calls) {
      for (const element of [call.cmd, ...call.args]) {
        expect(element).not.toContain(SECRET);
        expect(element).not.toContain(hex);
      }
    }
    expect(security.calls.some((c) => c.stdin?.includes(SECRET))).toBe(true);
  });

  test("a put that does not read back THROWS, even though `security -i` exited 0", async () => {
    const security = fakeSecurity({ broken: true });
    await expect(keychainKeyStore(security.run).put(ID, KEY)).rejects.toThrow(/Keychain/);
  });

  test("an id that is not hex never reaches the command line", async () => {
    const security = fakeSecurity();
    const store = keychainKeyStore(security.run);
    await expect(store.put('x" -w y\nquit', KEY)).rejects.toThrow(/id/);
    expect(security.calls).toEqual([]);
  });

  test("removing a missing item is fine; a refusal is an error", async () => {
    await keychainKeyStore(fakeSecurity().run).remove(ID);
    await expect(keychainKeyStore(fakeSecurity({ locked: true }).run).remove(ID)).rejects.toThrow(
      /36/,
    );
  });
});

const xorDpapi: Dpapi = {
  protect: (b) => b.map((x) => x ^ 0x5a),
  unprotect: (b) => b.map((x) => x ^ 0x5a),
};
const downDpapi: Dpapi = {
  protect: () => {
    throw new DpapiError("protect", 5);
  },
  unprotect: () => {
    throw new DpapiError("unprotect", 13);
  },
};
const PLAIN_HOST: SecretDeps = { platform: "linux", dpapi: xorDpapi };
const WIN_HOST: SecretDeps = { platform: "win32", dpapi: xorDpapi };
const keyPath = (configDir: string): string => join(configDir, "connect", "keys", `${ID}.key`);

describe("file key store on win32 (docs/feat/windows-secrets.md)", () => {
  test("put writes a DPAPI envelope, never the key; get reads it back", async () => {
    const configDir = tempDir();
    const stores = defaultKeyStores(configDir, "win32", spawnRun, WIN_HOST);
    expect(Object.keys(stores)).toEqual(["file"]);
    await stores.file.put(ID, KEY);
    const onDisk = readFileSync(keyPath(configDir), "utf8");
    expect(onDisk.startsWith("tentacle-dpapi:1:")).toBe(true);
    expect(onDisk).not.toContain(SECRET);
    expect(await stores.file.get(ID)).toEqual(KEY);
  });

  test("a legacy plain key file is sealed on get and the record's key still loads", async () => {
    const configDir = tempDir();
    await fileKeyStore(configDir, PLAIN_HOST).put(ID, KEY);
    expect(readFileSync(keyPath(configDir), "utf8").trim()).toBe(SECRET);
    const store = fileKeyStore(configDir, WIN_HOST);
    expect(await store.get(ID)).toEqual(KEY);
    const onDisk = readFileSync(keyPath(configDir), "utf8");
    expect(onDisk).not.toContain(SECRET);
    expect(await store.get(ID)).toEqual(KEY);
  });

  test("DPAPI failing at put: plain file + exactly one notice line", async () => {
    const configDir = tempDir();
    const lines: string[] = [];
    const store = fileKeyStore(configDir, { platform: "win32", dpapi: downDpapi });
    const kind = await storeKey({ file: store }, ID, KEY, (l) => lines.push(l));
    expect(kind).toBe("file");
    expect(readFileSync(keyPath(configDir), "utf8").trim()).toBe(SECRET);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("DPAPI unavailable");
  });

  test("a sealed key DPAPI cannot open reads as no key and the file is untouched", async () => {
    const configDir = tempDir();
    await fileKeyStore(configDir, WIN_HOST).put(ID, KEY);
    const before = readFileSync(keyPath(configDir), "utf8");
    const store = fileKeyStore(configDir, { platform: "win32", dpapi: downDpapi });
    expect(await store.get(ID)).toBeUndefined();
    expect(readFileSync(keyPath(configDir), "utf8")).toBe(before);
  });

  test("a sealed key copied to macOS/Linux reads as no key, not overwritten", async () => {
    const configDir = tempDir();
    await fileKeyStore(configDir, WIN_HOST).put(ID, KEY);
    const before = readFileSync(keyPath(configDir), "utf8");
    expect(await fileKeyStore(configDir, PLAIN_HOST).get(ID)).toBeUndefined();
    expect(readFileSync(keyPath(configDir), "utf8")).toBe(before);
  });
});

describe("file key store", () => {
  test("writes 0600 in a 0700 dir and reads back", async () => {
    const configDir = tempDir();
    const store = fileKeyStore(configDir, PLAIN_HOST);
    await store.put(ID, KEY);
    const path = join(configDir, "connect", "keys", `${ID}.key`);
    expectPosixMode(statSync(path).mode, 0o600);
    expectPosixMode(statSync(join(configDir, "connect", "keys")).mode, 0o700);
    expect(readFileSync(path, "utf8").trim()).toBe(SECRET);
    expect(await store.get(ID)).toEqual(KEY);
    await store.remove(ID);
    expect(existsSync(path)).toBe(false);
    await store.remove(ID);
  });

  test("a missing or damaged file reads as no key", async () => {
    const configDir = tempDir();
    const store = fileKeyStore(configDir, PLAIN_HOST);
    expect(await store.get(ID)).toBeUndefined();
    await store.put(ID, KEY);
    writeFileSync(join(configDir, "connect", "keys", `${ID}.key`), "short");
    expect(await store.get(ID)).toBeUndefined();
  });

  test("an id that is not hex never names a path", async () => {
    await expect(fileKeyStore(tempDir(), PLAIN_HOST).put("../../x", KEY)).rejects.toThrow(/id/);
  });
});

describe("spawnRun (the production runner, on harmless commands)", () => {
  test("delivers stdin, closes it, and returns stdout and the exit code", async () => {
    // Bun children, so the runner is exercised on every OS. The echo child only
    // finishes if stdin is closed.
    const echo = "process.stdout.write(await Bun.stdin.text())";
    expect(await spawnRun(process.execPath, ["-e", echo], "secret line\n")).toEqual({
      code: 0,
      stdout: "secret line\n",
    });
    expect((await spawnRun(process.execPath, ["-e", "process.exit(1)"])).code).toBe(1);
  });

  test("a command that cannot start is a failed run, never a rejection", async () => {
    expect((await spawnRun("/nonexistent/security", [])).code).not.toBe(0);
  });
});

describe("which store", () => {
  test("darwin has the Keychain, another platform only the file", () => {
    expect(defaultKeyStores(tempDir(), "darwin", fakeSecurity().run).keychain).toBeDefined();
    expect(defaultKeyStores(tempDir(), "linux", fakeSecurity().run).keychain).toBeUndefined();
  });

  test("storeKey uses the Keychain silently when it works", async () => {
    const security = fakeSecurity();
    const configDir = tempDir();
    const notices: string[] = [];
    const stores = defaultKeyStores(configDir, "darwin", security.run);
    expect(await storeKey(stores, ID, KEY, (l) => notices.push(l))).toBe("keychain");
    expect(notices).toEqual([]);
    expect(existsSync(join(configDir, "connect", "keys", `${ID}.key`))).toBe(false);
    expect(await loadKey(stores, record("keychain"))).toEqual(KEY);
  });

  test("a Keychain write failure falls back to the file, said in ONE line", async () => {
    const configDir = tempDir();
    const notices: string[] = [];
    const stores = defaultKeyStores(configDir, "darwin", fakeSecurity({ broken: true }).run);
    expect(await storeKey(stores, ID, KEY, (l) => notices.push(l))).toBe("file");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("0600");
    expect(notices[0]).not.toContain(SECRET);
    expect(notices[0]).toStartWith(
      "Warning · Couldn't use the keychain · keeping the key in a 0600 file instead\n  ⎿ ",
    );
    expect(await loadKey(stores, record("file"))).toEqual(KEY);
  });

  test("a read never falls back to the other store (F2)", async () => {
    const configDir = tempDir();
    await fileKeyStore(configDir).put(ID, KEY);
    const stores = defaultKeyStores(configDir, "darwin", fakeSecurity().run);
    await expect(loadKey(stores, record("keychain"))).rejects.toThrow(
      "key for 'app' unavailable (keychain) — pair again, then `tentacle devices revoke 0123456789abcdef` on the host",
    );
  });

  test("a locked Keychain, or none on this platform, is the same F2 error", async () => {
    const locked = defaultKeyStores(tempDir(), "darwin", fakeSecurity({ locked: true }).run);
    await expect(loadKey(locked, record("keychain"))).rejects.toThrow(/unavailable \(keychain\)/);
    const linux = defaultKeyStores(tempDir(), "linux", fakeSecurity().run);
    await expect(loadKey(linux, record("keychain"))).rejects.toThrow(/unavailable \(keychain\)/);
    await expect(loadKey(linux, record("file"))).rejects.toThrow(/unavailable \(file\)/);
  });

  test("dropKey removes from the named store", async () => {
    const security = fakeSecurity();
    const stores = defaultKeyStores(tempDir(), "darwin", security.run);
    await storeKey(stores, ID, KEY, () => {});
    await dropKey(stores, "keychain", ID);
    expect(security.items.size).toBe(0);
  });
});

describe("a refused plain key file keeps its bytes on win32", () => {
  test("text that is not a key is neither sealed nor replaced", async () => {
    const configDir = tempDir();
    await fileKeyStore(configDir, PLAIN_HOST).put(ID, KEY);
    const file = join(configDir, CONNECT_DIR, "keys", `${ID}.key`);
    writeFileSync(file, "not a key\n");
    expect(await fileKeyStore(configDir, WIN_HOST).get(ID)).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe("not a key\n");
  });
});
