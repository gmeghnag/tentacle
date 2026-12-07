/**
 * The device store — `<configDir>/devices/` (docs/feat/device-pairing.md 9a,
 * Design "On-disk layout").
 *
 * One truth per COMPUTER, shared by every daemon on it (decision 7): the
 * computer's own static key (`identity.json`), the devices allowed to connect
 * (`registry.json`), when each was last seen (`seen/<id>`, mtime only) and the
 * pairing windows (`pairing/<sid>*.json`). A `serve` daemon writes only `seen/`,
 * a claim and its own record under `<configDir>/daemons/`; the registry has ONE
 * writer, the CLI, under a lock — so two daemons can never interleave a
 * read-modify-write of the list of who may connect.
 *
 * Versioned on its own (`DEVICE_STORE_VERSION`), apart from the wire (AGENTS
 * §7, "on-disk records are versioned separately"): an unknown `v` or an
 * unreadable file is REFUSED and never written — a daemon then denies every
 * device (fail closed, one audit line), and the CLI stops naming the file.
 *
 * Two write primitives, each chosen for what it must survive:
 * - the registry is tmp + `rename` (atomic replace: a reader never sees half a
 *   list, and a crash leaves the old one);
 * - the identity is tmp + `link` (`EEXIST` = someone else won → read theirs),
 *   so two daemons starting at once converge on ONE key rather than one
 *   silently overwriting the other (F12).
 *
 * The keys are X25519 static public keys, stored as unpadded base64url — the
 * same encoding the pairing QR uses (`@tentacle/protocol`'s `pairing.ts`), so
 * there is exactly one string form of a key in the product.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type SecretDeps,
  defaultSecretDeps,
  readSecretFile,
  reportSecretNotice,
  sealForWrite,
  verifyWritten,
  winProc,
} from "@tentacle/exec";
import {
  MAX_PAIRING_ADDRESSES,
  decodeBase64Url,
  encodeBase64Url,
  isPairingAddress,
  isPairingName,
  normalizePairingCode,
} from "@tentacle/protocol";
import {
  type Random,
  generateStaticKeypair,
  pairingSas,
  systemRandom,
} from "@tentacle/transport/noise";
import { processAlive } from "./process-alive.ts";

/**
 * The store's own version (separate from `PROTOCOL_VERSION` and the log's
 * header) for the files whose shape never changed: `identity.json`, a claim, a
 * decision, an adoption record. Bumping it would make an older build refuse the
 * identity for no reason (docs/feat/mobile-projects.md §1).
 */
export const DEVICE_STORE_VERSION = 1;
/**
 * `registry.json`'s version. v2 (docs/feat/mobile-projects.md §1) adds an
 * optional `project` per entry: an entry WITH it opens only that project's
 * `serve`; one WITHOUT it is a LEGACY entry (adopted by the first project it
 * connects to, §3). This build reads v1 (every entry legacy) and v2, and writes
 * v2; an older build refuses v2 — it then denies every device (fail closed, F9).
 */
export const REGISTRY_VERSION = 3;
/**
 * The registry versions this build reads (v1 = all entries legacy). v3
 * (docs/feat/pq-identity.md O6) adds `pqId`, the device's ML-DSA-65
 * fingerprint, REQUIRED in a v3 entry; a v1/v2 entry is read with no `pqId` =
 * "re-pair needed" (denied by the authority, listed by `tentacle devices`).
 */
const READABLE_REGISTRY_VERSIONS: ReadonlySet<unknown> = new Set([1, 2, REGISTRY_VERSION]);
/**
 * `identity-pq.json`'s own version (docs/feat/pq-identity.md O3): the computer's
 * ML-DSA-65 seed, in its own file beside `identity.json` so creating it needs
 * no lock and never touches the X25519 key or the computer id.
 */
export const PQ_IDENTITY_VERSION = 1;
/**
 * A pairing window's version. v2 carries the `project` it was opened for: only
 * that project's `serve` admits a stranger on it. A v1 window (an older `pair`)
 * is not one this build reads — it can only deny.
 */
export const PAIRING_SESSION_VERSION = 2;
/**
 * `<configDir>/devices/adopted` — one file per LEGACY device that a project has
 * adopted (docs/feat/mobile-projects.md §3): created exclusively (`wx`) by the
 * first `serve` that completes a device handshake with it, so a legacy key opens
 * exactly ONE project. The only file a daemon writes about a device's access.
 */
export const ADOPTED_DIR = "adopted";
/** `<configDir>/devices` */
export const DEVICE_DIR = "devices";
export const IDENTITY_FILENAME = "identity.json";
/** The computer's ML-DSA-65 seed (O3). */
export const PQ_IDENTITY_FILENAME = "identity-pq.json";
export const REGISTRY_FILENAME = "registry.json";
/** The registry's write lock, held only while the CLI edits the list. */
export const REGISTRY_LOCK_FILENAME = "registry.lock";
export const SEEN_DIR = "seen";
export const PAIRING_DIR = "pairing";
/**
 * `<configDir>/devices/push` — one file per device's push registration
 * (docs/feat/mobile-push.md P5, written by `push-store.ts`). Declared HERE, with
 * the rest of the layout, so `removeDevices` can drop a revoked device's file
 * without importing the store that writes it (the dependency runs one way).
 */
export const PUSH_DIR = "push";
/**
 * `<configDir>/devices/live` — one file per device's Live Activity registration
 * (docs/feat/mobile-live-activity.md L5, written by `live-store.ts`). Declared
 * here for the same reason as `PUSH_DIR`: `removeDevices` drops a revoked
 * device's file without importing the store that writes it.
 */
export const LIVE_DIR = "live";
/** `<configDir>/daemons` — one record per running `serve` (task 10 builds siblings on them). */
export const DAEMONS_DIR = "daemons";
/** A pairing window: five minutes, single use (F1, F6). */
export const PAIRING_TTL_MS = 5 * 60 * 1000;
/** A device id is the first 16 hex of SHA-256(its public key): short enough to type, no collisions in practice. */
export const DEVICE_ID_HEX = 16;

const KEY_BYTES = 32;
/** A pairing code on disk is stored only as this digest (50 bits, so no dictionary attack exists). */
const CODE_HASH_RE = /^[0-9a-f]{64}$/;
const ID_RE = new RegExp(`^[0-9a-f]{${DEVICE_ID_HEX}}$`);
const SID_RE = /^[0-9a-f]{32}$/;

/** The store's directory for one config dir. */
export function deviceDir(configDir: string): string {
  return join(configDir, DEVICE_DIR);
}

/** The public key's device id (stable across re-pairings: same key, same id). */
export function deviceIdOf(publicKey: Uint8Array): string {
  return createHash("sha256").update(publicKey).digest("hex").slice(0, DEVICE_ID_HEX);
}

/** SHA-256 of a pairing code, hex — the only form written to disk. */
export function pairingCodeHash(code: string): string {
  const canonical = normalizePairingCode(code);
  if (canonical === undefined) {
    throw new Error("pairing code must be 10 Crockford base32 characters");
  }
  return createHash("sha256").update(canonical).digest("hex");
}

/** A refusal a caller shows: which file, and what is wrong with it. */
export interface DeviceStoreFailure {
  readonly ok: false;
  /** The file (or directory) at fault: the CLI names it, the daemon logs it once. */
  readonly path: string;
  readonly reason: string;
  /** The file is not there at all (a fresh computer), not wrong: the only refusal a creator may act on. */
  readonly missing?: true;
}

const failure = (path: string, reason: string): DeviceStoreFailure => ({ ok: false, path, reason });

/** The computer's static key and display name. */
export interface DeviceIdentity {
  readonly publicKey: Uint8Array;
  readonly privateKey: Uint8Array;
  /**
   * The ML-DSA-65 seed (FIPS 204 xi, 32 B) from `identity-pq.json` (O3). The
   * public key is DERIVED from it (`sigPublicKey`), never stored.
   */
  readonly pqSeed: Uint8Array;
  readonly name: string;
  readonly createdAt: number;
}

export type IdentityResult =
  | { readonly ok: true; readonly identity: DeviceIdentity; readonly path: string }
  | DeviceStoreFailure;

/**
 * A project — one `serve` = one `cwd` (docs/feat/mobile-projects.md §1): `key`
 * is `projectKey(cwd)` (the daemon store's directory name, the comparison that
 * decides), `cwd` is what a human is shown.
 */
export interface DeviceProjectRef {
  readonly key: string;
  readonly cwd: string;
}

/** One device allowed to connect (decision 2: a key created at pairing, revocable here). */
export interface PairedDevice {
  readonly id: string;
  readonly name: string;
  readonly publicKey: Uint8Array;
  readonly pairedAt: number;
  /**
   * The device's ML-DSA-65 fingerprint (registry v3, O6). Absent = an entry
   * read from a v1/v2 file: "re-pair needed", denied until the device pairs
   * again.
   */
  readonly pqId?: Uint8Array;
  /**
   * The ONE project this key opens (registry v2). Absent = a LEGACY entry (read
   * from a v1 file, or kept so by a v2 rewrite): it opens the project that
   * adopted it (`adopted/<id>.json`), or — until one has — the first that
   * completes a handshake with it (§3).
   */
  readonly project?: DeviceProjectRef;
}

export interface DeviceRegistry {
  readonly devices: readonly PairedDevice[];
}

export type RegistryResult =
  | { readonly ok: true; readonly registry: DeviceRegistry }
  | DeviceStoreFailure;

export const EMPTY_REGISTRY: DeviceRegistry = { devices: [] };

// ---------------------------------------------------------------------------
// small IO helpers
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** A key as stored, or `undefined` — never a throw: a bad key is a refusal, not a crash. */
function readKey(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const bytes = decodeBase64Url(value);
  return bytes !== undefined && bytes.length === KEY_BYTES ? bytes : undefined;
}

/** Two public byte strings equal (fingerprints, keys: no timing secret). */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** `<dir>` at 0700 (or tightened if it already existed loose). Never recursive beyond one level. */
function ensureDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new Error(`cannot create ${dir}: ${(error as Error).message}`);
  }
}

/** Best effort: the store's modes are a hardening, never the correctness of a record. */
function tightenModes(configDir: string): void {
  try {
    chmodSync(deviceDir(configDir), 0o700);
    chmodSync(join(deviceDir(configDir), IDENTITY_FILENAME), 0o600);
    chmodSync(join(deviceDir(configDir), PQ_IDENTITY_FILENAME), 0o600);
  } catch {
    // Not ours to fix here (a read-only config dir, a foreign owner).
  }
}

/** Write `bytes` at `path` through a sibling temp file, then `rename` over it (atomic replace). */
function writeAtomic(path: string, content: string, secrets?: SecretDeps): void {
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    writeSecretTmp(tmp, path, content, secrets);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/**
 * Write `content` to the temp file `tmp`. With `secrets` (the identity files)
 * the bytes are a DPAPI envelope on Windows, read back before the caller moves
 * them into place (docs/feat/windows-secrets.md D3); without, they are as is.
 */
function writeSecretTmp(tmp: string, path: string, content: string, secrets?: SecretDeps): void {
  if (secrets === undefined) {
    writeFileSync(tmp, content, { mode: 0o600 });
    return;
  }
  const write = sealForWrite(path, content, secrets);
  reportSecretNotice(write.notice);
  writeFileSync(tmp, write.content, { mode: 0o600 });
  if (!verifyWritten(tmp, content, write, secrets)) {
    throw new Error("the identity file did not read back identical");
  }
}

/** What reading a JSON file gave: absent (a fresh computer), unreadable, or its value. */
type JsonRead =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly failure: DeviceStoreFailure }
  | { readonly kind: "value"; readonly value: unknown };

/** A secret record: the DPAPI seam and the store's own acceptance of the parsed value. */
interface SealedJson {
  readonly secrets: SecretDeps;
  readonly valid: (value: unknown) => boolean;
}

/** `identity.json` as `readIdentity` accepts it. */
function validIdentity(value: unknown): boolean {
  return (
    isObject(value) &&
    value.v === DEVICE_STORE_VERSION &&
    readKey(value.publicKey) !== undefined &&
    readKey(value.privateKey) !== undefined &&
    typeof value.name === "string" &&
    isPairingName(value.name) &&
    isStamp(value.createdAt)
  );
}

/** `identity-pq.json` as `readPqSeed` accepts it. */
function validPqSeed(value: unknown): boolean {
  return isObject(value) && value.v === PQ_IDENTITY_VERSION && readKey(value.seed) !== undefined;
}

/** Read + parse a JSON file. Absent is NOT an error; unreadable or malformed is. */
function readJson(path: string, sealed?: SealedJson): JsonRead {
  let text: string;
  if (sealed !== undefined) {
    // A sealed file DPAPI cannot open is `unreadable`: refused, never replaced.
    // A plain one is sealed only when `valid` accepts its value (AGENTS §7: a
    // record this build refuses keeps its bytes).
    const read = readSecretFile(path, sealed.secrets, (t) =>
      sealed.valid(JSON.parse(t) as unknown),
    );
    if (read.kind === "missing") {
      return { kind: "absent" };
    }
    if (read.kind === "unreadable") {
      return { kind: "unreadable", failure: failure(path, `unreadable: ${read.why}`) };
    }
    reportSecretNotice(read.notice);
    text = read.text;
  } else {
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") {
        return { kind: "absent" };
      }
      return {
        kind: "unreadable",
        failure: failure(path, `unreadable: ${(error as Error).message}`),
      };
    }
  }
  try {
    return { kind: "value", value: JSON.parse(text) as unknown };
  } catch {
    return { kind: "unreadable", failure: failure(path, "not valid JSON") };
  }
}

// ---------------------------------------------------------------------------
// identity
// ---------------------------------------------------------------------------

/**
 * Read `identity.json`, never creating it. A missing file is a failure here (the
 * caller decides whether to create one: a daemon must not invent a key behind a
 * `pair` that is waiting with a different one in its QR).
 */
export function readIdentity(
  configDir: string,
  secrets: SecretDeps = defaultSecretDeps(),
): IdentityResult {
  const path = join(deviceDir(configDir), IDENTITY_FILENAME);
  const read = readJson(path, { secrets, valid: validIdentity });
  if (read.kind === "unreadable") {
    return read.failure;
  }
  if (read.kind === "absent") {
    return {
      ok: false,
      missing: true,
      path,
      reason: "no identity on this computer",
    };
  }
  const value = read.value;
  if (!isObject(value)) {
    return failure(path, "not an object");
  }
  if (value.v !== DEVICE_STORE_VERSION) {
    return failure(path, `unknown version ${String(value.v)}`);
  }
  const publicKey = readKey(value.publicKey);
  const privateKey = readKey(value.privateKey);
  if (publicKey === undefined || privateKey === undefined) {
    return failure(path, "keys are not 32-byte base64url");
  }
  if (typeof value.name !== "string" || !isPairingName(value.name)) {
    return failure(path, "name is missing or not printable");
  }
  if (!isStamp(value.createdAt)) {
    return failure(path, "createdAt is not a timestamp");
  }
  const pq = readPqSeed(configDir, secrets);
  if (!pq.ok) {
    return pq;
  }
  return {
    ok: true,
    path,
    identity: {
      publicKey,
      privateKey,
      pqSeed: pq.seed,
      name: value.name,
      createdAt: value.createdAt,
    },
  };
}

/**
 * Read `identity-pq.json` (O3). Absent = `missing` (only a creator acts on it:
 * `loadOrCreateIdentity`, `replaceIdentity`); unreadable or an unknown version
 * = refused, never rewritten — every device is then denied (fail closed).
 */
function readPqSeed(
  configDir: string,
  secrets: SecretDeps,
): { readonly ok: true; readonly seed: Uint8Array } | DeviceStoreFailure {
  const path = join(deviceDir(configDir), PQ_IDENTITY_FILENAME);
  const read = readJson(path, { secrets, valid: validPqSeed });
  if (read.kind === "unreadable") {
    return read.failure;
  }
  if (read.kind === "absent") {
    return {
      ok: false,
      missing: true,
      path,
      reason: "no post-quantum identity on this computer — run `tentacle pair`",
    };
  }
  const value = read.value;
  if (!isObject(value)) {
    return failure(path, "not an object");
  }
  if (value.v !== PQ_IDENTITY_VERSION) {
    return failure(path, `unknown version ${String(value.v)}`);
  }
  const seed = readKey(value.seed);
  if (seed === undefined) {
    return failure(path, "seed is not 32-byte base64url");
  }
  return { ok: true, seed };
}

/** The record of a fresh `identity-pq.json`: 32 random bytes are an ML-DSA-65 seed. */
function pqSeedRecord(random: Random, createdAt: number): string {
  return JSON.stringify({
    v: PQ_IDENTITY_VERSION,
    seed: encodeBase64Url(random(KEY_BYTES)),
    createdAt,
  });
}

/**
 * Create `path` with `content` ONLY if it does not exist: tmp + exclusive
 * `link`, so two creators converge on the first one's file (F12). `EEXIST` is
 * success — the winner's file is the truth; the caller reads it back.
 */
let createCounter = 0;
function createExclusive(
  dir: string,
  path: string,
  content: string,
  stamp: number,
  secrets?: SecretDeps,
): void {
  createCounter += 1;
  const tmp = join(dir, `.create.${process.pid}.${stamp.toString(36)}.${createCounter}.tmp`);
  try {
    writeSecretTmp(tmp, path, content, secrets);
    linkSync(tmp, path);
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") {
      throw error;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

export interface IdentityOptions {
  /** The computer's display name; default `os.hostname()`-ish, supplied by the caller (this module has no hostname source of its own). */
  readonly name: string;
  readonly now?: number;
  readonly random?: Random;
  /** DPAPI seam (docs/feat/windows-secrets.md); default: this host's. */
  readonly secrets?: SecretDeps;
}

/**
 * Load this computer's identity, creating it on first use. Two creators racing
 * here end with ONE key: both write a temp file, `link` puts the first one in
 * place and the loser reads the winner's (`EEXIST`), never overwriting it.
 */
export function loadOrCreateIdentity(configDir: string, options: IdentityOptions): IdentityResult {
  const secrets = options.secrets ?? defaultSecretDeps();
  const existing = readIdentity(configDir, secrets);
  if (existing.ok) {
    // A store written by a looser umask stays 0600 (the design's "files 0600"):
    // the key is a private key, and the mode is the only thing protecting it.
    tightenModes(configDir);
    return existing;
  }
  // Only "there is no file yet" licenses creating one: an UNREADABLE identity is
  // a human's to fix, and inventing a key behind it would break every phone
  // that pinned the old one (F14). Checked by flag, never by message text.
  if (existing.missing !== true) {
    return existing;
  }
  const dir = deviceDir(configDir);
  const path = join(dir, IDENTITY_FILENAME);
  try {
    ensureDir(dir);
  } catch (error) {
    return failure(dir, (error as Error).message);
  }
  const random = options.random ?? systemRandom;
  const createdAt = options.now ?? Date.now();
  // Each file is created only if absent (an existing one is never touched:
  // EEXIST = someone else created it first, theirs is the identity, F12). An
  // upgraded computer has `identity.json` and lacks only the seed (O3): the
  // X25519 key and the computer id stay as they are.
  const pqPath = join(dir, PQ_IDENTITY_FILENAME);
  try {
    if (readJson(path, { secrets, valid: validIdentity }).kind === "absent") {
      const keypair = generateStaticKeypair(random);
      const record = {
        v: DEVICE_STORE_VERSION,
        publicKey: encodeBase64Url(keypair.publicKey),
        privateKey: encodeBase64Url(keypair.privateKey),
        name: options.name,
        createdAt,
      };
      createExclusive(dir, path, JSON.stringify(record), createdAt, secrets);
    }
  } catch (error) {
    return failure(path, (error as Error).message);
  }
  try {
    if (readJson(pqPath, { secrets, valid: validPqSeed }).kind === "absent") {
      createExclusive(dir, pqPath, pqSeedRecord(random, createdAt), createdAt, secrets);
    }
  } catch (error) {
    return failure(pqPath, (error as Error).message);
  }
  // A store written by an older, looser build (or by a umask quirk): tighten it.
  tightenModes(configDir);
  return readIdentity(configDir, secrets);
}

/** Replace `identity.json` (only `devices reset`: a new key means every phone must pair again). */
export function replaceIdentity(configDir: string, options: IdentityOptions): IdentityResult {
  const dir = deviceDir(configDir);
  const path = join(dir, IDENTITY_FILENAME);
  const secrets = options.secrets ?? defaultSecretDeps();
  try {
    ensureDir(dir);
    const random = options.random ?? systemRandom;
    const createdAt = options.now ?? Date.now();
    const keypair = generateStaticKeypair(random);
    const identityRecord = JSON.stringify({
      v: DEVICE_STORE_VERSION,
      publicKey: encodeBase64Url(keypair.publicKey),
      privateKey: encodeBase64Url(keypair.privateKey),
      name: options.name,
      createdAt,
    });
    const pqRecord = pqSeedRecord(random, createdAt);
    const pqSeed =
      decodeBase64Url((JSON.parse(pqRecord) as { seed: string }).seed) ?? new Uint8Array(0);
    // BOTH halves of the identity are replaced (O3): a reset ML-DSA key too.
    const writeBoth = (): void => {
      writeAtomic(path, identityRecord, secrets);
      writeAtomic(join(dir, PQ_IDENTITY_FILENAME), pqRecord, secrets);
    };
    // A first plain read on win32 migrates the OLD file and renames it over ours
    // (windows-secrets D4 step 4): the replace is verified by reading it back, once
    // more if it lost, and reported when it still did not hold (D3).
    const holds = (): IdentityResult => {
      const read = readIdentity(configDir, secrets);
      return read.ok &&
        !(
          sameBytes(read.identity.publicKey, keypair.publicKey) &&
          sameBytes(read.identity.pqSeed, pqSeed)
        )
        ? failure(path, "the new identity was overwritten by a concurrent migration — run it again")
        : read;
    };
    writeBoth();
    const first = holds();
    if (first.ok) {
      return first;
    }
    writeBoth();
    return holds();
  } catch (error) {
    return failure(path, (error as Error).message);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

// ---------------------------------------------------------------------------
// registry
// ---------------------------------------------------------------------------

/** Parse ONE device entry; `undefined` if it is not one (the whole registry is then refused). */
function readDevice(value: unknown): PairedDevice | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const publicKey = readKey(value.publicKey);
  if (publicKey === undefined || typeof value.id !== "string" || !ID_RE.test(value.id)) {
    return undefined;
  }
  // The id is DERIVED: an entry whose id does not match its key would authorise
  // one device and revoke another — refused, not "repaired".
  if (value.id !== deviceIdOf(publicKey)) {
    return undefined;
  }
  if (typeof value.name !== "string" || !isPairingName(value.name)) {
    return undefined;
  }
  if (!isStamp(value.pairedAt)) {
    return undefined;
  }
  let pqId: Uint8Array | undefined;
  if (value.pqId !== undefined) {
    // A malformed fingerprint is a malformed ENTRY: reading it as "absent"
    // would only deny, but a file this build cannot read is refused whole.
    pqId = readKey(value.pqId);
    if (pqId === undefined) {
      return undefined;
    }
  }
  const base = {
    id: value.id,
    name: value.name,
    publicKey,
    pairedAt: value.pairedAt,
    ...(pqId !== undefined ? { pqId } : {}),
  };
  if (value.project === undefined) {
    return base;
  }
  // A malformed project is a malformed ENTRY (the whole registry is refused):
  // reading it as legacy would widen it to "any project that adopts it".
  const project = readProjectRef(value.project);
  return project === undefined ? undefined : { ...base, project };
}

/** A project key as stored: `projectKey`'s `<basename>-<12 hex>` shape, bounded, one line. */
const PROJECT_KEY_RE = /^[A-Za-z0-9._-]{1,128}$/;
/** A cwd as stored: non-empty, bounded, no control character (it is printed). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
const PROJECT_CWD_RE = /^[^\u0000-\u001f\u007f-\u009f]{1,4096}$/;

/** Parse a `{ key, cwd }`; `undefined` if it is not one. */
export function readProjectRef(value: unknown): DeviceProjectRef | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const { key, cwd } = value;
  if (typeof key !== "string" || !PROJECT_KEY_RE.test(key)) {
    return undefined;
  }
  if (typeof cwd !== "string" || !PROJECT_CWD_RE.test(cwd)) {
    return undefined;
  }
  return { key, cwd };
}

/**
 * Read `registry.json`. Absent = an empty registry (a fresh computer is not an
 * error); unreadable, malformed, an unknown version or one bad entry = a
 * failure, and the caller must then deny everyone (F14) and never write.
 */
export function readRegistry(configDir: string): RegistryResult {
  const path = join(deviceDir(configDir), REGISTRY_FILENAME);
  const read = readJson(path);
  if (read.kind === "unreadable") {
    return read.failure;
  }
  if (read.kind === "absent") {
    return { ok: true, registry: EMPTY_REGISTRY };
  }
  const value = read.value;
  if (!isObject(value)) {
    return failure(path, "not an object");
  }
  if (!READABLE_REGISTRY_VERSIONS.has(value.v)) {
    return failure(path, `unknown version ${String(value.v)}`);
  }
  if (!Array.isArray(value.devices)) {
    return failure(path, '"devices" is not an array');
  }
  const devices: PairedDevice[] = [];
  for (const [index, entry] of value.devices.entries()) {
    const device = readDevice(entry);
    // A v1 file never had projects, a v1/v2 file never had fingerprints: a
    // member there is not ours to trust. A v3 entry WITHOUT `pqId` is a v1/v2
    // entry carried across a rewrite (the CLI never writes a new one so): it
    // stays "re-pair needed", exactly as it was read.
    if (
      device === undefined ||
      (value.v === 1 && device.project !== undefined) ||
      (value.v !== REGISTRY_VERSION && device.pqId !== undefined)
    ) {
      return failure(path, `device ${index} is malformed`);
    }
    devices.push(device);
  }
  return { ok: true, registry: { devices } };
}

/** The record form of a registry (what `registry.json` holds). */
function serializeRegistry(registry: DeviceRegistry): string {
  return JSON.stringify({
    v: REGISTRY_VERSION,
    devices: registry.devices.map((d) => ({
      id: d.id,
      name: d.name,
      publicKey: encodeBase64Url(d.publicKey),
      pairedAt: d.pairedAt,
      // An entry with no fingerprint stays "re-pair needed" across a rewrite.
      ...(d.pqId !== undefined ? { pqId: encodeBase64Url(d.pqId) } : {}),
      // A legacy entry STAYS legacy across a rewrite (no member at all).
      ...(d.project !== undefined ? { project: { key: d.project.key, cwd: d.project.cwd } } : {}),
    })),
  });
}

/**
 * Is `pid` a live process? One copy for the whole daemon (`process-alive.ts`,
 * docs/feat/windows-persistence-fs.md), re-exported so this module's public
 * name is unchanged.
 */
export { processAlive };

/** `ps -o etime=`'s `[[dd-]hh:]mm:ss`, in seconds; anything else is `undefined`. */
export function parseEtime(text: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (match === null) {
    return undefined;
  }
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/**
 * When ANOTHER process started (ms since the epoch, to the second), or
 * `undefined` when that cannot be learnt (no `ps`, a gone pid, odd output).
 * From the ELAPSED time, not `lstart`: that is local-time text, measured one
 * hour off under a different timezone (docs/fix/daemon-records-stale.md).
 */
export function processStartedAt(pid: number, now: number = Date.now()): number | undefined {
  if (process.platform === "win32") {
    // No `ps` on win32: the process's creation time from kernel32 (exec/win-proc.ts).
    const start = Number(winProc(pid)?.start);
    return Number.isFinite(start) ? start : undefined;
  }
  try {
    const result = Bun.spawnSync(["ps", "-o", "etime=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C" },
    });
    if (result.exitCode !== 0) {
      return undefined;
    }
    const elapsed = parseEtime(result.stdout.toString());
    return elapsed === undefined ? undefined : now - elapsed * 1000;
  } catch {
    return undefined;
  }
}

/** A held registry lock. `release` is idempotent and only removes OUR lock. */
export interface RegistryLock {
  readonly path: string;
  release(): void;
}

/**
 * Take `<devices>/registry.lock` exclusively (holding our pid). The same pattern
 * as the session store's lock (`session-persister.ts:642-690`): a live holder is
 * an immediate refusal naming the file, a dead one is taken over once. It does
 * NOT wait: the CLI is an interactive command, so failing with the pid to look
 * at is more useful than a stall (and a silent wait would hide a second `pair`).
 */
export function acquireRegistryLock(configDir: string): RegistryLock {
  const dir = deviceDir(configDir);
  ensureDir(dir);
  const path = join(dir, REGISTRY_LOCK_FILENAME);
  const take = (): void => {
    writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 });
  };
  try {
    take();
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") {
      throw error;
    }
    let holder = Number.NaN;
    try {
      holder = Number(readFileSync(path, "utf8").trim());
    } catch {
      // Vanished or unreadable: treated as stale below.
    }
    if (Number.isSafeInteger(holder) && holder > 0 && processAlive(holder)) {
      throw new Error(
        `another tentacle (pid ${holder}) is editing the device registry; retry, or remove ${path} if it is not running`,
      );
    }
    rmSync(path, { force: true });
    take();
  }
  let held = true;
  return {
    path,
    release: () => {
      if (!held) {
        return;
      }
      held = false;
      try {
        if (readFileSync(path, "utf8").trim() === String(process.pid)) {
          rmSync(path, { force: true });
        }
      } catch {
        // Already gone: nothing to release.
      }
    },
  };
}

/**
 * Replace the whole registry under the lock, atomically. Refuses to write over a
 * file this build cannot read: an unreadable registry is a human's to fix
 * (F14), never to be silently emptied.
 */
export function writeRegistry(configDir: string, registry: DeviceRegistry): RegistryResult {
  const dir = deviceDir(configDir);
  const path = join(dir, REGISTRY_FILENAME);
  let lock: RegistryLock;
  try {
    lock = acquireRegistryLock(configDir);
  } catch (error) {
    return failure(join(dir, REGISTRY_LOCK_FILENAME), (error as Error).message);
  }
  try {
    const current = readRegistry(configDir);
    if (!current.ok) {
      return current;
    }
    for (const device of registry.devices) {
      if (deviceIdOf(device.publicKey) !== device.id) {
        return failure(path, `device ${device.id} does not match its key`);
      }
    }
    ensureDir(dir);
    writeAtomic(path, serializeRegistry(registry));
  } catch (error) {
    return failure(path, (error as Error).message);
  } finally {
    lock.release();
  }
  return { ok: true, registry };
}

/**
 * `iPhone` → `iPhone (2)`, `iPhone (3)`…: re-pairing a name ADDS an entry (owner
 * Q4). WITHIN a project (docs/feat/mobile-projects.md §1): the same phone is
 * "iPhone" in every project it pairs, never "(2)" — the legacy entries (no
 * project) are their own group.
 */
export function dedupeName(
  registry: DeviceRegistry,
  name: string,
  project?: DeviceProjectRef,
): string {
  const taken = new Set(
    registry.devices.filter((d) => d.project?.key === project?.key).map((d) => d.name),
  );
  if (!taken.has(name)) {
    return name;
  }
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}

export type AddDeviceResult =
  | {
      readonly ok: true;
      readonly device: PairedDevice;
      readonly registry: DeviceRegistry;
      /**
       * Entries of the same project and the same name WITHOUT a fingerprint,
       * dropped in the same locked write (O6): they were already denied ("re-pair
       * needed"), so a spoofed name can only remove a dead entry. The caller audits them.
       */
      readonly dropped: readonly PairedDevice[];
    }
  | DeviceStoreFailure;

/**
 * Authorise `publicKey` (the CLI's `pair` accept, after the human said yes) for
 * `project` (docs/feat/mobile-projects.md §1: the key then opens that project's
 * `serve` only). Idempotent for a key already present FOR THE SAME project (the
 * same phone pairing twice does not duplicate itself), additive for a new key
 * under an existing name. The same key already held for ANOTHER project (or as
 * a legacy entry) is refused, never re-bound: one entry = one key = one serve.
 * `project` absent writes a legacy entry (tests of the pre-project store only).
 */
export function addDevice(
  configDir: string,
  device: {
    readonly publicKey: Uint8Array;
    /** The device's ML-DSA-65 fingerprint, from the channel (never from params). */
    readonly pqId: Uint8Array;
    readonly name: string;
    readonly now?: number;
    readonly project?: DeviceProjectRef;
  },
): AddDeviceResult {
  if (device.project !== undefined && readProjectRef(device.project) === undefined) {
    return failure(join(deviceDir(configDir), REGISTRY_FILENAME), "the project is malformed");
  }
  if (device.publicKey.length !== KEY_BYTES) {
    return failure(join(deviceDir(configDir), REGISTRY_FILENAME), "the device key is not 32 bytes");
  }
  if (device.pqId.length !== KEY_BYTES) {
    return failure(
      join(deviceDir(configDir), REGISTRY_FILENAME),
      "the device fingerprint is not 32 bytes",
    );
  }
  if (!isPairingName(device.name)) {
    return failure(
      join(deviceDir(configDir), REGISTRY_FILENAME),
      "the device name is not printable",
    );
  }
  const dir = deviceDir(configDir);
  const path = join(dir, REGISTRY_FILENAME);
  let lock: RegistryLock;
  try {
    lock = acquireRegistryLock(configDir);
  } catch (error) {
    return failure(join(dir, REGISTRY_LOCK_FILENAME), (error as Error).message);
  }
  try {
    const current = readRegistry(configDir);
    if (!current.ok) {
      return current;
    }
    const id = deviceIdOf(device.publicKey);
    const existing = current.registry.devices.find((d) => d.id === id);
    if (existing !== undefined) {
      if (existing.project?.key !== device.project?.key) {
        return failure(path, `this device key is already paired (${id}) for another project`);
      }
      if (existing.pqId !== undefined && bytesEqual(existing.pqId, device.pqId)) {
        return { ok: true, device: existing, registry: current.registry, dropped: [] };
      }
      // The same X25519 key paired again with a new (or a first) ML-DSA key:
      // the human just confirmed a SAS that covers the new fingerprint, so the
      // entry takes it — never two entries for one key.
      const updated: PairedDevice = { ...existing, pqId: Uint8Array.from(device.pqId) };
      const registry: DeviceRegistry = {
        devices: current.registry.devices.map((d) => (d.id === id ? updated : d)),
      };
      ensureDir(dir);
      writeAtomic(path, serializeRegistry(registry));
      return { ok: true, device: updated, registry, dropped: [] };
    }
    // O6: a same-project, same-name entry with no fingerprint is a dead one
    // (denied as "re-pair needed"); the phone re-pairing replaces it.
    const dropped = current.registry.devices.filter(
      (d) =>
        d.pqId === undefined && d.name === device.name && d.project?.key === device.project?.key,
    );
    const kept = current.registry.devices.filter((d) => !dropped.includes(d));
    const entry: PairedDevice = {
      id,
      name: dedupeName({ devices: kept }, device.name, device.project),
      publicKey: device.publicKey,
      pqId: Uint8Array.from(device.pqId),
      pairedAt: device.now ?? Date.now(),
      ...(device.project !== undefined
        ? { project: { key: device.project.key, cwd: device.project.cwd } }
        : {}),
    };
    const registry: DeviceRegistry = { devices: [...kept, entry] };
    ensureDir(dir);
    writeAtomic(path, serializeRegistry(registry));
    return { ok: true, device: entry, registry, dropped };
  } catch (error) {
    return failure(path, (error as Error).message);
  } finally {
    lock.release();
  }
}

export type RemoveDevicesResult =
  | {
      readonly ok: true;
      readonly removed: readonly PairedDevice[];
      readonly registry: DeviceRegistry;
    }
  | DeviceStoreFailure;

/** Revoke devices by id (the CLI resolved the names/prefixes; the store owns the write). */
export function removeDevices(configDir: string, ids: readonly string[]): RemoveDevicesResult {
  const dir = deviceDir(configDir);
  const path = join(dir, REGISTRY_FILENAME);
  let lock: RegistryLock;
  try {
    lock = acquireRegistryLock(configDir);
  } catch (error) {
    return failure(join(dir, REGISTRY_LOCK_FILENAME), (error as Error).message);
  }
  try {
    const current = readRegistry(configDir);
    if (!current.ok) {
      return current;
    }
    const gone = new Set(ids);
    const removed = current.registry.devices.filter((d) => gone.has(d.id));
    if (removed.length === 0) {
      return { ok: true, removed: [], registry: current.registry };
    }
    const registry: DeviceRegistry = {
      devices: current.registry.devices.filter((d) => !gone.has(d.id)),
    };
    ensureDir(dir);
    writeAtomic(path, serializeRegistry(registry));
    // `seen/<id>` goes with the entry: a revoked device must not leave a
    // "last seen" line behind that looks like a device (a re-pair re-creates it).
    // Its push registration goes too (mobile-push F14): a revoked phone must not
    // be pushed to, and the push-time authority check is the second half of that.
    // Its LIVE registration goes with them (mobile-live-activity F12): an
    // activity it can no longer open would only be junk on its lock screen.
    for (const device of removed) {
      rmSync(join(dir, SEEN_DIR, device.id), { force: true });
      rmSync(join(dir, PUSH_DIR, `${device.id}.json`), { force: true });
      rmSync(join(dir, LIVE_DIR, `${device.id}.json`), { force: true });
      // Its adoption goes too (docs/feat/mobile-projects.md §3): a re-pair is a
      // new key and a new entry, never the old binding coming back.
      rmSync(join(dir, ADOPTED_DIR, `${device.id}.json`), { force: true });
    }
    return { ok: true, removed, registry };
  } catch (error) {
    return failure(path, (error as Error).message);
  } finally {
    lock.release();
  }
}

// ---------------------------------------------------------------------------
// last seen (mtime only: no read-modify-write between two daemons)
// ---------------------------------------------------------------------------

/**
 * Record that `id` was seen just now. The mtime IS the record, so two daemons
 * never race on a content update; a failure is reported (false) and never
 * thrown — a full disk must not refuse a working connection (F25).
 */
export function touchSeen(configDir: string, id: string, at: number = Date.now()): boolean {
  if (!ID_RE.test(id)) {
    return false;
  }
  try {
    const dir = join(deviceDir(configDir), SEEN_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, id);
    writeFileSync(path, "", { mode: 0o600 });
    const seconds = at / 1000;
    utimesSync(path, seconds, seconds);
    return true;
  } catch {
    return false;
  }
}

/** `id` → when it was last seen (ms since the epoch). Unreadable entries are skipped, never fatal. */
export function readSeen(configDir: string): ReadonlyMap<string, number> {
  const dir = join(deviceDir(configDir), SEEN_DIR);
  const seen = new Map<string, number>();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return seen;
  }
  for (const name of names) {
    if (!ID_RE.test(name)) {
      continue;
    }
    try {
      seen.set(name, statSync(join(dir, name)).mtimeMs);
    } catch {
      // Vanished between the readdir and the stat: not seen, that is all.
    }
  }
  return seen;
}

// ---------------------------------------------------------------------------
// legacy adoption (docs/feat/mobile-projects.md §3)
// ---------------------------------------------------------------------------

/** Which project adopted a legacy device, as far as this build can tell. */
export type Adoption =
  /** No project has adopted it yet: the first one to complete a handshake will. */
  | { readonly kind: "none" }
  | { readonly kind: "bound"; readonly project: DeviceProjectRef; readonly at: number }
  /** A file is there and this build cannot read it: "bound elsewhere" (deny, F16), never rewritten. */
  | { readonly kind: "unreadable" };

const adoptionPath = (configDir: string, id: string) =>
  join(deviceDir(configDir), ADOPTED_DIR, `${id}.json`);

function parseAdoption(read: JsonRead): Adoption {
  if (read.kind === "absent") {
    return { kind: "none" };
  }
  if (read.kind !== "value" || !isObject(read.value)) {
    return { kind: "unreadable" };
  }
  const project = readProjectRef(read.value.project);
  if (read.value.v !== DEVICE_STORE_VERSION || project === undefined || !isStamp(read.value.at)) {
    return { kind: "unreadable" };
  }
  return { kind: "bound", project, at: read.value.at };
}

/** `adopted/<id>.json`, read. A pure read (it backs `authorize`, which must stay side-effect free). */
export function readAdoption(configDir: string, id: string): Adoption {
  if (!ID_RE.test(id)) {
    return { kind: "unreadable" };
  }
  return parseAdoption(readJson(adoptionPath(configDir, id)));
}

/** Every adoption file present, by device id (a pure read; `none` is never listed). */
export function readAdoptions(configDir: string): ReadonlyMap<string, Adoption> {
  const dir = join(deviceDir(configDir), ADOPTED_DIR);
  const out = new Map<string, Adoption>();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const match = /^([0-9a-f]{16})\.json$/.exec(name);
    if (match?.[1] === undefined) {
      continue;
    }
    const adoption = parseAdoption(readJson(join(dir, name)));
    if (adoption.kind !== "none") {
      out.set(match[1], adoption);
    }
  }
  return out;
}

export type AdoptResult =
  | { readonly ok: true; readonly created: boolean }
  /** Another project holds it (or its file is unreadable, F16): this serve must not admit it. */
  | { readonly ok: false; readonly reason: "elsewhere"; readonly project?: DeviceProjectRef }
  /** The record could not be written: fail closed (the device is not admitted here). */
  | { readonly ok: false; readonly reason: "store_failed" };

/**
 * Bind legacy device `id` to `project` — ONCE for the whole computer. The file is
 * written to a temp name and `link`ed into place, so it is created exclusively
 * (`EEXIST` = another project, or this one on a second socket, got there first)
 * AND never visible half-written: a concurrent reader sees no file or the whole
 * record. Called on the RESOLVE of a handshake, never from `authorize` (P1).
 */
export function adoptLegacy(
  configDir: string,
  id: string,
  project: DeviceProjectRef,
  now: number = Date.now(),
): AdoptResult {
  if (!ID_RE.test(id) || readProjectRef(project) === undefined) {
    return { ok: false, reason: "store_failed" };
  }
  const dir = join(deviceDir(configDir), ADOPTED_DIR);
  const path = adoptionPath(configDir, id);
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      tmp,
      JSON.stringify({
        v: DEVICE_STORE_VERSION,
        project: { key: project.key, cwd: project.cwd },
        at: now,
      }),
      { mode: 0o600 },
    );
    linkSync(tmp, path);
    return { ok: true, created: true };
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") {
      return { ok: false, reason: "store_failed" };
    }
  } finally {
    rmSync(tmp, { force: true });
  }
  const held = readAdoption(configDir, id);
  if (held.kind === "bound" && held.project.key === project.key) {
    return { ok: true, created: false };
  }
  return held.kind === "bound"
    ? { ok: false, reason: "elsewhere", project: held.project }
    : { ok: false, reason: "elsewhere" };
}

/** Remove every adoption record (`devices reset`, F15: the registry they bound is gone). */
export function clearAdoptions(configDir: string): void {
  rmSync(join(deviceDir(configDir), ADOPTED_DIR), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// pairing windows
// ---------------------------------------------------------------------------

/** One `pair` in progress: the code's digest, an expiry and the owning pid. */
export interface PairingSession {
  readonly sid: string;
  readonly codeHash: string;
  readonly expiresAt: number;
  readonly pid: number;
  /**
   * The project this window pairs with (v2, docs/feat/mobile-projects.md §1):
   * only THAT project's `serve` admits a stranger on it, claims it, or answers
   * it — every lookup below takes the reader's project key and ignores others.
   */
  readonly project: DeviceProjectRef;
}

/** What a phone claimed for a window (written exclusively: one claim per window). */
export interface PairingClaim {
  readonly publicKey: Uint8Array;
  /** The device's ML-DSA-65 fingerprint, from the channel (O6). */
  readonly pqId: Uint8Array;
  readonly name: string;
  /** The compare code both screens show. */
  readonly sas: string;
  readonly at: number;
}

const sessionPath = (configDir: string, sid: string) =>
  join(deviceDir(configDir), PAIRING_DIR, `${sid}.json`);
const claimPath = (configDir: string, sid: string) =>
  join(deviceDir(configDir), PAIRING_DIR, `${sid}.claim.json`);
const decisionPath = (configDir: string, sid: string) =>
  join(deviceDir(configDir), PAIRING_DIR, `${sid}.decision.json`);

function pairingDirOf(configDir: string): string {
  return join(deviceDir(configDir), PAIRING_DIR);
}

/** Fresh 16-byte hex id (the window's name on disk). */
function newSid(random: Random): string {
  const bytes = random(16);
  return Buffer.from(bytes).toString("hex");
}

export type OpenPairingResult =
  | { readonly ok: true; readonly session: PairingSession }
  | DeviceStoreFailure;

/**
 * Open a pairing window for `code` (only its digest reaches the disk) and sweep
 * whatever a killed `pair` left behind (F2). `pid` is the process that will
 * answer the human's `[y/N]`.
 */
export function openPairing(
  configDir: string,
  options: {
    readonly code: string;
    /** The project the window pairs with (the folder `pair` targets). */
    readonly project: DeviceProjectRef;
    readonly now?: number;
    readonly ttlMs?: number;
    readonly pid?: number;
    readonly random?: Random;
  },
): OpenPairingResult {
  const dir = pairingDirOf(configDir);
  if (readProjectRef(options.project) === undefined) {
    return failure(dir, "the project is malformed");
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    return failure(dir, (error as Error).message);
  }
  const now = options.now ?? Date.now();
  sweepPairings(configDir, { now });
  const session: PairingSession = {
    sid: newSid(options.random ?? systemRandom),
    codeHash: pairingCodeHash(options.code),
    expiresAt: now + (options.ttlMs ?? PAIRING_TTL_MS),
    pid: options.pid ?? process.pid,
    project: { key: options.project.key, cwd: options.project.cwd },
  };
  const path = sessionPath(configDir, session.sid);
  try {
    writeAtomic(path, JSON.stringify({ v: PAIRING_SESSION_VERSION, ...session }));
  } catch (error) {
    return failure(path, (error as Error).message);
  }
  return { ok: true, session };
}

/** Parse one `pairing/<sid>.json`; `undefined` if it is not one (an unknown version included). */
function readSession(value: unknown): PairingSession | undefined {
  if (!isObject(value) || value.v !== PAIRING_SESSION_VERSION) {
    return undefined;
  }
  const project = readProjectRef(value.project);
  if (project === undefined) {
    return undefined;
  }
  if (typeof value.sid !== "string" || !SID_RE.test(value.sid)) {
    return undefined;
  }
  if (typeof value.codeHash !== "string" || !CODE_HASH_RE.test(value.codeHash)) {
    return undefined;
  }
  if (!isStamp(value.expiresAt) || !isStamp(value.pid)) {
    return undefined;
  }
  return {
    sid: value.sid,
    codeHash: value.codeHash,
    expiresAt: value.expiresAt,
    pid: value.pid,
    project,
  };
}

/** Every well-formed window on disk (a malformed one is ignored: it can only deny). */
function listSessions(configDir: string): PairingSession[] {
  const dir = pairingDirOf(configDir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const sessions: PairingSession[] = [];
  for (const name of names) {
    const session = readSessionFile(join(dir, name), name);
    if (session !== undefined) {
      sessions.push(session);
    }
  }
  return sessions;
}

/** One file of the pairing dir, if it is a window (`<sid>.json` — never a claim or a decision). */
function readSessionFile(path: string, name: string): PairingSession | undefined {
  const read = readJson(path);
  if (read.kind !== "value") {
    return undefined;
  }
  const session = readSession(read.value);
  // The filename must agree with the record: a copied file is not a window.
  return session !== undefined && name === `${session.sid}.json` ? session : undefined;
}

/** Constant-time digest comparison: a code is a secret for the 5 minutes it lives. */
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface LiveClock {
  readonly now?: number;
  /** Injectable for tests: a pid is "alive" if `kill(pid, 0)` succeeds. */
  readonly alive?: (pid: number) => boolean;
}

/**
 * The window `code` names, if it is still usable: unexpired, its owner alive and
 * the digest equal. A FRESH read (never the daemon's poll snapshot): a phone
 * that scans in the first second must not be refused, and a deny is terminal
 * for the client. Expired and dead-pid windows are swept as they are found.
 */
export function findPairing(
  configDir: string,
  options: { readonly code: string; readonly project: string } & LiveClock,
): PairingSession | undefined {
  const wanted = pairingCodeHash(options.code);
  const now = options.now ?? Date.now();
  const alive = options.alive ?? processAlive;
  for (const session of listSessions(configDir)) {
    // Another project's window is not one this serve can see (F12): a code
    // shown for `~/tentacle` is `invalid_code` on `~/assistant`, no oracle.
    if (session.project.key !== options.project || !sameHash(session.codeHash, wanted)) {
      continue;
    }
    if (session.expiresAt <= now || !alive(session.pid)) {
      closePairing(configDir, session.sid);
      continue;
    }
    return session;
  }
  return undefined;
}

/**
 * Is there ANY usable pairing window right now? A PURE READ: it never sweeps,
 * never closes a file and never throws (a malformed code or a bad record is
 * ignored, which can only deny). This is what backs `authorize`
 * (`device-authority.ts`), which `findPairing` may NOT: that one sweeps dead
 * windows as it goes and throws on a malformed code, and `authorize` runs on
 * every replayed Noise message 1, so it must stay side-effect free (P2).
 */
export function hasLivePairing(
  configDir: string,
  options: LiveClock & {
    /** The reader's project key: only a window OF THIS PROJECT counts (§2). */
    readonly project: string;
  },
): PairingSession | undefined {
  const now = options.now ?? Date.now();
  const alive = options.alive ?? processAlive;
  for (const session of listSessions(configDir)) {
    if (session.project.key === options.project && session.expiresAt > now && alive(session.pid)) {
      return session;
    }
  }
  return undefined;
}

export type ClaimResult =
  | { readonly ok: true; readonly claim: PairingClaim }
  | { readonly ok: false; readonly reason: "used" | "gone" | "no_identity" | "store_failed" };

/**
 * Claim a window for `deviceKey` — ONCE, for the whole computer (F5): the file
 * is created with `wx`, so the loser of a race (two `serve` daemons, a replayed
 * request) gets `used` and no second entry can ever appear. The key is the
 * channel's authenticated `remoteStatic`, never a parameter (F18); the SAS is
 * computed from it and the computer's own key, and shown to the human BEFORE
 * anything is written into the registry.
 */
export function claimPairing(
  configDir: string,
  options: {
    readonly sid: string;
    readonly deviceKey: Uint8Array;
    /** The device's ML-DSA-65 fingerprint, the channel's `remotePqId`. */
    readonly devicePqId: Uint8Array;
    /**
     * THIS computer's fingerprint, `pqIdOf(sigPublicKey(identity.pqSeed))` — the
     * caller derives it (async) from the very seed its channel signed with.
     */
    readonly computerPqId: Uint8Array;
    readonly name: string;
    /** The claimer's project key: a window of another project is `gone` (F12). */
    readonly project: string;
  } & LiveClock,
): ClaimResult {
  if (
    !SID_RE.test(options.sid) ||
    options.deviceKey.length !== KEY_BYTES ||
    options.devicePqId.length !== KEY_BYTES ||
    options.computerPqId.length !== KEY_BYTES ||
    !isPairingName(options.name)
  ) {
    return { ok: false, reason: "gone" };
  }
  const session = listSessions(configDir).find((s) => s.sid === options.sid);
  const alive = options.alive ?? processAlive;
  const now = options.now ?? Date.now();
  if (
    session === undefined ||
    session.project.key !== options.project ||
    session.expiresAt <= now ||
    !alive(session.pid)
  ) {
    return { ok: false, reason: "gone" };
  }
  const identity = readIdentity(configDir);
  if (!identity.ok) {
    return { ok: false, reason: "no_identity" };
  }
  const claim: PairingClaim = {
    publicKey: options.deviceKey,
    pqId: options.devicePqId,
    name: options.name,
    sas: pairingSas(
      identity.identity.publicKey,
      options.computerPqId,
      options.deviceKey,
      options.devicePqId,
    ),
    at: now,
  };
  try {
    mkdirSync(pairingDirOf(configDir), { recursive: true, mode: 0o700 });
    writeFileSync(
      claimPath(configDir, options.sid),
      JSON.stringify({
        ...claim,
        publicKey: encodeBase64Url(claim.publicKey),
        pqId: encodeBase64Url(claim.pqId),
      }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") {
      return { ok: false, reason: "used" };
    }
    return { ok: false, reason: "store_failed" };
  }
  return { ok: true, claim };
}

/** What a phone claimed for `sid`, if anything yet. */
export function readClaim(configDir: string, sid: string): PairingClaim | undefined {
  if (!SID_RE.test(sid)) {
    return undefined;
  }
  const read = readJson(claimPath(configDir, sid));
  if (read.kind !== "value" || !isObject(read.value)) {
    return undefined;
  }
  const publicKey = readKey(read.value.publicKey);
  const pqId = readKey(read.value.pqId);
  const { name, sas, at } = read.value;
  if (
    publicKey === undefined ||
    pqId === undefined ||
    typeof name !== "string" ||
    !isPairingName(name)
  ) {
    return undefined;
  }
  if (typeof sas !== "string" || !/^\d{6}$/.test(sas) || !isStamp(at)) {
    return undefined;
  }
  return { publicKey, pqId, name, sas, at };
}

/** The human's answer, written by `pair` after the registry (F3 ordering). */
export function writePairingDecision(
  configDir: string,
  sid: string,
  accepted: boolean,
): DeviceStoreFailure | { readonly ok: true } {
  if (!SID_RE.test(sid)) {
    return failure(pairingDirOf(configDir), "not a pairing session id");
  }
  const path = decisionPath(configDir, sid);
  try {
    writeAtomic(path, JSON.stringify({ v: DEVICE_STORE_VERSION, accepted }));
  } catch (error) {
    return failure(path, (error as Error).message);
  }
  return { ok: true };
}

/** `true`/`false` once the human answered; `undefined` while the answer is pending. */
export function readPairingDecision(configDir: string, sid: string): boolean | undefined {
  if (!SID_RE.test(sid)) {
    return undefined;
  }
  const read = readJson(decisionPath(configDir, sid));
  if (read.kind !== "value" || !isObject(read.value)) {
    return undefined;
  }
  if (read.value.v !== DEVICE_STORE_VERSION || typeof read.value.accepted !== "boolean") {
    return undefined;
  }
  return read.value.accepted;
}

/** Remove a window and everything written for it (`pair`'s exit handler, and the sweep). */
export function closePairing(configDir: string, sid: string): void {
  if (!SID_RE.test(sid)) {
    return;
  }
  for (const path of [
    sessionPath(configDir, sid),
    claimPath(configDir, sid),
    decisionPath(configDir, sid),
  ]) {
    rmSync(path, { force: true });
  }
}

/**
 * Remove windows that can never be used again: expired, or owned by a dead
 * `pair` (F2). Returns how many windows were closed.
 */
export function sweepPairings(configDir: string, options: LiveClock = {}): number {
  const now = options.now ?? Date.now();
  const alive = options.alive ?? processAlive;
  let closed = 0;
  for (const session of listSessions(configDir)) {
    if (session.expiresAt <= now || !alive(session.pid)) {
      closePairing(configDir, session.sid);
      closed++;
    }
  }
  return closed;
}

// ---------------------------------------------------------------------------
// daemon records (`<configDir>/daemons/<pid>.json`)
// ---------------------------------------------------------------------------

/**
 * One running `serve`: where it listens, so `pair` can put reachable addresses
 * in the QR (9d) and task 10 can find its siblings. Written at listen, removed
 * at stop and by the process's `exit` listener; a record left by a death nobody
 * can catch (SIGKILL, power loss) is ignored by `readDaemonRecords` and removed
 * by `sweepDeadDaemonRecords` (docs/fix/daemon-records-stale.md).
 */
export interface DaemonRecord {
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  readonly cwd: string;
  readonly startedAt: number;
  /**
   * The daemon's own public URLs — a tailnet name, a tunnel, its own domain
   * (`serve --address`, docs/feat/sibling-discovery.md owner Q3): addresses its
   * bind cannot show. Optional so an older writer's record still reads; each
   * value is a `ws(s)://…/e2e` URL (`isPairingAddress`), bounded and deduped.
   */
  readonly addresses?: readonly string[];
  /**
   * This serve's public id (= its project's relay id, docs/feat/mobile-projects.md
   * §5): its direct addresses are `ws(s)://host:port/s/<serveId>/e2e`, so a port
   * another project's serve now holds answers 404, never a Noise deny. Optional
   * (additive): an older record has none and keeps the bare `/e2e`.
   */
  readonly serveId?: string;
}

export const DAEMON_RECORD_VERSION = 1;
/** A serve id: the relay id's base64url shape (bounded; it goes into a URL path). */
export const SERVE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function daemonsDir(configDir: string): string {
  return join(configDir, DAEMONS_DIR);
}

export function writeDaemonRecord(
  configDir: string,
  record: DaemonRecord,
): DeviceStoreFailure | { readonly ok: true } {
  const dir = daemonsDir(configDir);
  const path = join(dir, `${record.pid}.json`);
  // Kept in the record only when there is something to keep: a record with no
  // `--address` must stay byte-identical to an older build's (`JSON.stringify`
  // drops an `undefined` member).
  const addresses = recordAddresses(record.addresses);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeAtomic(
      path,
      JSON.stringify({
        v: DAEMON_RECORD_VERSION,
        ...record,
        addresses: addresses.length > 0 ? addresses : undefined,
        serveId:
          record.serveId !== undefined && SERVE_ID_RE.test(record.serveId)
            ? record.serveId
            : undefined,
      }),
    );
  } catch (error) {
    return failure(path, (error as Error).message);
  }
  return { ok: true };
}

/**
 * The subset of `addresses` this store keeps: valid pairing addresses, deduped,
 * capped. Invalid values are DROPPED, not refused with the whole record — a
 * hand-edited record must not make its daemon invisible to discovery (`serve`
 * validates the flag before it gets here, so a drop is not the normal path).
 */
function recordAddresses(addresses: readonly string[] | undefined): string[] {
  if (addresses === undefined) {
    return [];
  }
  return [...new Set(addresses.filter(isPairingAddress))].slice(0, MAX_PAIRING_ADDRESSES);
}

export function removeDaemonRecord(configDir: string, pid: number = process.pid): void {
  rmSync(join(daemonsDir(configDir), `${pid}.json`), { force: true });
}

/**
 * Every LIVE daemon's record (dead pids skipped, malformed files ignored), in a
 * DEFINED order — oldest listener first, ties by pid: `readdir` order is not
 * specified, and `pair` puts these addresses in a QR where the order is what a
 * phone tries first.
 *
 * `freshWithinMs` adds the HEARTBEAT signal beside the pid (owner Q5,
 * docs/feat/sibling-discovery.md): a record whose mtime is older than that is
 * skipped. The pid alone cannot tell a live `serve` from a crashed one whose
 * pid a stranger now holds (Repro 3). Absent = the pid is the whole signal, as
 * before 10 (`pair` keeps that, so a stale-but-real daemon is not lost from a
 * QR). `now` pins the clock (tests; the driver also uses it to skip freshness
 * on the poll after a suspend).
 */
export function readDaemonRecords(
  configDir: string,
  options: {
    readonly alive?: (pid: number) => boolean;
    readonly freshWithinMs?: number;
    readonly now?: number;
  } = {},
): DaemonRecord[] {
  return scanDaemonRecords(configDir, options, () => {});
}

/**
 * One record file that was NOT used because it could not be read (or was written
 * by a version this build does not know). `path` and `reason` are for a message:
 * the file is never rewritten or deleted by a reader (docs/feat/tentacle-ps.md
 * OD6 — refused loudly, left untouched).
 */
export interface DaemonRecordProblem {
  readonly path: string;
  readonly reason: string;
}

/** `readDaemonRecordsReport`'s answer: the records, plus what could not be read. */
export interface DaemonRecordsReport {
  readonly records: readonly DaemonRecord[];
  readonly problems: readonly DaemonRecordProblem[];
}

/** The scan both readers share; `onProblem` is what tells them apart. */
function scanDaemonRecords(
  configDir: string,
  options: {
    readonly alive?: (pid: number) => boolean;
    readonly freshWithinMs?: number;
    readonly now?: number;
  },
  onProblem: (problem: DaemonRecordProblem) => void,
): DaemonRecord[] {
  const alive = options.alive ?? processAlive;
  const now = options.now ?? Date.now();
  const dir = daemonsDir(configDir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const records: DaemonRecord[] = [];
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name);
    if (match === null) {
      continue;
    }
    const pid = Number(match[1]);
    if (!alive(pid)) {
      continue;
    }
    const path = join(dir, name);
    if (options.freshWithinMs !== undefined && !fresh(path, now, options.freshWithinMs)) {
      continue;
    }
    const parsed = parseDaemonRecord(path, pid);
    if (parsed === undefined) {
      continue;
    }
    if ("record" in parsed) {
      records.push(parsed.record);
    } else {
      onProblem({ path, reason: parsed.reason });
    }
  }
  return records.sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid);
}

/**
 * Like `readDaemonRecords`, but ALSO says which live daemon's record was not
 * used and why (`ps` shows a broken record rather than hiding a daemon,
 * docs/feat/tentacle-ps.md OD6). A file that vanished between the scan and the
 * read is not a problem: `serve`'s stop removes it, which is normal.
 */
export function readDaemonRecordsReport(
  configDir: string,
  options: {
    readonly alive?: (pid: number) => boolean;
    readonly freshWithinMs?: number;
    readonly now?: number;
  } = {},
): DaemonRecordsReport {
  const problems: DaemonRecordProblem[] = [];
  const records = scanDaemonRecords(configDir, options, (problem) => problems.push(problem));
  return { records, problems };
}

/** The record in `path` if it is a v1 record of `pid`; else why it is not. */
type ParsedRecord = { readonly record: DaemonRecord } | { readonly reason: string };

function parseDaemonRecord(path: string, pid: number): ParsedRecord | undefined {
  const read = readJson(path);
  if (read.kind === "absent") {
    return undefined;
  }
  if (read.kind === "unreadable") {
    return { reason: read.failure.reason };
  }
  if (!isObject(read.value)) {
    return { reason: "not an object" };
  }
  const value = read.value;
  if (value.v !== DAEMON_RECORD_VERSION) {
    return { reason: `unknown version ${String(value.v)}` };
  }
  if (
    value.pid !== pid ||
    typeof value.host !== "string" ||
    typeof value.port !== "number" ||
    !Number.isInteger(value.port) ||
    typeof value.tls !== "boolean" ||
    typeof value.cwd !== "string" ||
    !isStamp(value.startedAt)
  ) {
    return { reason: `not a daemon record of pid ${pid}` };
  }
  const addresses = recordAddresses(
    Array.isArray(value.addresses) ? value.addresses.filter((a) => typeof a === "string") : [],
  );
  return {
    record: {
      pid,
      host: value.host,
      port: value.port,
      tls: value.tls,
      cwd: value.cwd,
      startedAt: value.startedAt,
      ...(addresses.length > 0 ? { addresses } : {}),
      // A planted junk id is dropped (bare `/e2e`), never refused with the record.
      ...(typeof value.serveId === "string" && SERVE_ID_RE.test(value.serveId)
        ? { serveId: value.serveId }
        : {}),
    },
  };
}

/** Is `path`'s mtime within `withinMs` of `now`? An unreadable file is NOT fresh (it is skipped). */
function fresh(path: string, now: number, withinMs: number): boolean {
  try {
    const { mtimeMs } = statSync(path);
    return now - mtimeMs <= withinMs;
  } catch {
    return false;
  }
}

/**
 * The HEARTBEAT: mark this daemon's record alive now (`serve` calls it every
 * `heartbeatMs`, docs/feat/sibling-discovery.md). `false` when the record is
 * gone — a touch never CREATES one, so a heartbeat racing the stop cannot
 * resurrect a removed record; the discovery driver rewrites it only while it is
 * running (docs/fix/daemon-records-stale.md D4). Utimensat on the path, not a
 * rewrite: the record's bytes do not change, so a concurrent reader sees no
 * half-file and `pair`'s addresses stay put.
 */
export function touchDaemonRecord(configDir: string, pid: number = process.pid): boolean {
  const path = join(daemonsDir(configDir), `${pid}.json`);
  try {
    const now = new Date();
    utimesSync(path, now, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * How much later than its record's `startedAt` a pid's holder must have started
 * to count as a stranger: covers `ps`'s whole seconds and small clock steps.
 */
export const REUSE_TOLERANCE_MS = 60_000;

/**
 * Remove the records of daemons that are provably GONE; every reader runs it.
 * Gone means a dead pid (F1) or, with `freshWithinMs`, a REUSED one: the record
 * is not fresh AND the pid's holder started more than `REUSE_TOLERANCE_MS` after
 * the record was written, so it cannot be its writer. A live-but-stale record
 * without that proof is NOT touched — it may be a sibling whose heartbeat is
 * late (a suspended host, a busy process), and deleting it would drop a real
 * daemon from the phone's list (F2/F3). Returns how many were removed.
 */
export function sweepDeadDaemonRecords(
  configDir: string,
  options: {
    readonly alive?: (pid: number) => boolean;
    readonly freshWithinMs?: number;
    readonly now?: number;
    readonly startedAtOf?: (pid: number) => number | undefined;
  } = {},
): number {
  const alive = options.alive ?? processAlive;
  const now = options.now ?? Date.now();
  // The real clock, never `now`: `ps` measures elapsed time against it.
  const startedAtOf = options.startedAtOf ?? ((pid: number) => processStartedAt(pid));
  const dir = daemonsDir(configDir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name);
    if (match === null) {
      continue;
    }
    const pid = Number(match[1]);
    const path = join(dir, name);
    if (alive(pid)) {
      const { freshWithinMs } = options;
      if (
        freshWithinMs === undefined ||
        !pidReused(path, pid, { now, freshWithinMs, startedAtOf })
      ) {
        continue;
      }
    }
    try {
      rmSync(path, { force: true });
      removed++;
    } catch {
      // Someone else's directory, or it went away first: next poll.
    }
  }
  return removed;
}

/**
 * Is `path` a stale record whose LIVE pid belongs to someone else? Anything
 * unknown is `false` (keep). The last step re-stats the file: a new serve with
 * that pid may have written or touched it while `ps` ran, and the caller's
 * `rm` follows at once.
 */
function pidReused(
  path: string,
  pid: number,
  check: {
    readonly now: number;
    readonly freshWithinMs: number;
    readonly startedAtOf: (pid: number) => number | undefined;
  },
): boolean {
  try {
    const before = statSync(path);
    if (check.now - before.mtimeMs <= check.freshWithinMs) {
      return false;
    }
    const parsed = parseDaemonRecord(path, pid);
    if (parsed === undefined || !("record" in parsed)) {
      return false;
    }
    const record = parsed.record;
    const started = check.startedAtOf(pid);
    if (started === undefined || started <= record.startedAt + REUSE_TOLERANCE_MS) {
      return false;
    }
    const after = statSync(path);
    return after.mtimeMs === before.mtimeMs && after.ino === before.ino;
  } catch {
    return false;
  }
}
