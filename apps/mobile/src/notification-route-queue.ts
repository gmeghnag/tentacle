/**
 * Where a notification tap's route GOES while it cannot be shown yet
 * (docs/fix/mobile-push-tap-open.md Design 2; the same race `pending-link.ts`
 * solves for pairing links). A tap that LAUNCHED the app is drained before
 * `NavigationContainer` mounts, so a bare `navigate` was a silent no-op and the
 * app showed its landing screen. And the navigator stays MOUNTED under the app
 * lock's cover, so a route also waits for the unlock
 * (docs/fix/mobile-push-tap-lands-on-computers.md Design 3).
 *
 * One slot: two taps before ready keep the last, and the replay is one-shot.
 */

/** What must hold before a route may be sent. */
export interface RouteGate {
  /** `navigationRef.isReady()`. */
  readonly navigator: boolean;
  /** The app lock's cover is up. */
  readonly covered: boolean;
}

/** What `route` did with its route. */
export type RouteOutcome = "sent" | "parked-nav" | "parked-lock";

export interface RouteQueue<R> {
  /** Send `route` now when the gate is open, else park it (replacing any parked one). */
  route(route: R, gate: RouteGate): RouteOutcome;
  /** Replay the parked route, once, if the gate is open; true when it sent. */
  flush(gate: RouteGate): boolean;
}

export function createRouteQueue<R>(go: (route: R) => void): RouteQueue<R> {
  let parked: { readonly route: R } | undefined;
  return {
    route(route, gate) {
      if (gate.navigator && !gate.covered) {
        parked = undefined;
        go(route);
        return "sent";
      }
      parked = { route };
      return gate.navigator ? "parked-lock" : "parked-nav";
    },
    flush(gate) {
      if (!gate.navigator || gate.covered || parked === undefined) {
        return false;
      }
      const { route } = parked;
      parked = undefined;
      go(route);
      return true;
    },
  };
}
