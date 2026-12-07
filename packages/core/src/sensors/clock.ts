/**
 * The clock-offset estimator — NTP-lite over the phone's own `sentAt`
 * (docs/feat/mobile-sensors-protocol.md §4, umbrella §4 "Clock").
 *
 * `offset = min(recvAt − sentAt)` over the last `CLOCK_RING_SIZE` pushes, the
 * minimum because a round trip only adds delay: the fastest observation is the
 * closest to the true offset. Documented behaviour, pinned by tests:
 *
 * - a phone clock jumping FORWARD shows at once (the new, smaller offset wins
 *   the min on the very next push);
 * - jumping BACKWARD never wins the min and ages out after exactly
 *   `CLOCK_RING_SIZE` further pushes;
 * - either direction is REPORTED (`skewMs` > `SKEW_REPORT_MS`), never applied
 *   to samples: sequence numbers, not time, drive dedup (F7).
 *
 * Pure: no clock read, no I/O — `now` is always a parameter.
 */
import type { SensorPushParams } from "@tentacle/protocol";

/** How many observations the minimum is taken over. */
export const CLOCK_RING_SIZE = 16;
/** Above this |offset| the UI must tell the person to fix the phone's clock. */
export const SKEW_REPORT_MS = 2_000;

export interface ClockState {
  /** The last `CLOCK_RING_SIZE` `recvAt − sentAt` observations, oldest first. */
  readonly offsets: readonly number[];
}

export interface ClockObservation {
  readonly sentAt: SensorPushParams["sentAt"];
  readonly recvAt: number;
}

export function emptyClock(): ClockState {
  return { offsets: [] };
}

/** Fold one push into the estimator. */
export function observe(state: ClockState, observation: ClockObservation): ClockState {
  const offsets = [...state.offsets, observation.recvAt - observation.sentAt];
  return { offsets: offsets.slice(-CLOCK_RING_SIZE) };
}

/**
 * Daemon time − phone time. 0 when nothing has been observed yet — callers must
 * read `skewMs()` (undefined) to tell "no idea" from a real zero.
 */
export function offsetMs(state: ClockState): number {
  return state.offsets.length === 0 ? 0 : Math.min(...state.offsets);
}

/** |offset|, or `undefined` when the estimator is empty (NOT 0-as-truth). */
export function skewMs(state: ClockState): number | undefined {
  return state.offsets.length === 0 ? undefined : Math.abs(offsetMs(state));
}

/** Whether the phone's clock is far enough off that the person should be told. */
export function isSkewed(state: ClockState): boolean {
  const skew = skewMs(state);
  return skew !== undefined && skew > SKEW_REPORT_MS;
}

/** Convert a daemon-clock instant into the phone's wall clock for display. */
export function toPhoneTime(state: ClockState, now: number): number {
  return now - offsetMs(state);
}
