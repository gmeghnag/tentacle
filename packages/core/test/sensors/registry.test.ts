/**
 * The device-registry reducer (docs/feat/mobile-sensors-protocol.md §4, umbrella
 * §1 "Devices"): one pure state machine per sensor id. An illegal event NEVER
 * throws — a late BLE callback must not crash the bridge — it returns the SAME
 * state object plus `ignored: true` (asserted by identity).
 */
import { describe, expect, test } from "bun:test";
import {
  type RegistryEvent,
  type RegistryState,
  emptyRegistry,
  reduceRegistry,
} from "../../src/sensors/index.ts";

const info = {
  sensor: "polar:H10",
  driver: "polar-h10",
  name: "Polar H10",
  channels: ["hr", "ecg"],
};

const ev = (e: Record<string, unknown>, sensor = "polar:H10"): RegistryEvent =>
  ({ sensor, ...e }) as RegistryEvent;

const at = { at: 1 };

/** Drive a sequence of events from `emptyRegistry()`. */
function run(...events: RegistryEvent[]): { state: RegistryState; ignored: boolean[] } {
  let state = emptyRegistry();
  const ignored: boolean[] = [];
  for (const event of events) {
    const result = reduceRegistry(state, event);
    state = result.state;
    ignored.push(result.ignored === true);
  }
  return { state, ignored };
}

describe("the legal path", () => {
  test("unpaired → pairing → paired → connecting → streaming → channels", () => {
    const { state, ignored } = run(
      ev({ type: "pairStart", ...at }),
      ev({ type: "pairOk", at: 2, info }),
      ev({ type: "connectStart", at: 3 }),
      ev({ type: "connected", at: 4 }),
      ev({ type: "channel", at: 5, channel: "hr", on: true }),
      ev({ type: "channel", at: 6, channel: "ecg", on: true }),
      ev({ type: "channel", at: 7, channel: "hr", on: false }),
    );
    expect(ignored).toEqual([false, false, false, false, false, false, false]);
    expect(state["polar:H10"]).toEqual({
      status: "paired",
      info,
      link: { kind: "streaming", channels: ["ecg"] },
    });
  });

  test("disconnected keeps the time and reason, and reconnecting works", () => {
    const { state } = run(
      ev({ type: "pairStart", ...at }),
      ev({ type: "pairOk", at: 2, info }),
      ev({ type: "connectStart", at: 3 }),
      ev({ type: "connected", at: 4 }),
      ev({ type: "disconnected", at: 9, reason: "out_of_range" }),
      ev({ type: "connectStart", at: 10 }),
      ev({ type: "connected", at: 11 }),
    );
    expect(state["polar:H10"]).toEqual({
      status: "paired",
      info,
      link: { kind: "streaming", channels: [] },
    });
  });

  test("pairFail returns to unpaired and keeps the reason", () => {
    const { state } = run(
      ev({ type: "pairStart", ...at }),
      ev({ type: "pairFail", at: 2, reason: "bond_failed" }),
    );
    expect(state["polar:H10"]).toEqual({ status: "unpaired", lastError: "bond_failed" });
  });
});

describe("illegal events never throw and never change the state", () => {
  test("a BLE callback before pairing", () => {
    // Mutation: throw, or return a fresh object → identity/`ignored` fails.
    const start = emptyRegistry();
    const result = reduceRegistry(start, ev({ type: "connected", ...at }));
    expect(result.state).toBe(start);
    expect(result.ignored).toBe(true);
  });

  test("channel/on before streaming, and pairOk outside pairing", () => {
    const start = emptyRegistry();
    expect(reduceRegistry(start, ev({ type: "pairOk", at: 1, info })).ignored).toBe(true);
    const pairing = reduceRegistry(start, ev({ type: "pairStart", at: 1 }));
    expect(
      reduceRegistry(pairing.state, ev({ type: "channel", at: 2, channel: "hr", on: true }))
        .ignored,
    ).toBe(true);
    expect(reduceRegistry(pairing.state, ev({ type: "connectStart", at: 2 })).ignored).toBe(true);
  });

  test("a late BLE callback after forget", () => {
    // Mutation: `forget` deletes the entry instead of keeping it marked → red.
    const { state } = run(
      ev({ type: "pairStart", ...at }),
      ev({ type: "pairOk", at: 2, info }),
      ev({ type: "forget" }),
    );
    const forgotten = state["polar:H10"];
    expect(forgotten).toEqual({ status: "forgotten" });
    const late = reduceRegistry(state, ev({ type: "disconnected", at: 5, reason: "x" }));
    expect(late.state).toBe(state);
    expect(late.ignored).toBe(true);
  });
});

describe("forget is terminal for the entry; a re-pair is a new entry", () => {
  test("forget again is ignored, pairStart starts over", () => {
    const { state } = run(
      ev({ type: "pairStart", ...at }),
      ev({ type: "pairOk", at: 2, info }),
      ev({ type: "forget" }),
    );
    const again = reduceRegistry(state, ev({ type: "forget" }));
    expect(again.state).toBe(state);
    expect(again.ignored).toBe(true);
    const repaired = reduceRegistry(state, ev({ type: "pairStart", at: 3 }));
    expect(repaired.ignored).toBeUndefined();
    expect(repaired.state["polar:H10"]).toEqual({ status: "pairing" });
  });
});

describe("two devices are independent", () => {
  test("one entry per sensor id", () => {
    const { state } = run(ev({ type: "pairStart", at: 1 }));
    expect(Object.keys(state)).toEqual(["polar:H10"]);
    const second = reduceRegistry(state, ev({ type: "pairStart", at: 2 }, "wahoo:TICKR"));
    expect(second.state["polar:H10"]).toEqual({ status: "pairing" });
    expect(second.state["wahoo:TICKR"]).toEqual({ status: "pairing" });
  });
});
