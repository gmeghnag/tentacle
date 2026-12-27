/**
 * Which computer receives the sensor data (docs/feat/mobile-sensors.md S5
 * Design 8): the default, and a newer build's record left untouched.
 */
import { describe, expect, test } from "bun:test";
import type { SecureKV } from "../src/computer-store.ts";
import {
  SENSOR_TARGET_KEY,
  createSensorTargetStore,
  resolveSensorTarget,
} from "../src/sensor-target-store.ts";

function kv(initial: Record<string, string> = {}): SecureKV & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => {
      map.set(k, v);
    },
    delete: async (k) => {
      map.delete(k);
    },
  };
}

describe("sensor target", () => {
  test("the chosen id while paired, else the only paired computer, else none", () => {
    // Mutation: return `chosen` without checking it is still paired → a removed
    // computer stays the target.
    expect(resolveSensorTarget("a", ["a", "b"])).toBe("a");
    expect(resolveSensorTarget("gone", ["b"])).toBe("b");
    expect(resolveSensorTarget(null, ["b"])).toBe("b");
    expect(resolveSensorTarget(null, ["a", "b"])).toBeNull();
    expect(resolveSensorTarget("gone", [])).toBeNull();
  });

  test("round trip, and a newer build's record is never written over", async () => {
    const store = createSensorTargetStore({ kv: kv(), keychainAccessible: 0 });
    expect(await store.read()).toEqual({ chosen: null, writable: true });
    const newer = kv({ [SENSOR_TARGET_KEY]: JSON.stringify({ v: 2, target: "x" }) });
    const guarded = createSensorTargetStore({ kv: newer, keychainAccessible: 0 });
    expect(await guarded.read()).toEqual({ chosen: null, writable: false });
    await expect(guarded.write("a")).rejects.toThrow();
    expect(newer.map.get(SENSOR_TARGET_KEY)).toBe(JSON.stringify({ v: 2, target: "x" }));
    const fresh = kv();
    const s = createSensorTargetStore({ kv: fresh, keychainAccessible: 0 });
    await s.read();
    await s.write("a");
    expect(await createSensorTargetStore({ kv: fresh, keychainAccessible: 0 }).read()).toEqual({
      chosen: "a",
      writable: true,
    });
  });

  test("a Keychain read error is `unreadable` (not 'none chosen'), and writes stay refused", async () => {
    const locked: SecureKV = {
      get: async () => {
        throw new Error("errSecInteractionNotAllowed");
      },
      set: async () => {},
      delete: async () => {},
    };
    const store = createSensorTargetStore({ kv: locked, keychainAccessible: 0 });
    expect(await store.read()).toEqual({ chosen: null, writable: false, unreadable: true });
    await expect(store.write("a")).rejects.toThrow();
  });
});
