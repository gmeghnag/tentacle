/**
 * `relay.json` — the daemon's mobile-relay identity on disk
 * (docs/feat/mobile-relay.md R5a, Design §1).
 *
 * Each block names the mutation it kills:
 * - created 0600, once, with the same bytes on a second read (mutation: always
 *   mint a new secret → every restart changes the id and every QR goes stale);
 * - an unknown `v` turns the relay OFF and leaves the file BYTE-IDENTICAL
 *   (mutation: rewrite it as v1 → a newer tentacle's file is silently downgraded,
 *   AGENTS §7);
 * - a corrupt/unreadable file is refused, never "repaired" or treated as missing
 *   (mutation: fall back to creating one → a permission problem mints a new id).
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Dpapi, DpapiError, type SecretDeps } from "@tentacle/exec";
import { RELAY_SECRET_BYTES, decodeBase64Url, encodeBase64Url } from "@tentacle/protocol";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { expectPosixMode } from "../../../scripts/test/support/posix-only.ts";
import {
  RELAY_SECRET_FILE,
  RELAY_SECRET_MODE,
  readRelaySecret as readRelaySecretWith,
  relaySecretPath,
} from "../src/relay-secret.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
const PLAIN_HOST: SecretDeps = { platform: "linux", dpapi: xor };
const WIN_HOST: SecretDeps = { platform: "win32", dpapi: xor };

/** The plain-host reader: these tests pin the bytes of the non-Windows file. */
function readRelaySecret(
  storeDir: string,
  options: Parameters<typeof readRelaySecretWith>[1] = {},
): ReturnType<typeof readRelaySecretWith> {
  return readRelaySecretWith(storeDir, { secrets: PLAIN_HOST, ...options });
}

function store(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-secret-"));
  dirs.push(dir);
  const storeDir = join(dir, "daemon", "proj");
  mkdirSync(storeDir, { recursive: true });
  return storeDir;
}

const body = (secret: Uint8Array, v = 1): string =>
  `${JSON.stringify({ v, secret: encodeBase64Url(secret) }, null, 2)}\n`;

describe("relay.json: created once, reused afterwards", () => {
  test("the first read creates it at 0600 with a 32-byte secret", () => {
    const dir = store();
    const read = readRelaySecret(dir);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.created).toBe(true);
    expect(read.path).toBe(relaySecretPath(dir));
    expect(read.secret.length).toBe(RELAY_SECRET_BYTES);
    // The MODE is the point: this file is a credential (an address one, but a
    // credential). 0600 on the file, never 0644. The LITERAL, not
    // `RELAY_SECRET_MODE`: asserting against the constant under test proved
    // nothing — `RELAY_SECRET_MODE = 0o644` left this file fully green
    // (R5 review, finding 2).
    expectPosixMode(statSync(read.path).mode, 0o600);
    // And the constant itself is pinned, so a failure cannot be "fixed" by
    // moving the constant to match a world-readable file.
    expect(RELAY_SECRET_MODE).toBe(0o600);
    const onDisk = JSON.parse(readFileSync(read.path, "utf8"));
    expect(onDisk.v).toBe(1);
    expect(onDisk.secret).toBe(encodeBase64Url(read.secret));
  });

  test("a second read REUSES the same secret — the id survives a restart (F15)", () => {
    const dir = store();
    const first = readRelaySecret(dir);
    const second = readRelaySecret(dir);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.created).toBe(false);
    expect(encodeBase64Url(second.secret)).toBe(encodeBase64Url(first.secret));
    // The address a phone holds is a function of this value: it must not move.
    expect(relayIdOf(second.secret)).toBe(relayIdOf(first.secret));
  });

  test("a pinned random makes the bytes predictable (the seam a test needs)", () => {
    const dir = store();
    const read = readRelaySecret(dir, { random: () => new Uint8Array(32).fill(9) });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(encodeBase64Url(read.secret)).toBe(encodeBase64Url(new Uint8Array(32).fill(9)));
  });

  test("a wrong-sized `random` is a programming error, never a short secret", () => {
    expect(() => readRelaySecret(store(), { random: () => new Uint8Array(16) })).toThrow(
      /expected 32 bytes/,
    );
  });
});

describe("relay.json: an unknown version is refused and left untouched (AGENTS §7)", () => {
  test("v:2 → unsupported-version, and the file's BYTES do not change", () => {
    const dir = store();
    const secret = new Uint8Array(32).fill(3);
    const path = relaySecretPath(dir);
    // Write it where the daemon expects it.
    writeFileSync(path, body(secret, 2), { flag: "w" });
    const before = readFileSync(path);
    const read = readRelaySecret(dir);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toBe("unsupported-version");
    expect(read.detail).toContain("version 2");
    // Not rewritten, not deleted, not "upgraded": the newer tentacle's id is a
    // newer tentacle's business.
    expect(readFileSync(path)).toEqual(before);
  });

  test("a missing `v` is corrupt, not version 0", () => {
    const dir = store();
    const path = relaySecretPath(dir);
    writeFileSync(path, `${JSON.stringify({ secret: encodeBase64Url(new Uint8Array(32)) })}\n`);
    const before = readFileSync(path);
    const read = readRelaySecret(dir);
    expect(read.ok ? "ok" : read.reason).toBe("corrupt");
    expect(readFileSync(path)).toEqual(before);
  });
});

describe("relay.json: a bad file is refused, never repaired", () => {
  test("not JSON → corrupt, file untouched", () => {
    const dir = store();
    const path = relaySecretPath(dir);
    writeFileSync(path, "{ nope");
    const read = readRelaySecret(dir);
    expect(read.ok ? "ok" : read.reason).toBe("corrupt");
    expect(readFileSync(path, "utf8")).toBe("{ nope");
  });

  test("a secret that is not 32 bytes' worth of base64url → corrupt, untouched", () => {
    const dir = store();
    const path = relaySecretPath(dir);
    writeFileSync(
      path,
      `${JSON.stringify({ v: 1, secret: encodeBase64Url(new Uint8Array(16)) })}\n`,
    );
    const before = readFileSync(path);
    const read = readRelaySecret(dir);
    expect(read.ok ? "ok" : read.reason).toBe("corrupt");
    expect(readFileSync(path)).toEqual(before);
  });

  test("an unreadable file is `unreadable`, NOT a reason to mint a new id", () => {
    const dir = store();
    const path = relaySecretPath(dir);
    writeFileSync(path, body(new Uint8Array(32).fill(1)));
    chmodSync(path, 0o000);
    const read = readRelaySecret(dir);
    // Root can read anything, so a CI run as root would legitimately succeed:
    // assert the property, not the privilege.
    if (read.ok) {
      expect(read.created).toBe(false);
    } else {
      expect(read.reason).toBe("unreadable");
      expect(read.detail).toContain(path);
    }
    chmodSync(path, 0o600);
  });

  test('a DIRECTORY where the file should be mints nothing (EISDIR, never "missing")', () => {
    // The `ENOENT`-only branch is what makes this a real test: a directory gives
    // `EISDIR` from `readFileSync`, and a `tryRead` that treated ANY error as
    // "missing" would go on to mint a new secret (and fail to write it, or worse,
    // report a fresh id).
    const dir = store();
    mkdirSync(relaySecretPath(dir), { recursive: true });
    const read = readRelaySecret(dir);
    expect(read.ok ? "ok" : read.reason).toBe("unreadable");
    if (!read.ok) {
      expect(read.detail).toContain("cannot read");
    }
  });

  test("the file's name is `relay.json` inside the store dir (one id per project)", () => {
    expect(RELAY_SECRET_FILE).toBe("relay.json");
    expect(relaySecretPath("/x/daemon/proj")).toBe(join("/x", "daemon", "proj", "relay.json"));
  });

  test("the secret round-trips through the file's own encoding", () => {
    const dir = store();
    const read = readRelaySecret(dir);
    if (!read.ok) return;
    const text = JSON.parse(readFileSync(read.path, "utf8")).secret as string;
    expect(decodeBase64Url(text)?.length).toBe(RELAY_SECRET_BYTES);
  });
});

describe("relay.json on win32 (docs/feat/windows-secrets.md)", () => {
  const FIXED = (n: number): Uint8Array => new Uint8Array(n).fill(7);

  test("created sealed: the secret is not on disk as text, and it reads back as the same id", () => {
    const dir = store();
    const made = readRelaySecretWith(dir, { secrets: WIN_HOST, random: FIXED });
    expect(made.ok && made.created).toBe(true);
    const onDisk = readFileSync(relaySecretPath(dir), "utf8");
    expect(onDisk.startsWith("tentacle-dpapi:1:")).toBe(true);
    expect(onDisk).not.toContain(encodeBase64Url(FIXED(RELAY_SECRET_BYTES)));
    const again = readRelaySecretWith(dir, { secrets: WIN_HOST });
    expect(again.ok && again.created).toBe(false);
    expect(again.ok && again.secret).toEqual(FIXED(RELAY_SECRET_BYTES));
  });

  test("a legacy plain relay.json is sealed on read, same secret", () => {
    const dir = store();
    writeFileSync(relaySecretPath(dir), body(FIXED(RELAY_SECRET_BYTES)));
    const read = readRelaySecretWith(dir, { secrets: WIN_HOST });
    expect(read.ok && read.secret).toEqual(FIXED(RELAY_SECRET_BYTES));
    expect(readFileSync(relaySecretPath(dir), "utf8").startsWith("tentacle-dpapi:1:")).toBe(true);
  });

  test("DPAPI failing at create: plain file + a notice, still usable", () => {
    const dir = store();
    const read = readRelaySecretWith(dir, {
      secrets: { platform: "win32", dpapi: down },
      random: FIXED,
    });
    expect(read.ok && read.notice).toContain("DPAPI unavailable");
    expect(readFileSync(relaySecretPath(dir), "utf8")).toContain(
      encodeBase64Url(FIXED(RELAY_SECRET_BYTES)),
    );
  });

  test("a sealed file DPAPI cannot open is unreadable, untouched, and no new id is minted", () => {
    const dir = store();
    readRelaySecretWith(dir, { secrets: WIN_HOST, random: FIXED });
    const before = readFileSync(relaySecretPath(dir), "utf8");
    const read = readRelaySecretWith(dir, { secrets: { platform: "win32", dpapi: down } });
    expect(read.ok ? "ok" : read.reason).toBe("unreadable");
    expect(!read.ok && read.detail).toContain("not replaced");
    expect(readFileSync(relaySecretPath(dir), "utf8")).toBe(before);
  });

  test("a sealed file read on a non-Windows host is refused, untouched", () => {
    const dir = store();
    readRelaySecretWith(dir, { secrets: WIN_HOST, random: FIXED });
    const before = readFileSync(relaySecretPath(dir), "utf8");
    const read = readRelaySecretWith(dir, { secrets: PLAIN_HOST });
    expect(read.ok ? "ok" : read.reason).toBe("unreadable");
    expect(readFileSync(relaySecretPath(dir), "utf8")).toBe(before);
  });
});

describe("a refused plain record keeps its bytes on win32", () => {
  test("a relay.json with an unknown v is neither sealed nor rewritten", () => {
    const dir = store();
    const text = body(new Uint8Array(RELAY_SECRET_BYTES).fill(7), 99);
    writeFileSync(relaySecretPath(dir), text);
    const read = readRelaySecretWith(dir, { secrets: WIN_HOST });
    expect(read.ok).toBe(false);
    expect(readFileSync(relaySecretPath(dir), "utf8")).toBe(text);
  });
});
