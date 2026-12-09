/**
 * Where the laptop keeps the device key of a paired computer
 * (docs/feat/connect-via-relay.md D2): the macOS Keychain, else a `0600` file
 * under `<configDir>/connect/keys/`. One fresh key per pairing, handled by the
 * record's random `id`.
 *
 * The secret is NEVER in an argv element (argv is visible in `ps`, AGENTS §7):
 * `security -i` reads the `add-generic-password` command on stdin, and a read
 * gets the secret back on stdout. A write is verified by reading it back, so a
 * `security` that stores nothing is a failed `put`, never a silent one.
 *
 * What the Keychain buys is limited: an item `security` created trusts
 * `/usr/bin/security`, so same-user malware reads it as it reads a `0600` file.
 * The key is encrypted at rest and stays out of backups of `<configDir>`.
 */
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type SecretDeps,
  defaultSecretDeps,
  readSecretFile,
  sealForWrite,
  verifyWritten,
} from "@tentacle/exec";
import { PAIRING_KEY_BYTES, decodeBase64Url, encodeBase64Url } from "@tentacle/protocol";
import { MLDSA_SEED_BYTES } from "@tentacle/transport/pq-native";
import {
  CONNECT_DIR,
  type ComputerRecord,
  type KeyStoreKind,
  RECORD_ID_RE,
  createPrivateFile,
  privateDir,
} from "./connect-store.ts";
import { type Voice, createVoice } from "./say.ts";

/**
 * The stored secret (docs/feat/pq-identity.md O7): this laptop's X25519 static
 * key (32 B) ‖ its ML-DSA-65 seed (32 B). One blob, one Keychain item, one file.
 */
export const CONNECT_KEY_BYTES = PAIRING_KEY_BYTES + MLDSA_SEED_BYTES;

/** The two halves of a stored blob (a wrong length is a caller bug: `decodeKey` checked it). */
export function splitConnectKey(blob: Uint8Array): {
  readonly staticKey: Uint8Array;
  readonly pqSeed: Uint8Array;
} {
  if (blob.length !== CONNECT_KEY_BYTES) {
    throw new Error(`a connect key is ${CONNECT_KEY_BYTES} bytes`);
  }
  return {
    staticKey: blob.slice(0, PAIRING_KEY_BYTES),
    pqSeed: blob.slice(PAIRING_KEY_BYTES),
  };
}

export function joinConnectKey(staticKey: Uint8Array, pqSeed: Uint8Array): Uint8Array {
  if (staticKey.length !== PAIRING_KEY_BYTES || pqSeed.length !== MLDSA_SEED_BYTES) {
    throw new Error("a connect key is an X25519 key and an ML-DSA-65 seed, 32 bytes each");
  }
  const blob = new Uint8Array(CONNECT_KEY_BYTES);
  blob.set(staticKey, 0);
  blob.set(pqSeed, PAIRING_KEY_BYTES);
  return blob;
}

export const KEYCHAIN_SERVICE = "tentacle.connect";
export const SECURITY_BIN = "/usr/bin/security";
/** `security`'s exit code for "no such item" (errSecItemNotFound). */
const ITEM_NOT_FOUND = 44;
/** A Keychain dialog nobody answers must not hang `connect` for ever. */
const SECURITY_TIMEOUT_MS = 60_000;

/** Runs one command; `stdin` is written to it and closed. Never rejects. */
export type CommandRun = (
  cmd: string,
  args: readonly string[],
  stdin?: string,
) => Promise<{ readonly code: number; readonly stdout: string }>;

export const spawnRun: CommandRun = async (cmd, args, stdin) => {
  try {
    const child = Bun.spawn([cmd, ...args], {
      stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "ignore",
      timeout: SECURITY_TIMEOUT_MS,
    });
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return { code, stdout };
  } catch {
    return { code: 127, stdout: "" };
  }
};

export interface KeyStore {
  /** `notice` receives a one-line warning (the file store's plain fallback on Windows). */
  put(id: string, key: Uint8Array, notice?: (line: string) => void): Promise<void>;
  /** `undefined` when there is no readable key under `id`. */
  get(id: string): Promise<Uint8Array | undefined>;
  /** A missing key is fine; a key that could not be removed throws. */
  remove(id: string): Promise<void>;
}

export interface KeyStores {
  /** Absent where there is no Keychain. */
  readonly keychain?: KeyStore;
  readonly file: KeyStore;
}

/** The id reaches a command line and a file path: hex only. */
function checkId(id: string): void {
  if (!RECORD_ID_RE.test(id)) {
    throw new Error("invalid key id");
  }
}

function decodeKey(encoded: string): Uint8Array | undefined {
  const key = decodeBase64Url(encoded.trim());
  // A 32-byte key is a pre-v4 (classical) one: unusable, as if absent.
  return key?.length === CONNECT_KEY_BYTES ? key : undefined;
}

export function keychainKeyStore(run: CommandRun): KeyStore {
  const item = (id: string): string[] => ["-s", KEYCHAIN_SERVICE, "-a", id];
  const get = async (id: string): Promise<Uint8Array | undefined> => {
    checkId(id);
    const found = await run(SECURITY_BIN, ["find-generic-password", ...item(id), "-w"]);
    return found.code === 0 ? decodeKey(found.stdout) : undefined;
  };
  const remove = async (id: string): Promise<void> => {
    checkId(id);
    const { code } = await run(SECURITY_BIN, ["delete-generic-password", ...item(id)]);
    if (code !== 0 && code !== ITEM_NOT_FOUND) {
      throw new Error(`the Keychain refused to remove the key (security exited ${code})`);
    }
  };
  return {
    get,
    remove,
    put: async (id, key) => {
      checkId(id);
      const secret = encodeBase64Url(key);
      const { code } = await run(
        SECURITY_BIN,
        ["-i"],
        `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${id} -w ${secret}\n`,
      );
      const stored = code === 0 ? await get(id) : undefined;
      if (stored === undefined || encodeBase64Url(stored) !== secret) {
        // Best effort: whatever did land must not stay behind.
        await remove(id).catch(() => {});
        throw new Error("the Keychain did not store the key");
      }
    },
  };
}

/**
 * The file store. On win32 the file holds a DPAPI envelope (the key never
 * touches the disk as plaintext, docs/feat/windows-secrets.md D3) and a legacy
 * plain file is sealed on `get`; `secrets` is injectable so tests run every
 * branch off Windows. A sealed file that cannot be opened is "no key" (the
 * record's load error follows) and is never replaced.
 */
export function fileKeyStore(
  configDir: string,
  secrets: SecretDeps = defaultSecretDeps(),
  voice: Voice = createVoice({ colour: false }),
): KeyStore {
  const PLAIN = voice;
  const path = (id: string): string => {
    checkId(id);
    return join(configDir, CONNECT_DIR, "keys", `${id}.key`);
  };
  return {
    put: async (id, key, notice) => {
      const file = path(id);
      privateDir(configDir, "keys");
      const text = `${encodeBase64Url(key)}\n`;
      const write = sealForWrite(file, text, secrets);
      createPrivateFile(file, write.content);
      if (!verifyWritten(file, text, write, secrets)) {
        try {
          unlinkSync(file);
        } catch {
          // already gone
        }
        throw new Error("the key file did not read back identical");
      }
      if (write.notice !== undefined) {
        notice?.(PLAIN.warning("attach.key_store", { what: write.notice }));
      }
    },
    get: async (id) => {
      const read = readSecretFile(path(id), secrets, (t) => decodeKey(t) !== undefined);
      return read.kind === "present" ? decodeKey(read.text) : undefined;
    },
    remove: async (id) => {
      try {
        unlinkSync(path(id));
      } catch (error) {
        if ((error as { code?: unknown }).code !== "ENOENT") {
          throw error;
        }
      }
    },
  };
}

export function defaultKeyStores(
  configDir: string,
  platform: string = process.platform,
  run: CommandRun = spawnRun,
  secrets?: SecretDeps,
  voice?: Voice,
): KeyStores {
  return {
    ...(platform === "darwin" ? { keychain: keychainKeyStore(run) } : {}),
    file: fileKeyStore(
      configDir,
      secrets ?? { ...defaultSecretDeps(), platform: platform as NodeJS.Platform },
      voice,
    ),
  };
}

/**
 * Store a new key: the Keychain where there is one, else — or when its write
 * fails — the file, said in ONE line. Returns the store the record must name.
 */
export async function storeKey(
  stores: KeyStores,
  id: string,
  key: Uint8Array,
  notice: (line: string) => void,
  voice: Voice = createVoice({ colour: false }),
): Promise<KeyStoreKind> {
  const PLAIN = voice;
  if (stores.keychain !== undefined) {
    try {
      await stores.keychain.put(id, key);
      return "keychain";
    } catch (error) {
      notice(
        PLAIN.warning("attach.key_store", {
          what: "Couldn't use the keychain · keeping the key in a 0600 file instead",
          why: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
  await stores.file.put(id, key, notice);
  return "file";
}

/** The record's key, from the store the record NAMES: never a silent fallback (F2). */
export async function loadKey(
  stores: KeyStores,
  record: Pick<ComputerRecord, "id" | "name" | "keyStore" | "deviceId">,
): Promise<Uint8Array> {
  const key = await stores[record.keyStore]?.get(record.id);
  if (key === undefined) {
    throw new Error(
      `key for '${record.name}' unavailable (${record.keyStore}) — pair again, then \`tentacle devices revoke ${record.deviceId}\` on the host`,
    );
  }
  return key;
}

/** Remove a key from the named store (no store of that kind = nothing to remove here). */
export async function dropKey(stores: KeyStores, kind: KeyStoreKind, id: string): Promise<void> {
  await stores[kind]?.remove(id);
}
