/**
 * What the app remembers about a computer BESIDES its stored record (fix round 1
 * finding 1, docs/feat/mobile-pairing-screen.md F-L1/Owner Q7).
 *
 * Two pieces of in-memory state are keyed by a computer id and outlive a screen:
 * its LIVE link (`link-registry.ts`) and its diagnosis (`link-diagnosis.ts`, kept
 * across mounts because "three failed dials in a row" is a fact about the
 * computer). Both are only true of the RECORD they were built from — the link
 * closes over the device key it dialled with, and `revoked` is the computer's
 * verdict about THAT key.
 *
 * A re-pair (Owner Q7) keeps the id — the id is the pinned COMPUTER key (P3) —
 * and replaces the device key. So the id alone cannot tell the two apart: a
 * record replaced under the same id must drop both, or the next read hands back
 * a link that can never authenticate again (its old key was revoked) and a
 * diagnosis stuck on `revoked`, until the app is killed.
 *
 * Pure and React-free: the registry and the diagnosis map are injected.
 */
import type { LinkRegistry } from "./link-registry.ts";

/** An id-keyed store the app keeps in memory (its `DIAGNOSES` / `RECORDS` maps). */
export interface Forgetful {
  delete(id: string): void;
}

export interface ComputerMemory<Link> {
  readonly links: LinkRegistry<Link>;
  /** The per-computer diagnosers. */
  readonly diagnoses: Forgetful;
  /** The cached records (the sessions screen reads a computer's name from here). */
  readonly records: Forgetful;
  /**
   * The artifacts read from this computer: its cached bytes and the live feeds
   * (a re-pair keeps the id, so a stale one would be taken for the new record's).
   */
  readonly artifactCache?: { forgetComputer(computerId: string): void };
  /** The per-session artifact feeds published by the session screens. */
  readonly feeds?: { forgetComputer(computerId: string): void };
  /**
   * Rebuild the push notification directory after a store change
   * (docs/feat/mobile-notifications.md Design 6 / N4): the extension's copy of the
   * paired computers and their PINNED keys must follow a pair, a re-pair and a
   * removal — a stale peer lets the NSE render a push it can no longer
   * authenticate (F9). Injected, so nothing here imports the Keychain.
   */
  readonly pushDirectory?: () => Promise<unknown>;
  /**
   * The sensor runtime (docs/feat/mobile-sensors.md S5, F-S5-7): its link to
   * this computer was dialled with the old record's key, so it closes, and the
   * target is resolved again from the store — by `storeChanged`, called only
   * AFTER the store holds the change (a removal resolved before its delete
   * picked the removed computer again: Review — S5, second reviewer, finding 6).
   */
  readonly sensors?: {
    forgetComputer(computerId: string): void;
    storeChanged(): void;
  };
}

/**
 * Forget every in-memory fact about one computer: close its link (detach, never
 * `session/close` — `link-registry.ts`) and drop its diagnosis, so the next dial
 * is a fresh one built from the CURRENT record.
 *
 * Called when the record is replaced (a re-pair) or removed (Remove) — before
 * anything re-reads the computer, because the read is what would otherwise use
 * the stale link. A computer with no live state is a no-op.
 */
export async function forgetComputer<Link>(
  memory: ComputerMemory<Link>,
  id: string,
): Promise<void> {
  // The link goes first: a socket to a computer whose key changed must not
  // outlive the record it was dialled from (detach only, never `session/close`).
  // Never awaited: `release` drops the entry before its first await, so the next
  // `get` dials afresh, and a dial still in flight may take forever.
  void memory.links.release(id).catch(() => {});
  memory.diagnoses.delete(id);
  memory.records.delete(id);
  // The artifacts that came FROM this computer are not this app's to keep once
  // the record is gone: the bytes (which may hold workspace content) and the
  // feeds that carried them both belong to the pairing (model-artifacts D9).
  memory.artifactCache?.forgetComputer(id);
  memory.feeds?.forgetComputer(id);
  memory.sensors?.forgetComputer(id);
}

/**
 * The same, then the caller's next step: a record the app REPLACED (a re-pair)
 * or REMOVED. The order is the whole point — nothing may re-read the computer
 * (`reload()`, `loadRows()`) before the stale link and verdict are gone, or that
 * read dials the dead link again. Exported as one step so the order is pinned by
 * a test instead of living in `App.tsx` (which no test can import).
 */
export async function withForgottenRecord<Link, R>(
  memory: ComputerMemory<Link>,
  id: string,
  then: () => Promise<R>,
): Promise<R> {
  await forgetComputer(memory, id);
  // The push directory follows the store (N4): after the record changed, and
  // before the caller re-reads the computer — a failed rewrite is not a reason to
  // fail the pairing (the extension then shows placeholders, which is safe).
  await memory.pushDirectory?.().catch(() => undefined);
  // A re-pair: the store's `add` already landed, so the target may be resolved.
  memory.sensors?.storeChanged();
  return then();
}

/**
 * Remove: forget, delete the record, THEN rewrite the push directory, so the
 * extension never keeps a removed computer's pinned key. The rewrite also runs
 * after a half-done delete; its own failure never fails the removal.
 */
export async function removeComputer<Link>(
  memory: ComputerMemory<Link>,
  id: string,
  remove: () => Promise<unknown>,
): Promise<void> {
  await forgetComputer(memory, id);
  try {
    await remove();
  } finally {
    await memory.pushDirectory?.().catch(() => undefined);
    // After the delete: resolving before it reads the removed computer again.
    memory.sensors?.storeChanged();
  }
}
