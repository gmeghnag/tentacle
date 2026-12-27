/**
 * The sensor runtime's shell decisions (docs/feat/mobile-sensors.md S5 Design 8;
 * Review — S5, second reviewer, findings 2, 6 and 8): which computer is the
 * target, when it is resolved again, and how `AppState` reaches the recorder.
 * React-Native-free and Expo-free — `sensor-recorder-expo.ts` only binds the
 * real `AppState`, Keychain and computer source to it — so every rule here runs
 * under `bun test`.
 *
 * - **Unreadable is not "none paired".** Before the first unlock the Keychain
 *   rejects: the list (or the target record) is UNKNOWN, so the current target
 *   is kept and the read is retried on a timer and on every `active`, until one
 *   succeeds. Treating it as `[]` set the target to none for the life of the
 *   process.
 * - **The latest resolve wins.** Each resolve carries a sequence number; an
 *   older read that lands late is dropped (a removal must not be undone by a
 *   read that started before its delete).
 * - **`storeChanged` is called by the caller AFTER the store change landed**
 *   (`computer-memory.ts`); `forgetComputer` only drops the link.
 */
import type { ComputerEntry } from "./computers.ts";
import { foregroundAction } from "./foreground-gate.ts";
import type { SensorRecorder } from "./sensor-recorder.ts";
import { type SensorTargetRead, resolveSensorTarget } from "./sensor-target-store.ts";

/** A Keychain read that failed is retried this often until one succeeds. */
export const TARGET_RETRY_MS = 30_000;

export interface AppSensorRecorder {
  readonly recorder: SensorRecorder;
  /** A computer was removed or re-paired: drop its link (the store is not re-read here). */
  forgetComputer(id: string): void;
  /** The computer store changed (and landed): resolve the target again. */
  storeChanged(): void;
  /** Resolve the target again (after a pairing). */
  refreshTarget(): Promise<void>;
  dispose(): Promise<void>;
}

export interface SensorShellDeps {
  readonly recorder: SensorRecorder;
  readonly source: { list(): Promise<readonly ComputerEntry[]> };
  readonly targets: { read(): Promise<SensorTargetRead> };
  /** `AppState.addEventListener("change", …)`. */
  readonly onAppState: (listener: (state: string) => void) => { remove(): void };
  readonly log: (
    event: string,
    fields?: Readonly<Record<string, string | number | boolean>>,
  ) => void;
  readonly timers?: {
    readonly set: (fn: () => void, ms: number) => unknown;
    readonly clear: (handle: unknown) => void;
  };
  readonly retryMs?: number;
}

export function bindSensorShell(deps: SensorShellDeps): AppSensorRecorder {
  const { recorder, log } = deps;
  const timers = deps.timers ?? {
    set: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clear: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  let disposed = false;
  let seq = 0;
  let unresolved = false;
  let retry: unknown = null;

  const clearRetry = (): void => {
    if (retry !== null) timers.clear(retry);
    retry = null;
  };

  const refreshTarget = async (): Promise<void> => {
    if (disposed) return;
    const mine = ++seq;
    const [read, entries] = await Promise.all([
      deps.targets.read(),
      deps.source.list().then(
        (e) => e,
        () => null,
      ),
    ]);
    if (disposed || mine !== seq) return; // a newer resolve owns the answer
    if (entries === null || read.unreadable === true) {
      // Unknown, not empty: keep the current target, try again.
      if (!unresolved) log("target", { result: "unreadable" });
      unresolved = true;
      clearRetry();
      retry = timers.set(() => {
        retry = null;
        void refreshTarget();
      }, deps.retryMs ?? TARGET_RETRY_MS);
      return;
    }
    if (unresolved) log("target", { result: "resolved" });
    unresolved = false;
    clearRetry();
    const paired = entries.filter((e) => e.state === "paired").map((e) => e.id);
    recorder.setTarget(resolveSensorTarget(read.chosen, paired));
  };

  const subscription = deps.onAppState((state) => {
    const action = foregroundAction(state);
    if (action === "resume") {
      recorder.setActive(true);
      if (unresolved) void refreshTarget();
    } else if (action === "suspend") {
      recorder.setActive(false);
    }
  });

  void recorder.start().then(refreshTarget, () => log("start", { ok: false }));

  return {
    recorder,
    forgetComputer(id) {
      if (recorder.state().uploader.target === id) recorder.setTarget(null);
    },
    storeChanged() {
      void refreshTarget();
    },
    refreshTarget,
    async dispose() {
      disposed = true;
      clearRetry();
      subscription.remove();
      await recorder.dispose();
    },
  };
}
