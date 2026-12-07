/**
 * docs/feat/mobile-notifications.md Design 6 / slice N4: the THIN adapter that
 * keeps `tentacle.push.directory` (and its seen-answers sibling) in the SHARED
 * Keychain access group, next to this phone's push key (`push-key.ts`).
 *
 * It is thin on purpose (AGENTS §7: logic in pure modules, an adapter only
 * binds): every rule — the allowlist that keeps `deviceKey` out, the version
 * refusal, the 24 h key retention — lives in `push-directory.ts` and is tested
 * without a phone. What is HERE is the two things that need the device:
 *  - the access group (part of an item's KEY on iOS, so it must be on every
 *    call: `secure-kv.ts`'s `pushKeychain` is that one adapter);
 *  - the app's own truth (the computer store + the push key + the rotation
 *    record), read and written in the right order.
 *
 * The rewrite triggers are Design 6's: a computer-store change (pair, re-pair,
 * remove — `computer-memory.ts` is where the app already reacts to a replaced
 * record) and a push-key rotation.
 */
import { decodeBase64Url } from "@tentacle/protocol";
import { pushKeyId } from "@tentacle/transport/push";
import type { ComputerEntry, ComputerStore, PairedComputer } from "./computer-store.ts";
import { PUSH_ACCESS_GROUP } from "./push-access-group.ts";
import {
  type DirectoryKey,
  type DirectoryStore,
  type PushDirectory,
  deriveDirectory,
  readDirectory,
  writeDirectory,
} from "./push-directory.ts";
import { ensurePushKeypair } from "./push-key.ts";
import type { PushKeyStore, PushKeypair } from "./push-key.ts";
import { deletePushPsk, parsePushPsk, pushPskItem } from "./push-psk.ts";

/** The shared group of the notification items: the SEPARATE `...push` group, TEAMID-prefixed. */
export const PUSH_DIRECTORY_ACCESS_GROUP = PUSH_ACCESS_GROUP;

/**
 * A `DirectoryStore` over a shared-group Keychain. Pure: the Keychain surface and
 * the accessibility class are INJECTED (`secure-kv.ts` holds the one native
 * adapter), so this file is testable and keeps a single place that can drop an
 * iOS security option.
 */
export function directoryStore(
  store: PushKeyStore,
  keychainAccessible: number,
  accessGroup: string = PUSH_DIRECTORY_ACCESS_GROUP,
): DirectoryStore {
  return {
    get: (key) => store.get(key, { accessGroup }),
    set: (key, value) => store.set(key, value, { keychainAccessible, accessGroup }),
  };
}

/** What a rewrite came to: `written`, or `version` (a newer build's item, left untouched). */
export type DirectoryRewrite = "written" | "version";

/**
 * Rebuild the directory from the app's truth and store it. Called on every
 * computer-store change and on a push-key rotation; cheap enough to be
 * unconditional (a few hundred bytes, one Keychain write).
 *
 * A refused version is RETURNED, never thrown: the caller shows "notifications
 * need the newest app" and the item keeps the newer build's bytes (AGENTS §7).
 */
export async function rewritePushDirectory(deps: {
  readonly store: ComputerStore;
  /** The shared-group Keychain, injected (`directoryStore(...)` from the app's adapter). */
  readonly directory: DirectoryStore;
  /** The push-key Keychain (the shared group again). */
  readonly keys: PushKeyStore;
  /** `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, injected (never a native import here). */
  readonly keychainAccessible: number;
  readonly random: (length: number) => Uint8Array;
  readonly now?: number;
}): Promise<DirectoryRewrite> {
  const now = deps.now ?? Date.now();
  const computers = await deps.store.list();
  // A computer whose item is unreadable (F-K2) has no pinned key to give: it is
  // absent from the directory, so nothing can be authenticated as it.
  const paired = computers.filter(
    (entry): entry is Extract<ComputerEntry, { state: "paired" }> => entry.state === "paired",
  );
  const keypair: PushKeypair = await ensurePushKeypair({
    store: deps.keys,
    random: deps.random,
    keychainAccessible: deps.keychainAccessible,
  });
  // The retained keys are the ones already in the item that are NOT the current
  // one: the previous build's rotation record, kept until its 24 h is up (F8).
  const existing = await readDirectory(deps.directory);
  const retained: DirectoryKey[] = (existing?.keys ?? []).filter(
    (key) => key.priv !== keypair.privateKey,
  );
  const derived = deriveDirectory({
    computers: paired.map((entry) => publicHalf(entry.computer)),
    keys: [currentKey(keypair, retained, now), ...retained],
    kidOf: pushKeyId,
    decodeKey: decodeBase64Url,
    now,
  });
  const written = await writeDirectory(deps.directory, derived);
  if (written === "written") {
    await deleteUnusedPsks(existing, derived, deps);
  }
  return written;
}

/**
 * Delete the secret of every computer that just LEFT the directory
 * (docs/feat/push-psk.md Design 10). Each one is checked against the store a
 * second time in its own turn, so a computer paired again meanwhile keeps it.
 */
async function deleteUnusedPsks(
  before: PushDirectory | undefined,
  after: PushDirectory,
  deps: { readonly store: ComputerStore; readonly keys: PushKeyStore },
): Promise<void> {
  const kept = new Set(after.peers.map((peer) => peer.kid));
  const left = new Set((before?.peers ?? []).map((peer) => peer.kid));
  const results = await Promise.allSettled(
    [...left]
      .filter((kid) => !kept.has(kid))
      .map((kid) =>
        deletePushPsk(kid, { store: deps.keys }, async () => {
          const kids = await storedKids(deps.store);
          return kids !== undefined && !kids.has(kid);
        }),
      ),
  );
  for (const result of results) {
    if (result.status === "rejected") {
      throw result.reason;
    }
  }
}

/**
 * The key ids of every stored computer, or `undefined` when one record cannot be
 * read: an unreadable record is not a removed one, and any secret may be its own.
 */
async function storedKids(store: ComputerStore): Promise<ReadonlySet<string> | undefined> {
  const kids = new Set<string>();
  for (const entry of await store.list()) {
    const key = entry.state === "paired" ? decodeBase64Url(entry.computer.computerKey) : undefined;
    if (key === undefined) {
      return undefined;
    }
    kids.add(pushKeyId(key));
  }
  return kids;
}

/** A stored computer's PUBLIC half only — `deviceKey` is not read, so it cannot be written. */
function publicHalf(computer: PairedComputer): {
  id: string;
  name: string;
  computerKey: string;
} {
  return { id: computer.id, name: computer.name, computerKey: computer.computerKey };
}

/** The current key, keeping its original `createdAt` when the item already knew it. */
function currentKey(
  keypair: { privateKey: string; publicKey: string },
  retained: readonly DirectoryKey[],
  now: number,
): DirectoryKey {
  const known = retained.find((key) => key.priv === keypair.privateKey);
  return known ?? { priv: keypair.privateKey, pub: keypair.publicKey, createdAt: now };
}

/**
 * The key material and pinned computers an ANSWER needs (Design 3/4): the push
 * private keys (current, then ≤ 24 h retired → F8) and each paired computer's
 * pinned key and shared secret, read from the SAME shared items the extension
 * uses. A peer whose secret is missing or unreadable has no `psk`. `undefined`
 * keys mean "this phone has not written its directory yet": nothing can be
 * verified, so every action refuses `unverified` (which is the honest answer).
 */
export async function readAnswerMaterial(directory: DirectoryStore): Promise<{
  readonly pushKeys: readonly { privateKey: string }[];
  readonly peers: readonly { id: string; computerKey: string; psk?: string }[];
}> {
  const stored = await readDirectory(directory);
  if (!stored) {
    return { pushKeys: [], peers: [] };
  }
  const psks = new Map<string, string | undefined>();
  for (const { kid } of stored.peers) {
    if (!psks.has(kid)) {
      psks.set(kid, parsePushPsk(await directory.get(pushPskItem(kid)).catch(() => null)));
    }
  }
  return {
    pushKeys: stored.keys.map((key) => ({ privateKey: key.priv })),
    peers: stored.peers.map((peer) => {
      const psk = psks.get(peer.kid);
      return {
        id: peer.computerId,
        computerKey: peer.computerKey,
        ...(psk === undefined ? {} : { psk }),
      };
    }),
  };
}
