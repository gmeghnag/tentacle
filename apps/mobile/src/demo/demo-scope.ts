/**
 * The demo computer's id and the ONE plan of what a link may touch outside
 * memory (docs/feat/mobile-demo-mode.md Design 4). Pure: App.tsx reads
 * `linkEffects(id)` at each per-computer side effect instead of sprinkling
 * `isDemo` checks, so a new effect is one field here and one test.
 *
 * The id cannot collide with a paired computer: a real record's id is the
 * computer id or `<computerId>.<hex16>` (`computer-store.ts`), and the store
 * refuses this one outright (Design 5).
 */

/** Reserved; never written to the Keychain (`computer-store.ts` refuses it). */
export const DEMO_COMPUTER_ID = "tentacle-demo";

export function isDemo(id: string): boolean {
  return id === DEMO_COMPUTER_ID;
}

/** What a computer's link may do beyond its own socket. */
export interface LinkEffects {
  /** Persist the address that answered (`KEYCHAIN_STORE.setLastAddress`). */
  readonly lastAddress: boolean;
  /** Register this phone for push with the computer (`PUSH.sync`). */
  readonly push: boolean;
  /** Fold `daemon/discover` into the stored record (`foldDiscovery`). */
  readonly discovery: boolean;
  /** Where unsent prompts wait. */
  readonly outbox: "disk" | "memory";
  /** Where artifact bytes are cached. */
  readonly artifactCache: "disk" | "memory";
}

const REAL: LinkEffects = {
  lastAddress: true,
  push: true,
  discovery: true,
  outbox: "disk",
  artifactCache: "disk",
};

const DEMO: LinkEffects = {
  lastAddress: false,
  push: false,
  discovery: false,
  outbox: "memory",
  artifactCache: "memory",
};

export function linkEffects(id: string): LinkEffects {
  return isDemo(id) ? DEMO : REAL;
}
