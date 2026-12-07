/**
 * The device registry — a pure state machine per sensor id
 * (docs/feat/mobile-sensors-protocol.md §4, umbrella §1 "Devices").
 *
 * `unpaired → pairing → paired{link} → forgotten`, where a paired device's link
 * is `disconnected{since, reason}` / `connecting` / `streaming{channels}`.
 *
 * An event that is illegal HERE (a late BLE callback after `forget`, a
 * `connected` before `pairOk`) returns the SAME state object plus
 * `ignored: true`, never a throw: BLE callbacks arrive after the person already
 * forgot the device, and the bridge must not crash on one.
 *
 * `forget` is terminal for THAT entry; a re-pair starts a new one (the same id
 * may be picked up again by the system's own pairing UI).
 */
import type { SensorInfo } from "@tentacle/protocol";

/** The BLE link of a paired device. */
export type RegistryLink =
  | { readonly kind: "disconnected"; readonly since: number; readonly reason?: string }
  | { readonly kind: "connecting" }
  | { readonly kind: "streaming"; readonly channels: readonly string[] };

export type RegistryEntry =
  | { readonly status: "unpaired"; readonly lastError?: string }
  | { readonly status: "pairing" }
  | { readonly status: "paired"; readonly info: SensorInfo; readonly link: RegistryLink }
  | { readonly status: "forgotten" };

/** One entry per sensor id. */
export type RegistryState = Readonly<Record<string, RegistryEntry>>;

export type RegistryEvent =
  | { sensor: string; type: "pairStart"; at: number }
  | { sensor: string; type: "pairOk"; at: number; info: SensorInfo }
  | { sensor: string; type: "pairFail"; at: number; reason: string }
  | { sensor: string; type: "connectStart"; at: number }
  | { sensor: string; type: "connected"; at: number }
  | { sensor: string; type: "channel"; at: number; channel: string; on: boolean }
  | { sensor: string; type: "disconnected"; at: number; reason: string }
  | { sensor: string; type: "forget" };

export interface RegistryResult {
  readonly state: RegistryState;
  readonly ignored?: true;
}

export function emptyRegistry(): RegistryState {
  return {};
}

/** The registry's entry for one sensor, `unpaired` when it was never seen. */
export function entryOf(state: RegistryState, sensor: string): RegistryEntry {
  return state[sensor] ?? { status: "unpaired" };
}

const same = (state: RegistryState): RegistryResult => ({ state, ignored: true });

const paired = (
  state: RegistryState,
  sensor: string,
  entry: RegistryEntry,
  link: RegistryLink,
): RegistryResult => {
  const info = entry.status === "paired" ? entry.info : undefined;
  if (info === undefined) return same(state);
  return { state: { ...state, [sensor]: { status: "paired", info, link } } };
};

/**
 * Apply one event to the registry. Pure: returns a new state on a legal
 * transition, the SAME object plus `ignored: true` otherwise.
 */
export function reduceRegistry(state: RegistryState, event: RegistryEvent): RegistryResult {
  const { sensor } = event;
  const entry = entryOf(state, sensor);

  switch (event.type) {
    case "pairStart":
      // A re-pair (after a failure, or after `forget`) starts a new entry.
      return { state: { ...state, [sensor]: { status: "pairing" } } };

    case "pairOk":
      if (entry.status !== "pairing") return same(state);
      return {
        state: {
          ...state,
          [sensor]: {
            status: "paired",
            info: event.info,
            link: { kind: "disconnected", since: event.at },
          },
        },
      };

    case "pairFail":
      if (entry.status !== "pairing") return same(state);
      return { state: { ...state, [sensor]: { status: "unpaired", lastError: event.reason } } };

    case "connectStart":
      if (entry.status !== "paired") return same(state);
      if (entry.link.kind === "connecting") return same(state);
      return paired(state, sensor, entry, { kind: "connecting" });

    case "connected":
      if (entry.status !== "paired" || entry.link.kind !== "connecting") return same(state);
      return paired(state, sensor, entry, { kind: "streaming", channels: [] });

    case "channel": {
      if (entry.status !== "paired" || entry.link.kind !== "streaming") return same(state);
      const channels = new Set(entry.link.channels);
      if (event.on) channels.add(event.channel);
      else channels.delete(event.channel);
      return paired(state, sensor, entry, { kind: "streaming", channels: [...channels] });
    }

    case "disconnected":
      if (entry.status !== "paired") return same(state);
      return paired(state, sensor, entry, {
        kind: "disconnected",
        since: event.at,
        reason: event.reason,
      });

    case "forget":
      if (entry.status === "forgotten") return same(state);
      return { state: { ...state, [sensor]: { status: "forgotten" } } };
  }
}
