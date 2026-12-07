/**
 * The publisher key (docs/feat/session-apps-publish.md D2/F15,
 * docs/feat/apps-pq-publisher.md O3/O9): one Ed25519 + ML-DSA-65 key per config
 * dir in `apps/publisher-v2.json`, 0600 in a 0700 dir, created once even by
 * racing creators, never replaced when unreadable; the v1 `publisher.json` is
 * never touched.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Dpapi, DpapiError, type SecretDeps } from "@tentacle/exec";
import {
  APPS_PQ_CONTEXT,
  APPS_SIGNATURE_BYTES,
  appsOwnerKeyMaterial,
  decodeBase64Url,
  encodeBase64Url,
} from "@tentacle/protocol";
import { bunPq } from "@tentacle/transport/pq-bun";
import { expectPosixMode, posixOnly } from "../../../scripts/test/support/posix-only.ts";
import {
  loadOrCreateAppsKey as loadOrCreateAppsKeyWith,
  readAppsKey as readAppsKeyWith,
} from "../src/apps-key.ts";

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
/** The plain-host entry points: these tests pin the bytes of the non-Windows file. */
const readAppsKey = (dir: string) => readAppsKeyWith(dir, PLAIN_HOST);
const loadOrCreateAppsKey = (dir: string) => loadOrCreateAppsKeyWith(dir, PLAIN_HOST);

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "apps-key-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const mode = (path: string): number => statSync(path).mode & 0o777;
const V2 = "publisher-v2.json";
/** A v1 key file as an older tentacle wrote it. */
const V1_TEXT =
  '{"kty":"OKP","crv":"Ed25519","d":"xgjNNzE-2TWO03wY3MKw5XYLVgo2BcK0P03OGmbSOiU","x":"bFUjR6gfkbnclzPxW47ZMGnRkCm8Z6ZsJJd5x7KIJ8M"}';

const raw = (text: string): Uint8Array => decodeBase64Url(text) ?? new Uint8Array();

async function edVerifies(publicKey: string, message: Uint8Array, signature: Uint8Array) {
  const key = await crypto.subtle.importKey("raw", raw(publicKey), { name: "Ed25519" }, false, [
    "verify",
  ]);
  return crypto.subtle.verify("Ed25519", key, signature, message);
}

describe("the publisher key", () => {
  test("reading never creates one", async () => {
    const dir = fresh();
    const read = await readAppsKey(dir);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.missing).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("created as publisher-v2.json {v:2}, 0600 in a 0700 dir, stable across loads", async () => {
    const dir = fresh();
    const made = await loadOrCreateAppsKey(dir);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expectPosixMode(mode(join(dir, "apps")), 0o700);
    expectPosixMode(mode(join(dir, "apps", V2)), 0o600);
    expect(readdirSync(join(dir, "apps"))).toEqual([V2]);
    const file = JSON.parse(readFileSync(join(dir, "apps", V2), "utf8"));
    expect(file.v).toBe(2);
    expect(file.ed25519).toMatchObject({ kty: "OKP", crv: "Ed25519", x: made.key.publicKey });
    expect(file.mldsa65.seed).toHaveLength(43);
    expect(made.key.publicKey).toHaveLength(43);
    expect(made.key.pqPublicKey).toHaveLength(2603);
    expect(made.key.pqPublicKey).toBe(
      encodeBase64Url(await bunPq.sigPublicKey(raw(file.mldsa65.seed))),
    );
    const owner = createHash("sha256")
      .update(appsOwnerKeyMaterial(raw(made.key.publicKey), raw(made.key.pqPublicKey)))
      .digest("base64url");
    expect(made.key.ownerKey).toBe(owner);
    const again = await loadOrCreateAppsKey(dir);
    expect(again.ok && again.key.ownerKey).toBe(made.key.ownerKey);
  });

  test("sign: Ed25519 (64) ‖ ML-DSA-65 (3309), both halves verify, the PQ one with the apps context", async () => {
    const made = await loadOrCreateAppsKey(fresh());
    if (!made.ok) throw new Error(made.reason);
    const message = new TextEncoder().encode("tentacle-apps/2\nPOST");
    const signature = await made.key.sign(message);
    expect(signature).toHaveLength(APPS_SIGNATURE_BYTES);
    expect(await edVerifies(made.key.publicKey, message, signature.subarray(0, 64))).toBe(true);
    const pk = raw(made.key.pqPublicKey);
    const pq = signature.subarray(64);
    const ctx = new TextEncoder().encode(APPS_PQ_CONTEXT);
    expect(await bunPq.sigVerify(pk, message, pq, ctx)).toBe(true);
    expect(await bunPq.sigVerify(pk, message, pq, new Uint8Array())).toBe(false);
  });

  posixOnly("mode")("a loose file is tightened to 0600", async () => {
    const dir = fresh();
    await loadOrCreateAppsKey(dir);
    chmodSync(join(dir, "apps", V2), 0o644);
    await loadOrCreateAppsKey(dir);
    expect(mode(join(dir, "apps", V2))).toBe(0o600);
  });

  test("four racing creators end with ONE key", async () => {
    const dir = fresh();
    const all = await Promise.all([1, 2, 3, 4].map(() => loadOrCreateAppsKey(dir)));
    const keys = new Set(all.map((r) => (r.ok ? r.key.ownerKey : "failed")));
    expect(keys.size).toBe(1);
    expect(keys.has("failed")).toBe(false);
    expect(readdirSync(join(dir, "apps"))).toEqual([V2]);
  });

  test("a v1 publisher.json: read names the upgrade; create makes v2 and leaves v1 byte-identical", async () => {
    const dir = fresh();
    mkdirSync(join(dir, "apps"), { recursive: true });
    const v1 = join(dir, "apps", "publisher.json");
    writeFileSync(v1, V1_TEXT);
    const read = await readAppsKey(dir);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.reason).toContain("predates post-quantum");
      expect(read.reason).toContain("publish again");
      expect(read.reason).not.toContain("xgjNNzE");
    }
    expect(readdirSync(join(dir, "apps"))).toEqual(["publisher.json"]);
    const made = await loadOrCreateAppsKey(dir);
    expect(made.ok).toBe(true);
    expect(readFileSync(v1, "utf8")).toBe(V1_TEXT);
    expect(readdirSync(join(dir, "apps")).sort()).toEqual(["publisher-v2.json", "publisher.json"]);
    expect(made.ok && made.key.publicKey).not.toBe("bFUjR6gfkbnclzPxW47ZMGnRkCm8Z6ZsJJd5x7KIJ8M");
  });

  for (const [name, text] of [
    ["garbage", "not json"],
    ["a v1 record under the v2 name", V1_TEXT],
    ["an unknown version", '{"v":3,"ed25519":{},"mldsa65":{}}'],
    [
      "a broken Ed25519 key",
      '{"v":2,"ed25519":{"kty":"OKP","crv":"Ed25519","d":"AAAA","x":"AAAA"},"mldsa65":{"seed":"AAAA"}}',
    ],
    ["a short ML-DSA seed", `{"v":2,"ed25519":${V1_TEXT},"mldsa65":{"seed":"AAAA"}}`],
    ["no ML-DSA seed", `{"v":2,"ed25519":${V1_TEXT}}`],
  ] as const) {
    test(`${name}: refused with its path, the file untouched, no key material quoted`, async () => {
      const dir = fresh();
      mkdirSync(join(dir, "apps"), { recursive: true });
      const path = join(dir, "apps", V2);
      writeFileSync(path, text);
      for (const load of [readAppsKey, loadOrCreateAppsKey]) {
        const result = await load(dir);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.missing).toBeUndefined();
          expect(result.reason).toContain(path);
          expect(result.reason).toContain("remove");
          expect(result.reason).not.toContain("xgjNNzE");
        }
      }
      expect(readFileSync(path, "utf8")).toBe(text);
    });
  }
});

describe("publisher-v2.json on win32 (docs/feat/windows-secrets.md)", () => {
  test("created sealed: no private key text on disk; reads back and signs as the same key", async () => {
    const dir = fresh();
    const made = await loadOrCreateAppsKeyWith(dir, WIN_HOST);
    expect(made.ok).toBe(true);
    const onDisk = readFileSync(join(dir, "apps", V2), "utf8");
    expect(onDisk.startsWith("tentacle-dpapi:1:")).toBe(true);
    expect(onDisk).not.toContain('"d"');
    const again = await readAppsKeyWith(dir, WIN_HOST);
    expect(again.ok && made.ok && again.key.ownerKey).toBe(made.ok ? made.key.ownerKey : "");
  });

  test("a legacy plain v2 file is sealed on read; the key is the same", async () => {
    const dir = fresh();
    const plain = await loadOrCreateAppsKeyWith(dir, PLAIN_HOST);
    const path = join(dir, "apps", V2);
    const before = readFileSync(path, "utf8");
    const read = await readAppsKeyWith(dir, WIN_HOST);
    expect(read.ok && plain.ok && read.key.ownerKey).toBe(plain.ok ? plain.key.ownerKey : "");
    expect(readFileSync(path, "utf8")).not.toBe(before);
    expect(readFileSync(path, "utf8").startsWith("tentacle-dpapi:1:")).toBe(true);
  });

  test("a sealed file DPAPI cannot open is unusable (never missing), byte-for-byte untouched", async () => {
    const dir = fresh();
    await loadOrCreateAppsKeyWith(dir, WIN_HOST);
    const path = join(dir, "apps", V2);
    const before = readFileSync(path, "utf8");
    const broken: SecretDeps = { platform: "win32", dpapi: down };
    for (const load of [readAppsKeyWith, loadOrCreateAppsKeyWith]) {
      const r = await load(dir, broken);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.missing).toBeUndefined();
      expect(!r.ok && r.reason).toContain("not replaced");
    }
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("DPAPI down at create: a plain file, still a working key", async () => {
    const dir = fresh();
    const made = await loadOrCreateAppsKeyWith(dir, { platform: "win32", dpapi: down });
    expect(made.ok).toBe(true);
    expect(readFileSync(join(dir, "apps", V2), "utf8")).toContain('"d"');
  });
});
