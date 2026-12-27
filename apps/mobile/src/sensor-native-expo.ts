/**
 * `SensorPort` over the local native module `TentacleSensors`
 * (`modules/tentacle-sensors/`, docs/feat/mobile-sensors.md, Implementation — S4):
 * the ONE native import of the sensor feature, kept to wiring. Every rule lives
 * in `sensor-bridge.ts` and `@tentacle/core`.
 *
 * `requireOptionalNativeModule`: on Android (the module is iOS-only) or a build
 * without it, `SENSOR_PORT` is null and the feature is absent (F-S4-13).
 */
import { type EventSubscription, requireOptionalNativeModule } from "expo";
import type {
  Discovered,
  NativeBatches,
  NativeLink,
  NativeSensorInfo,
  ProtectResult,
  SensorPort,
  SensorPortEvent,
  SensorSnapshot,
} from "./sensor-native.ts";

type Events = {
  state(body: SensorSnapshot): void;
  discovered(body: Discovered): void;
  link(body: NativeLink): void;
  info(body: NativeSensorInfo): void;
  batches(body: NativeBatches): void;
};

interface Native {
  addListener<E extends keyof Events>(event: E, listener: Events[E]): EventSubscription;
  state(ask: boolean): Promise<SensorSnapshot>;
  scan(on: boolean): Promise<void>;
  pair(peripheralId: string): Promise<void>;
  forget(sensor: string): Promise<void>;
  setRecording(on: boolean): Promise<void>;
  drain(): Promise<NativeBatches>;
  protect(uri: string, createDirectory: boolean): Promise<ProtectResult>;
}

function portOver(native: Native): SensorPort {
  return {
    state: (o) => native.state(o.ask),
    scan: (on) => native.scan(on),
    pair: (id) => native.pair(id),
    forget: (sensor) => native.forget(sensor),
    setRecording: (on) => native.setRecording(on),
    drain: () => native.drain(),
    protect: (uri, o) => native.protect(uri, o.createDirectory),
    addListener(listener) {
      // The native side sends closed string unions; the port's types are the contract.
      const forward = (type: SensorPortEvent["type"]) => (body: object) =>
        listener({ type, ...body } as SensorPortEvent);
      const subs: EventSubscription[] = [
        native.addListener("state", forward("state")),
        native.addListener("discovered", forward("discovered")),
        native.addListener("link", forward("link")),
        native.addListener("info", forward("info")),
        native.addListener("batches", forward("batches")),
      ];
      return () => {
        for (const s of subs) {
          s.remove();
        }
      };
    },
  };
}

const native = requireOptionalNativeModule<Native>("TentacleSensors");

/** The app's ONE sensor port, or null where the native module is absent. */
export const SENSOR_PORT: SensorPort | null = native === null ? null : portOver(native);
