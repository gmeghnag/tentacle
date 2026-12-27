/**
 * The sensor runtime (docs/feat/mobile-sensors.md, Implementation — S5,
 * Design 8): native port → bridge → outbox → uploader → the sensor link.
 *
 * Two halves, so every decision is testable without a simulator:
 * - **`stepRecorder`** (pure): composes `stepBridge` and `stepUploader`, keeps
 *   the paired sources, and decides the gate: **hold exactly when
 *   `recording && snapshot.background`** (a bundle that cannot record in the
 *   background takes no hold, F-S5-17) — and which link is wanted at all.
 * - **`createSensorRecorder(deps)`** (the runtime): every effect is an
 *   injected dep (port, store, link opener, clock, timers). It runs the
 *   commands, feeds the answers back, and reconciles the link with the wanted
 *   state in ONE order: open ⇒ `holdWhile` ⇒ `suspend` (rev 1, finding 9);
 *   release ⇒ close (F-S5-6). `sensor-recorder-expo.ts` binds the real deps.
 *
 * The hold is released on every way out (F-S5-16): recording off, a stopping
 * error (`revoked`, the link stopped), a target change (before the old link
 * closes) and dispose.
 */
import type { SensorInfo } from "@tentacle/protocol";
import { type LinkDiagnoser, createLinkDiagnoser } from "./link-diagnosis.ts";
import { type BridgeState, emptyBridge, stepBridge } from "./sensor-bridge.ts";
import type { SensorLink, SensorLinkStatus } from "./sensor-link.ts";
import { callErrorKind } from "./sensor-link.ts";
import type { SensorPort, SensorPortEvent } from "./sensor-native.ts";
import type { SensorOutboxStore } from "./sensor-outbox-store.ts";
import {
  type UploaderCommand,
  type UploaderEvent,
  type UploaderState,
  type UploaderView,
  emptyUploader,
  stepUploader,
  viewOf,
} from "./sensor-uploader.ts";

/** A link with no recording and an empty queue is closed after this long. */
export const SENSOR_LINK_IDLE_MS = 30_000;

export interface RecorderState {
  readonly bridge: BridgeState;
  readonly uploader: UploaderState;
  /** Native recording (the snapshot's truth, or the person's last toggle). */
  readonly recording: boolean;
  /** The bundle declares `bluetooth-central` (the snapshot's `background`). */
  readonly background: boolean;
  /** The link stopped (revoked or terminal): no link until the target changes. */
  readonly stopped: boolean;
  /** When the runtime last had nothing to do (no recording, empty queue). */
  readonly idleSince: number | null;
  /**
   * When recording last stopped (null: not since this process started). Off
   * recording, only a batch that STARTED before it is queued — what native
   * buffered up to the stop (Review — S5, second reviewer, finding 4).
   */
  readonly stoppedAt: number | null;
  /** Batches streamed while not recording (the live display), never queued. */
  readonly notRecording: number;
}

export type RecorderEvent =
  | { readonly type: "port"; readonly event: SensorPortEvent }
  | { readonly type: "recording"; readonly on: boolean }
  | { readonly type: "uploader"; readonly event: UploaderEvent };

export type RecorderCommand =
  | UploaderCommand
  | { readonly type: "drain" }
  | { readonly type: "setRecording"; readonly on: boolean };

export function emptyRecorder(target: string | null = null): RecorderState {
  return {
    bridge: emptyBridge(),
    uploader: emptyUploader(target),
    recording: false,
    background: false,
    stopped: false,
    idleSince: null,
    stoppedAt: null,
    notRecording: 0,
  };
}

function pairedSources(bridge: BridgeState): SensorInfo[] {
  const out: SensorInfo[] = [];
  for (const entry of Object.values(bridge.registry)) {
    if (entry.status === "paired") out.push(entry.info);
  }
  return out;
}

const sameSources = (a: readonly SensorInfo[], b: readonly SensorInfo[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Hold the sensor link's socket through the background? */
export function wantHold(s: RecorderState): boolean {
  return s.recording && s.background && s.uploader.target !== null && !s.stopped;
}

/** Is a sensor link wanted at all? */
export function wantLink(s: RecorderState, now: number): boolean {
  if (s.uploader.target === null || s.stopped || s.uploader.halted === "revoked") return false;
  if (s.uploader.persistence === "loading") return false;
  if (s.recording || viewOf(s.uploader).queued > 0) return true;
  return s.idleSince !== null && now - s.idleSince < SENSOR_LINK_IDLE_MS;
}

export function stepRecorder(
  state: RecorderState,
  event: RecorderEvent,
  now: number,
  rand = 0.5,
): { readonly state: RecorderState; readonly commands: readonly RecorderCommand[] } {
  const commands: RecorderCommand[] = [];
  let s = state;
  const up = (e: UploaderEvent): void => {
    const r = stepUploader(s.uploader, e, now, rand);
    s = { ...s, uploader: r.state };
    commands.push(...r.commands);
  };
  switch (event.type) {
    case "port": {
      const r = stepBridge(s.bridge, event.event, now);
      s = { ...s, bridge: r.state };
      if (event.event.type === "state") {
        const recording = event.event.recording;
        s = {
          ...s,
          recording,
          background: event.event.background,
          stoppedAt: s.recording && !recording ? now : s.stoppedAt,
        };
      }
      commands.push(...r.commands);
      // Only a recording is queued (umbrella Design 1): native also streams a
      // paired strap while the app is active, for the live display.
      const kept = r.appends.filter(
        (a) => s.recording || (s.stoppedAt !== null && a.t0 <= s.stoppedAt),
      );
      if (kept.length < r.appends.length) {
        s = { ...s, notRecording: s.notRecording + (r.appends.length - kept.length) };
      }
      if (kept.length > 0) up({ type: "appended", inputs: kept });
      const sources = pairedSources(s.bridge);
      if (!sameSources(sources, s.uploader.sources)) up({ type: "sources", sources });
      break;
    }
    case "recording":
      if (event.on !== s.recording) {
        s = { ...s, recording: event.on, stoppedAt: event.on ? s.stoppedAt : now };
        commands.push({ type: "setRecording", on: event.on });
      }
      break;
    case "uploader":
      if (event.event.type === "target") s = { ...s, stopped: false };
      if (event.event.type === "stopped") s = { ...s, stopped: true };
      up(event.event);
      break;
  }
  // The idle window starts when the runtime STOPS being busy (never before it
  // ever was): a target set with nothing to send opens no link.
  const wasBusy = state.recording || viewOf(state.uploader).queued > 0;
  const busy = s.recording || viewOf(s.uploader).queued > 0;
  if (busy) s = { ...s, idleSince: null };
  else if (wasBusy) s = { ...s, idleSince: now };
  return { state: s, commands };
}

// ── The runtime ──────────────────────────────────────────────────────────────

export interface SensorRecorderDeps {
  readonly port: SensorPort;
  readonly store: SensorOutboxStore;
  /** The `sensors/` directory URI: protected (and created) at start. */
  readonly dir: string;
  /** Dial the sensor link to computer `id` (`openSensorLink` with the app's dial deps). */
  readonly openLink: (
    id: string,
    options: {
      readonly hold: boolean;
      readonly background: boolean;
      readonly diagnosis: LinkDiagnoser;
    },
  ) => Promise<{ readonly link: SensorLink; readonly release: (() => void) | null }>;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly timers?: {
    readonly set: (fn: () => void, ms: number) => unknown;
    readonly clear: (handle: unknown) => void;
  };
  readonly log?: (
    event: string,
    fields?: Readonly<Record<string, string | number | boolean>>,
  ) => void;
  /** The app is in the foreground at start. */
  readonly active: boolean;
  /**
   * Retry a `storage-locked` load after this long (Review — S5, finding 3):
   * a BLE relaunch before the first unlock must not wait for the app to be
   * opened. Default {@link LOAD_RETRY_MS}.
   */
  readonly loadRetryMs?: number;
}

export interface SensorRecorder {
  start(): Promise<void>;
  setRecording(on: boolean): void;
  setTarget(id: string | null): void;
  setFast(on: boolean): void;
  /** `AppState`: true = active, false = background. */
  setActive(active: boolean): void;
  /** Retry a load that failed (`storage-locked`) — also on `active`, and on a timer. */
  retryLoad(): Promise<void>;
  view(): UploaderView;
  /** Test seam: the pure state. */
  state(): RecorderState;
  dispose(): Promise<void>;
}

/** A `storage-locked` load is retried this often until it lands. */
export const LOAD_RETRY_MS = 30_000;
const OPEN_BACKOFF_MIN_MS = 2_000;
const OPEN_BACKOFF_MAX_MS = 60_000;

export function createSensorRecorder(deps: SensorRecorderDeps): SensorRecorder {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const timers = deps.timers ?? {
    set: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clear: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const log = deps.log ?? (() => {});
  let state = emptyRecorder(null);
  let active = deps.active;
  let disposed = false;
  let loaded = false;

  let link: SensorLink | null = null;
  let release: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  let opening = false;
  /** Bumped whenever the link is torn down: a late open/answer of an older one is dropped. */
  let linkGen = 0;
  let diagnosis: LinkDiagnoser = createLinkDiagnoser();
  let openBackoff = OPEN_BACKOFF_MIN_MS;
  let openRetryAt = 0;
  let wakeTimer: unknown = null;
  let reconcileTimer: unknown = null;
  let loadTimer: unknown = null;
  let loadingNow = false;
  let lockedLoads = 0;
  let offPort: (() => void) | null = null;

  const releaseHold = (): void => {
    const r = release;
    release = null;
    r?.();
  };

  const closeLink = (): void => {
    linkGen++;
    // Release BEFORE close (F-S5-6, F-S5-16): the gate never outlives its hold.
    releaseHold();
    unsubscribe?.();
    unsubscribe = null;
    const l = link;
    link = null;
    if (l !== null) void l.close().catch(() => {});
  };

  const dispatch = (event: RecorderEvent): void => {
    if (disposed) return;
    const r = stepRecorder(state, event, now(), random());
    state = r.state;
    for (const c of r.commands) run(c);
    reconcile();
  };
  const up = (event: UploaderEvent): void => dispatch({ type: "uploader", event });

  const run = (c: RecorderCommand): void => {
    switch (c.type) {
      case "drain":
        void deps.port.drain().then(
          (b) => dispatch({ type: "port", event: { type: "batches", ...b } }),
          () => {},
        );
        return;
      case "setRecording":
        void deps.port.setRecording(c.on).catch(() => log("set-recording", { ok: false }));
        return;
      case "resync": {
        const l = link;
        if (l === null) return;
        l.sensorState().then(
          (r) => {
            log("resync", { ok: true, keys: r.acks.length });
            up({ type: "stateOk", gen: c.gen, acks: r.acks });
          },
          (e: unknown) => {
            const kind = callErrorKind(e);
            log("resync", { ok: false, error: kind });
            up({ type: "stateErr", gen: c.gen, kind });
          },
        );
        return;
      }
      case "push": {
        const l = link;
        if (l === null) return;
        l.sensorPush(c.params).then(
          (result) => {
            log("push", {
              ok: true,
              batches: c.params.batches.length,
              rejected: result.rejected.length,
            });
            up({ type: "pushOk", gen: c.gen, result });
          },
          (e: unknown) => {
            const kind = callErrorKind(e);
            log("push", { ok: false, batches: c.params.batches.length, error: kind });
            up({ type: "pushErr", gen: c.gen, kind });
          },
        );
        return;
      }
      case "persist":
        void deps.store.save(c.outbox).then(
          (ok) => {
            log("persist", { ok, entries: c.outbox.entries.length });
            up({ type: "persisted", ok });
          },
          () => {
            log("persist", { ok: false, entries: c.outbox.entries.length });
            up({ type: "persisted", ok: false });
          },
        );
        return;
      case "wakeAt":
        if (wakeTimer !== null) timers.clear(wakeTimer);
        wakeTimer = timers.set(
          () => {
            wakeTimer = null;
            up({ type: "tick" });
          },
          Math.max(0, c.at - now()),
        );
        return;
      case "note":
        log("note", {
          kind: c.note.kind,
          ...(c.note.kind === "halt" ? { halt: c.note.halt } : {}),
        });
        return;
    }
  };

  const onStatus = (gen: number, status: SensorLinkStatus): void => {
    if (gen !== linkGen) return;
    log("link", {
      status: status.kind,
      ...(status.kind === "stopped" ? { revoked: status.revoked } : {}),
    });
    if (status.kind === "up") up({ type: "linkUp" });
    else if (status.kind === "down") up({ type: "linkDown" });
    else {
      up({ type: "stopped", revoked: status.revoked });
      closeLink();
    }
  };

  /** Bring the link and the hold in line with what the state wants. */
  const reconcile = (): void => {
    if (disposed) return;
    const t = now();
    const wanted = wantLink(state, t);
    if (!wanted) {
      if (link !== null) {
        closeLink();
        up({ type: "linkDown" });
      }
      return;
    }
    if (link === null) {
      if (opening) return;
      if (t < openRetryAt) {
        scheduleReconcile(openRetryAt - t);
        return;
      }
      const target = state.uploader.target;
      if (target === null) return;
      opening = true;
      const gen = linkGen;
      // What the dial was asked for; the state may change before it lands.
      const dialedBackground = !active;
      const dialDiagnosis = diagnosis;
      void deps
        .openLink(target, { hold: wantHold(state), background: dialedBackground, diagnosis })
        .then(
          (opened) => {
            opening = false;
            if (gen !== linkGen || disposed || state.uploader.target !== target) {
              opened.release?.();
              void opened.link.close().catch(() => {});
              reconcile();
              return;
            }
            link = opened.link;
            release = opened.release;
            openBackoff = OPEN_BACKOFF_MIN_MS;
            unsubscribe = opened.link.onStatus((s) => onStatus(gen, s));
            // Reconcile the open against the state NOW, not at the dial
            // (Review — S5, second reviewer, finding 3): the person may have
            // tapped record, locked, or opened the app meanwhile, and
            // `onStatus` reports only changes, so a missed `linkUp` never comes.
            // The hold first, then suspend/resume (open ⇒ hold ⇒ suspend).
            if (wantHold(state) && release === null) release = link.holdWhile();
            if (!wantHold(state) && release !== null) releaseHold();
            if (active && dialedBackground) link.resume();
            else if (!active && !dialedBackground) link.suspend();
            log("open", { ok: true, held: release !== null, background: !active });
            // `openComputer` resolved after `initialize`: the link is up now,
            // unless it is suspended with no hold (its socket is closed).
            if (active || release !== null) up({ type: "linkUp" });
            else reconcile();
          },
          () => {
            opening = false;
            log("open", { ok: false, verdict: dialDiagnosis.current() });
            if (disposed) return;
            // An older target's dial failed: the current one still needs its
            // own (Review — S5, second reviewer, finding 7).
            if (gen !== linkGen) {
              reconcile();
              return;
            }
            if (dialDiagnosis.current() === "revoked") {
              up({ type: "stopped", revoked: true });
              return;
            }
            const jitter = 0.8 + 0.4 * random();
            openRetryAt = now() + Math.round(openBackoff * jitter);
            openBackoff = Math.min(OPEN_BACKOFF_MAX_MS, openBackoff * 2);
            reconcile();
          },
        );
      return;
    }
    // A live link: the hold follows the state.
    if (wantHold(state) && release === null) release = link.holdWhile();
    if (!wantHold(state) && release !== null) releaseHold();
    if (!state.recording && state.idleSince !== null) {
      scheduleReconcile(state.idleSince + SENSOR_LINK_IDLE_MS - t);
    }
  };

  const scheduleReconcile = (ms: number): void => {
    if (reconcileTimer !== null) timers.clear(reconcileTimer);
    reconcileTimer = timers.set(
      () => {
        reconcileTimer = null;
        reconcile();
      },
      Math.max(0, ms),
    );
  };

  const load = async (): Promise<void> => {
    if (loaded || loadingNow || disposed) return;
    if (loadTimer !== null) {
      timers.clear(loadTimer);
      loadTimer = null;
    }
    loadingNow = true;
    const result = await deps.store.load().finally(() => {
      loadingNow = false;
    });
    if (disposed || loaded) return;
    if (result.kind === "storage-locked") {
      // Logged once per locked spell, not on every retry.
      if (lockedLoads++ === 0) log("load", { result: "storage-locked" });
      // Before the first unlock (a BLE relaunch after a reboot) nobody may open
      // the app: retry on a timer, which fires whenever the app is awake for
      // its BLE deliveries (Review — S5, finding 3).
      loadTimer = timers.set(() => {
        loadTimer = null;
        void load();
      }, deps.loadRetryMs ?? LOAD_RETRY_MS);
      return;
    }
    loaded = true;
    log("load", {
      result: result.kind,
      entries: result.outbox.entries.length,
      ...(result.kind === "loaded" ? { invalid: result.invalid } : {}),
      ...(lockedLoads > 0 ? { lockedTries: lockedLoads } : {}),
    });
    up({ type: "loaded", outbox: result.outbox, persistence: result.persistence });
  };

  return {
    async start() {
      await deps.port.protect(deps.dir, { createDirectory: true }).then(
        (r) => log("protect", { protection: r.protection, excluded: r.excludedFromBackup }),
        () => log("protect", { ok: false }),
      );
      offPort = deps.port.addListener((event) => dispatch({ type: "port", event }));
      up({ type: "foreground", on: active });
      await load();
      const snapshot = await deps.port.state({ ask: false });
      dispatch({ type: "port", event: { type: "state", ...snapshot } });
    },
    setRecording(on) {
      dispatch({ type: "recording", on });
    },
    setTarget(id) {
      if (id === state.uploader.target) return;
      // Release, close, then the new target (F-S5-6): a late answer of the old
      // link is dropped by the uploader's generation.
      closeLink();
      diagnosis = createLinkDiagnoser();
      openBackoff = OPEN_BACKOFF_MIN_MS;
      openRetryAt = 0;
      up({ type: "target", id });
    },
    setFast(on) {
      up({ type: "fast", on });
    },
    setActive(next) {
      if (next === active) return;
      active = next;
      // The hold is reconciled BEFORE the suspend (open ⇒ hold ⇒ suspend).
      reconcile();
      if (link !== null) {
        if (active) link.resume();
        else link.suspend();
      }
      up({ type: "foreground", on: active });
      if (active) void load();
    },
    retryLoad: load,
    view: () => viewOf(state.uploader),
    state: () => state,
    async dispose() {
      closeLink();
      disposed = true;
      offPort?.();
      if (wakeTimer !== null) timers.clear(wakeTimer);
      if (reconcileTimer !== null) timers.clear(reconcileTimer);
      if (loadTimer !== null) timers.clear(loadTimer);
    },
  };
}
