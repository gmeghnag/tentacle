/**
 * While the Computers screen is in front, a link coming UP asks again about that
 * ONE record (docs/fix/mobile-offline-scope.md Design 2). Without it a reconnect
 * slower than the probe's wait reads offline until the 15 s look. Pure: the
 * links and the re-probe are injected.
 */
import type { StatusSource } from "./probe-link.ts";

export interface ReprobeOnUp {
  /** The records on screen. */
  readonly ids: readonly string[];
  /** The registry's link for a record (it may dial). */
  readonly links: { get(id: string): Promise<StatusSource> };
  /** The screen is still in front (and the effect not torn down). */
  readonly live: () => boolean;
  /** This record's last answer was a failure, so an `up` is worth a new look. */
  readonly wants: (id: string) => boolean;
  /** Ask about this ONE record again. */
  readonly reprobe: (id: string) => void;
}

/** Subscribes every record's link; returns the teardown. */
export function reprobeOnUp(options: ReprobeOnUp): () => void {
  let stopped = false;
  const unsubscribes: (() => void)[] = [];
  for (const id of options.ids) {
    void options.links.get(id).then(
      (link) => {
        if (stopped) {
          return;
        }
        unsubscribes.push(
          link.onStatus((status) => {
            if (status.state === "up" && !stopped && options.live() && options.wants(id)) {
              options.reprobe(id);
            }
          }),
        );
      },
      () => {
        // A dial that failed has no status to follow: the 15 s look covers it.
      },
    );
  }
  return () => {
    stopped = true;
    for (const unsubscribe of unsubscribes.splice(0)) {
      unsubscribe();
    }
  };
}
