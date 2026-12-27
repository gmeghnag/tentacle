import { Directory, Paths } from "expo-file-system";
/**
 * The sensor runtime bound to the app (docs/feat/mobile-sensors.md,
 * Implementation — S5, Design 8): the ONLY file that binds the native port,
 * `AppState`, the file system, the Keychain target record, timers and
 * `openSensorLink` to `createSensorRecorder`. No decision lives here.
 *
 * - The link dials with the app's shared dial deps (`dialDeps`, App.tsx) and
 *   its OWN diagnoser, never the per-computer one the main screen reads.
 * - The target is the chosen record (S6 writes it) while still paired, else
 *   the only paired computer, else none.
 * - `AppState`: its own subscription (the main links' effect is untouched):
 *   background ⇒ `link.suspend()` after the hold, active ⇒ `link.resume()` and
 *   a retried load (a `storage-locked` read before the first unlock).
 */
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";
import type { ComputerSource } from "./computers.ts";
import { openComputer } from "./connection.ts";
import { foregroundAction } from "./foreground-gate.ts";
import { createExpoOutboxFs } from "./outbox-fs-expo.ts";
import { keychainKV } from "./secure-kv.ts";
import { type SensorDialDeps, openSensorLink } from "./sensor-link.ts";
import { SENSOR_PORT } from "./sensor-native-expo.ts";
import { createSensorOutboxStore, sensorOutboxPaths } from "./sensor-outbox-store.ts";
import { type SensorRecorder, createSensorRecorder } from "./sensor-recorder.ts";
import { createSensorTargetStore, resolveSensorTarget } from "./sensor-target-store.ts";

export interface AppSensorRecorder {
  readonly recorder: SensorRecorder;
  /** A computer was removed or re-paired: drop its link and resolve the target again. */
  forgetComputer(id: string): void;
  /** Resolve the target again (after a pairing). */
  refreshTarget(): Promise<void>;
  dispose(): Promise<void>;
}

const TARGETS = createSensorTargetStore({
  kv: keychainKV,
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
});

/** The app's sensor runtime, or null where the native module is absent (F-S4-13). */
export function createAppSensorRecorder(deps: {
  readonly source: ComputerSource;
  /** The app's shared dial deps for computer `id` (no diagnoser: the link makes its own). */
  readonly dialDeps: (id: string) => SensorDialDeps;
  readonly log: (
    event: string,
    fields?: Readonly<Record<string, string | number | boolean>>,
  ) => void;
}): AppSensorRecorder | null {
  const port = SENSOR_PORT;
  if (port === null) return null;
  // `<document>/sensors/`, beside the chat `outbox/` (the same root, `outbox-fs-expo.ts`).
  const root = new Directory(Paths.document).uri.replace(/\/$/, "");
  const paths = sensorOutboxPaths(root);
  const store = createSensorOutboxStore(createExpoOutboxFs(), root, {
    afterWrite: async (path) => {
      await port.protect(path);
    },
  });
  const recorder = createSensorRecorder({
    port,
    store,
    dir: paths.dir,
    active: foregroundAction(AppState.currentState) !== "suspend",
    log: deps.log,
    openLink: async (id, options) => {
      const record = await deps.source.get(id);
      if (record === undefined) throw new Error("unknown computer");
      return openSensorLink(record, deps.dialDeps(id), { ...options, open: openComputer });
    },
  });
  const refreshTarget = async (): Promise<void> => {
    const [{ chosen }, entries] = await Promise.all([
      TARGETS.read(),
      deps.source.list().catch(() => []),
    ]);
    const paired = entries.filter((e) => e.state === "paired").map((e) => e.id);
    recorder.setTarget(resolveSensorTarget(chosen, paired));
  };
  const subscription = AppState.addEventListener("change", (state) => {
    const action = foregroundAction(state);
    if (action === "resume") recorder.setActive(true);
    else if (action === "suspend") recorder.setActive(false);
  });
  void recorder.start().then(refreshTarget, () => deps.log("start", { ok: false }));
  return {
    recorder,
    forgetComputer(id) {
      if (recorder.state().uploader.target === id) recorder.setTarget(null);
      void refreshTarget();
    },
    refreshTarget,
    async dispose() {
      subscription.remove();
      await recorder.dispose();
    },
  };
}
