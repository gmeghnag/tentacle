/**
 * Which computer receives the phone's sensor data (docs/feat/mobile-sensors.md,
 * Implementation — S5, Design 8): a versioned record `{v:1, target}` behind the
 * `SecureKV` port (the `*-settings-store.ts` shape, no native import). S6's
 * Settings writes it; S5 only reads it and resolves the default.
 *
 * - An unreadable or unknown-version record reads as "not chosen" and is never
 *   written over (`writable: false`).
 * - **The default** (`resolveSensorTarget`): the chosen id while it is still
 *   paired; otherwise the ONLY paired computer when there is exactly one;
 *   otherwise none (`no-target`: the outbox keeps recording and expiring).
 */
import type { SecureKV } from "./computer-store.ts";

export const SENSOR_TARGET_KEY = "tentacle.sensors.target";
export const SENSOR_TARGET_VERSION = 1;

export interface SensorTargetRead {
  readonly chosen: string | null;
  readonly writable: boolean;
  /**
   * The Keychain could not be read at all (before the first unlock): "unknown",
   * NOT "none chosen" — the caller keeps its target and reads again later
   * (Review — S5, second reviewer, finding 2).
   */
  readonly unreadable?: true;
}

export interface SensorTargetStore {
  /** Never rejects: a read error reads "not chosen" (and refuses later writes). */
  read(): Promise<SensorTargetRead>;
  /** Rejects on a write error, or over a record this build cannot read. */
  write(chosen: string | null): Promise<void>;
}

function parse(raw: string | null): SensorTargetRead {
  if (raw === null) return { chosen: null, writable: true };
  try {
    const r = JSON.parse(raw) as { v?: unknown; target?: unknown };
    if (r.v === SENSOR_TARGET_VERSION && (r.target === null || typeof r.target === "string")) {
      return { chosen: r.target, writable: true };
    }
  } catch {
    // unreadable: below
  }
  return { chosen: null, writable: false };
}

export function createSensorTargetStore(deps: {
  readonly kv: SecureKV;
  readonly keychainAccessible: number;
}): SensorTargetStore {
  let preserved = false;
  return {
    async read() {
      let raw: string | null;
      try {
        raw = await deps.kv.get(SENSOR_TARGET_KEY);
      } catch {
        // Writes stay refused until a read succeeds (the record may be a
        // newer build's); the read reports `unreadable`, not "none chosen".
        preserved = true;
        return { chosen: null, writable: false, unreadable: true };
      }
      const read = parse(raw);
      preserved = !read.writable;
      return read;
    },
    async write(chosen) {
      if (preserved)
        throw new Error("a newer build's sensor target is on this phone — left untouched");
      await deps.kv.set(
        SENSOR_TARGET_KEY,
        JSON.stringify({ v: SENSOR_TARGET_VERSION, target: chosen }),
        { keychainAccessible: deps.keychainAccessible },
      );
    },
  };
}

/** The chosen id while still paired; else the only paired computer; else none. */
export function resolveSensorTarget(
  chosen: string | null,
  paired: readonly string[],
): string | null {
  if (chosen !== null && paired.includes(chosen)) return chosen;
  return paired.length === 1 ? (paired[0] ?? null) : null;
}
