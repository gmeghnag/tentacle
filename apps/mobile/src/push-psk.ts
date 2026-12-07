/**
 * The secret this phone shares with ONE computer (docs/feat/push-psk.md Design
 * 6–8): 32 random bytes the computer mixes into every push and Live Activity it
 * seals, so a recorded push stays private even if X25519 is broken one day.
 *
 * The rules, each pinned by a test:
 *  - **one Keychain item per computer key id** (`kid`), in the group the
 *    Notification Service Extension shares. Never a field of the directory, which
 *    is rebuilt on every change.
 *  - **one queue per computer.** Two project links of one computer come up
 *    together; without the queue each would make its own secret and one of the
 *    two registrations would name a secret the phone no longer holds.
 *  - **saved before it is sent.** `assemblePushFacts` resolves only after the
 *    item was written AND read back, so the computer never seals with a secret
 *    the extension cannot read.
 *  - **a read error never replaces the secret** (the phone may just be locked).
 *    Only an absent or garbage item does, and an unknown `v` is left untouched.
 *
 * Pure: the Keychain and the randomness are injected.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { type PushEnvironment, decodeBase64Url, encodeBase64Url } from "@tentacle/protocol";
import { PUSH_PSK_BYTES, pushKeyId } from "@tentacle/transport/push";
import { PUSH_ACCESS_GROUP } from "./push-access-group.ts";
import type { PushKeyStore, PushRandom } from "./push-key.ts";

/** The item's name is this plus the kid. The extension's literal must match (`PushDirectory.swift`). */
export const PUSH_PSK_ITEM_PREFIX = "tentacle.push.psk.";

/** The record this build writes and reads. */
export const PUSH_PSK_VERSION = 1;

/** Domain separator of the fingerprint tag, so the tag is no other hash of the secret. */
export const PUSH_PSK_TAG_PREFIX = "tentacle-push-psk-tag/1";

/** As short as a key id: enough to notice a change, and it gives the secret away to no one. */
export const PUSH_PSK_TAG_LENGTH = 12;

export function pushPskItem(kid: string): string {
  return `${PUSH_PSK_ITEM_PREFIX}${kid}`;
}

export interface PushPskDeps {
  readonly store: PushKeyStore;
  readonly random: PushRandom;
  /** `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: the extension runs while the phone is locked. */
  readonly keychainAccessible: number;
  readonly accessGroup?: string;
}

/** Why the secret could not be made or kept. Never carries the value. */
export class PushPskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PushPskError";
  }
}

type ParsedPsk =
  | { readonly kind: "psk"; readonly psk: string }
  /** Absent, or bytes that are no record: nothing to preserve. */
  | { readonly kind: "none" }
  /** Another build's record: never overwritten. */
  | { readonly kind: "unknown-version" };

/** The 32 bytes of a canonical base64url secret, or `undefined`. */
function pskBytes(text: unknown): Uint8Array | undefined {
  if (typeof text !== "string") {
    return undefined;
  }
  const bytes = decodeBase64Url(text);
  // Re-encoding catches a non-canonical last character, which the wire refuses.
  return bytes !== undefined && bytes.length === PUSH_PSK_BYTES && encodeBase64Url(bytes) === text
    ? bytes
    : undefined;
}

function parsePsk(raw: string | null): ParsedPsk {
  if (raw === null) {
    return { kind: "none" };
  }
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return { kind: "none" };
  }
  if (typeof record !== "object" || record === null) {
    return { kind: "none" };
  }
  const { v, psk } = record as { v?: unknown; psk?: unknown };
  if (v !== undefined && v !== PUSH_PSK_VERSION) {
    return { kind: "unknown-version" };
  }
  return v === PUSH_PSK_VERSION && typeof psk === "string" && pskBytes(psk) !== undefined
    ? { kind: "psk", psk }
    : { kind: "none" };
}

/** The stored secret an OPENER may use (base64url), or `undefined`: a placeholder, never a guess. */
export function parsePushPsk(raw: string | null): string | undefined {
  const parsed = parsePsk(raw);
  return parsed.kind === "psk" ? parsed.psk : undefined;
}

/**
 * One chain per kid, for the whole app: creating and deleting the same item must
 * never interleave, whichever module asked.
 */
const queues = new Map<string, Promise<unknown>>();

function queued<T>(kid: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(kid) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(kid, settled);
  void settled.then(() => {
    if (queues.get(kid) === settled) {
      queues.delete(kid);
    }
  });
  return next;
}

/** This computer's secret (base64url), made and saved on first use. */
export function ensurePushPsk(kid: string, deps: PushPskDeps): Promise<string> {
  const accessGroup = deps.accessGroup ?? PUSH_ACCESS_GROUP;
  const item = pushPskItem(kid);
  return queued(kid, async () => {
    // A read that FAILS throws out of here: "could not read" is not "absent".
    const stored = parsePsk(await deps.store.get(item, { accessGroup }));
    if (stored.kind === "psk") {
      return stored.psk;
    }
    if (stored.kind === "unknown-version") {
      throw new PushPskError("the stored push secret was written by a newer build");
    }
    const bytes = deps.random(PUSH_PSK_BYTES);
    if (!(bytes instanceof Uint8Array) || bytes.length !== PUSH_PSK_BYTES) {
      throw new PushPskError("no randomness for a push secret");
    }
    const psk = encodeBase64Url(bytes);
    await deps.store.set(item, JSON.stringify({ v: PUSH_PSK_VERSION, psk }), {
      keychainAccessible: deps.keychainAccessible,
      accessGroup,
    });
    if (parsePushPsk(await deps.store.get(item, { accessGroup })) !== psk) {
      throw new PushPskError("the push secret did not read back");
    }
    return psk;
  });
}

/**
 * Delete one computer's secret, unless `stillUnused` says otherwise once this
 * kid's turn comes. The second look is what protects a computer paired again
 * while its removal was still being cleaned up.
 */
export function deletePushPsk(
  kid: string,
  deps: Pick<PushPskDeps, "store" | "accessGroup">,
  stillUnused: () => Promise<boolean>,
): Promise<void> {
  return queued(kid, async () => {
    if (await stillUnused()) {
      await deps.store.delete(pushPskItem(kid), {
        accessGroup: deps.accessGroup ?? PUSH_ACCESS_GROUP,
      });
    }
  });
}

/**
 * A short one-way tag of a secret, for the registration fingerprint: the
 * fingerprint is stored in the computer's own record, where the secret must not be.
 */
export function pushPskTag(psk: string): string {
  const prefix = new TextEncoder().encode(PUSH_PSK_TAG_PREFIX);
  const secret = pskBytes(psk);
  if (secret === undefined) {
    throw new PushPskError("a push secret must be 32 bytes");
  }
  const input = new Uint8Array(prefix.length + secret.length);
  input.set(prefix, 0);
  input.set(secret, prefix.length);
  return encodeBase64Url(sha256(input)).slice(0, PUSH_PSK_TAG_LENGTH);
}

/** What one registration sends, with the secret already SAVED (Design 7). */
export async function assemblePushFacts(
  base: { readonly token: string; readonly env: PushEnvironment; readonly key: string },
  computerKey: string,
  deps: PushPskDeps,
): Promise<{ token: string; env: PushEnvironment; key: string; psk: string }> {
  const publicKey = decodeBase64Url(computerKey);
  if (publicKey === undefined) {
    throw new PushPskError("the computer's key is unreadable");
  }
  return { ...base, psk: await ensurePushPsk(pushKeyId(publicKey), deps) };
}
