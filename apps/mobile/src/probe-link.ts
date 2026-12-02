/**
 * Wait for a RECONNECTING link before judging its project
 * (docs/fix/mobile-offline-scope.md Design 1). A read on a link that is not up
 * rejects at once, and the screen would draw that as "Stopped" / "Not reachable"
 * for a project nobody stopped. Pure and React-free: the clock is injected.
 */
import type { LinkStatus } from "@tentacle/client";

/** The longest a probe waits for a reconnecting link; under the 4 s tap wait. */
export const PROBE_LINK_WAIT_MS = 3_000;

/** The part of a `ComputerLink` the wait needs. */
export interface StatusSource {
  onStatus(listener: (status: LinkStatus) => void): () => void;
}

/** The clock, injected so a test drives it by hand. */
export interface WaitTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMER: WaitTimer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A link's last status. The client has no "current status" read, so it is kept here. */
export interface TrackedLink {
  current(): LinkStatus;
}

// The tracker belongs to the link object: a replaced link (re-pair, Retry) takes
// a fresh one, and the old one goes with the old link.
const TRACKED = new WeakMap<StatusSource, TrackedLink>();

/** Start remembering `link`'s status (idempotent). A link handed out is up. */
export function trackLink(link: StatusSource): TrackedLink {
  const known = TRACKED.get(link);
  if (known !== undefined) {
    return known;
  }
  let status: LinkStatus = { state: "up" };
  link.onStatus((next) => {
    status = next;
  });
  const tracked: TrackedLink = { current: () => status };
  TRACKED.set(link, tracked);
  return tracked;
}

/** Up, stopped, or an attempt that already failed: nothing left to wait for. */
function settled(status: LinkStatus): boolean {
  return status.state !== "reconnecting" || status.error !== undefined;
}

/**
 * Resolves when the link is worth asking: at once when it is up or stopped; when
 * it is reconnecting, on the first of `up`, `stopped`, an attempt that failed
 * (a `reconnecting` carrying an `error`) or `limitMs`. The listener and the
 * timer are removed however it ends.
 */
export function linkSettled(
  link: StatusSource,
  timer: WaitTimer = REAL_TIMER,
  limitMs: number = PROBE_LINK_WAIT_MS,
): Promise<void> {
  if (settled(trackLink(link).current())) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let done = false;
    function finish(): void {
      if (done) {
        return;
      }
      done = true;
      timer.clear(handle);
      unsubscribe?.();
      resolve();
    }
    const handle = timer.set(finish, limitMs);
    unsubscribe = link.onStatus((status) => {
      if (settled(status)) {
        finish();
      }
    });
    // A listener that fired during subscribe (a synchronous replay) already finished.
    if (done) {
      unsubscribe();
    }
  });
}
