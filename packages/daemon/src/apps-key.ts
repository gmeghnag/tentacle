/**
 * The apps publisher key (docs/feat/session-apps-publish.md D2,
 * docs/feat/apps-pq-publisher.md O3): ONE Ed25519 + ML-DSA-65 key pair per
 * config dir, `<configDir>/apps/publisher-v2.json` (file 0600 in a 0700 dir),
 * created at the first approved publish and shared by every session of this
 * host. The host accepts renew / update / delete only from the key that created
 * an app, so an unreadable file is refused and NEVER replaced. The v1
 * `publisher.json` (Ed25519 only) is never read for signing, rewritten or
 * deleted: an older build still reads it.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type SecretDeps,
  defaultSecretDeps,
  readSecretFile,
  reportSecretNotice,
  sealForWrite,
  verifyWritten,
} from "@tentacle/exec";
import {
  APPS_KEY_BYTES,
  APPS_PQ_CONTEXT,
  appsOwnerKeyMaterial,
  decodeBase64Url,
  encodeBase64Url,
} from "@tentacle/protocol";
import { MLDSA_SEED_BYTES, bunPq } from "@tentacle/transport/pq-bun";

export interface AppsKey {
  /** base64url of the 32-byte Ed25519 public key (`Tentacle-Key`). */
  readonly publicKey: string;
  /** base64url of the 1952-byte ML-DSA-65 public key (`Tentacle-Key-PQ`). */
  readonly pqPublicKey: string;
  /** The owner key the host derives from both (43 chars): what owns our apps. */
  readonly ownerKey: string;
  /** The composite signature: Ed25519 (64) ‖ ML-DSA-65 with the apps context (3309). */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

export type AppsKeyResult =
  | { readonly ok: true; readonly key: AppsKey }
  /** `missing`: there is no file yet (the only case that may create one). */
  | { readonly ok: false; readonly missing?: true; readonly reason: string };

const keyDir = (configDir: string): string => join(configDir, "apps");
const keyPath = (configDir: string): string => join(keyDir(configDir), "publisher-v2.json");
const v1Path = (configDir: string): string => join(keyDir(configDir), "publisher.json");

const PQ_CONTEXT = new TextEncoder().encode(APPS_PQ_CONTEXT);

const unusable = (path: string, why: string): AppsKeyResult => ({
  ok: false,
  reason: `${path} is not a usable publisher key (${why}) — fix or remove it; removing it makes a new key and your current apps cannot be renewed`,
});

/** Best effort: a hardening, never the correctness of the key. */
function tightenModes(configDir: string): void {
  try {
    chmodSync(keyDir(configDir), 0o700);
    chmodSync(keyPath(configDir), 0o600);
  } catch {
    // Not ours to fix here (a read-only config dir, a foreign owner).
  }
}

/** The field-level acceptance `readAppsKey` applies, before any crypto import. */
function looksLikeAppsKey(value: unknown): boolean {
  const record = value as Record<string, unknown> | null;
  if (record?.v !== 2) {
    return false;
  }
  const jwk = record.ed25519 as Record<string, unknown> | null | undefined;
  const pq = record.mldsa65 as Record<string, unknown> | null | undefined;
  const x = jwk?.x;
  const seed = typeof pq?.seed === "string" ? decodeBase64Url(pq.seed) : undefined;
  return (
    jwk?.kty === "OKP" &&
    jwk.crv === "Ed25519" &&
    typeof jwk.d === "string" &&
    typeof x === "string" &&
    decodeBase64Url(x)?.length === APPS_KEY_BYTES &&
    seed?.length === MLDSA_SEED_BYTES
  );
}

/** The key as it is on disk; never creates one. */
export async function readAppsKey(
  configDir: string,
  secrets: SecretDeps = defaultSecretDeps(),
): Promise<AppsKeyResult> {
  const path = keyPath(configDir);
  // On Windows the file is a DPAPI envelope (docs/feat/windows-secrets.md); a
  // legacy plain one is sealed here. One that cannot be opened is refused, never replaced.
  // Sealed only when it is a v2 key as far as its fields go (a refused record keeps its bytes).
  const read = readSecretFile(path, secrets, (t) => looksLikeAppsKey(JSON.parse(t) as unknown));
  if (read.kind === "missing") {
    const reason = existsSync(v1Path(configDir))
      ? "the publisher key predates post-quantum signing; apps published with it cannot be renewed — publish again"
      : `there is no publisher key at ${path}`;
    return { ok: false, missing: true, reason };
  }
  if (read.kind === "unreadable") {
    return unusable(path, read.why);
  }
  reportSecretNotice(read.notice);
  const text = read.text;
  try {
    const record = JSON.parse(text) as Record<string, unknown> | null;
    if (record?.v !== 2) {
      return unusable(path, "not a version 2 publisher key");
    }
    const jwk = record.ed25519 as Record<string, unknown> | null | undefined;
    const pq = record.mldsa65 as Record<string, unknown> | null | undefined;
    const x = jwk?.x;
    const seed = typeof pq?.seed === "string" ? decodeBase64Url(pq.seed) : undefined;
    if (
      jwk?.kty !== "OKP" ||
      jwk.crv !== "Ed25519" ||
      typeof jwk.d !== "string" ||
      typeof x !== "string" ||
      decodeBase64Url(x)?.length !== APPS_KEY_BYTES ||
      seed?.length !== MLDSA_SEED_BYTES
    ) {
      return unusable(path, "not an Ed25519 + ML-DSA-65 private key");
    }
    const imported = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", d: jwk.d, x },
      { name: "Ed25519" },
      false,
      ["sign"],
    );
    // One source of truth: the ML-DSA public key is derived from the seed.
    const pqPublic = await bunPq.sigPublicKey(seed);
    const ownerKey = encodeBase64Url(
      new Uint8Array(
        createHash("sha256")
          .update(appsOwnerKeyMaterial(decodeBase64Url(x) ?? new Uint8Array(), pqPublic))
          .digest(),
      ),
    );
    tightenModes(configDir);
    return {
      ok: true,
      key: {
        publicKey: x,
        pqPublicKey: encodeBase64Url(pqPublic),
        ownerKey,
        sign: async (bytes) => {
          const ed = new Uint8Array(await crypto.subtle.sign("Ed25519", imported, bytes));
          const ml = await bunPq.sigSign(seed, bytes, PQ_CONTEXT);
          const out = new Uint8Array(ed.length + ml.length);
          out.set(ed);
          out.set(ml, ed.length);
          return out;
        },
      },
    };
  } catch {
    // Never the parser's own message: it may quote the key.
    return unusable(path, "it cannot be read as a key");
  }
}

/**
 * The key, created on first use. Two creators racing here end with ONE key: each
 * writes a temp file, `link` puts the first in place and the loser reads the
 * winner's (`EEXIST`), never overwriting it.
 */
export async function loadOrCreateAppsKey(
  configDir: string,
  secrets: SecretDeps = defaultSecretDeps(),
): Promise<AppsKeyResult> {
  const existing = await readAppsKey(configDir, secrets);
  if (existing.ok || existing.missing !== true) {
    return existing;
  }
  const dir = keyDir(configDir);
  const path = keyPath(configDir);
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as {
    privateKey: CryptoKey;
  };
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  // A FRESH ML-DSA seed, never derived from the Ed25519 secret (hybrid).
  const { seed } = await bunPq.sigKeygen();
  const record = {
    v: 2,
    ed25519: { kty: jwk.kty, crv: jwk.crv, d: jwk.d, x: jwk.x },
    mldsa65: { seed: encodeBase64Url(seed) },
  };
  const tmp = join(
    dir,
    `.publisher.${encodeBase64Url(crypto.getRandomValues(new Uint8Array(9)))}.tmp`,
  );
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const text = JSON.stringify(record);
    const write = sealForWrite(path, text, secrets);
    reportSecretNotice(write.notice);
    writeFileSync(tmp, write.content, { mode: 0o600 });
    if (!verifyWritten(tmp, text, write, secrets)) {
      return { ok: false, reason: `cannot create ${path}: it did not read back identical` };
    }
    linkSync(tmp, path);
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") {
      return { ok: false, reason: `cannot create ${path}: ${(error as Error).message}` };
    }
    // Someone else created it first: theirs is the key.
  } finally {
    rmSync(tmp, { force: true });
  }
  return readAppsKey(configDir, secrets);
}
