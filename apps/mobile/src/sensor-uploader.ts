/**
 * The sensor uploader (docs/feat/mobile-sensors.md, Implementation — S5,
 * Design 4): a PURE reducer `stepUploader(state, event, now, rand) →
 * {state, commands}` (the `stepBridge` shape) that owns WHEN the phone's outbox
 * is resynced, persisted and pushed. React-free, no I/O, no timers, no
 * `Date.now()`: the shell (`sensor-recorder.ts`) runs the commands and feeds
 * the answers back.
 *
 * Rules that make the failure modes converge (each pinned by a test):
 * - **Resync before push, on every connection.** `linkUp` ⇒ `resync`, and
 *   nothing is pushed before its answer applies `resync(…, target)` — the
 *   precondition of core's target rule (Design 1b).
 * - **One push in flight.** `nextPush` sends a per-key contiguous prefix, so the
 *   daemon's high-water is exact.
 * - **Persist before push** (`durable`): only seqs a landed write covers are
 *   sent, under the target that write names. Otherwise a kill after a send would
 *   let new data reuse a seq the daemon holds, and it would be deduped as old.
 *   `memory` (a refused file, left untouched) pushes without a write — a reload
 *   starts with no target and re-sequences. `loading` (a read failure before the
 *   first unlock) never pushes and never writes; its appends wait in a pre-load
 *   outbox re-appended after the file's entries once it loads.
 * - **Only a LOCALLY invalid batch is ever dropped** (rev 1, finding 1). A
 *   remote `InvalidParams` on a locally valid push halves the count to isolate
 *   it, and on one batch stops (`error`) with the entry KEPT until `linkUp`.
 * - **`MethodNotFound` ⇒ `unsupported`**, retried at the next `linkUp` only.
 * - **`revoked` comes from the LINK** (`stopped` + its own diagnoser), never
 *   from `sensor/*` (rev 1, finding 4).
 * - **Every drop is reported**: `expire` spans, refused and rejected counts.
 */
import {
  type AppendInput,
  type DroppedSpan,
  type OutboxEntry,
  type OutboxState,
  ack,
  append,
  emptyOutbox,
  expire,
  nextPush,
  outboxKey,
  resync,
  validateBatch,
} from "@tentacle/core";
import {
  SENSOR_PUSH_MAX_BATCHES,
  SENSOR_PUSH_MAX_BYTES,
  SENSOR_PUSH_MAX_SOURCES,
  type SensorAck,
  type SensorBatch,
  SensorBatchSchema,
  type SensorInfo,
  SensorInfoSchema,
  type SensorPushParams,
  SensorPushParamsSchema,
  type SensorPushResult,
} from "@tentacle/protocol";

export const PUSH_INTERVAL_BACKGROUND_MS = 60_000;
export const PUSH_INTERVAL_ACTIVE_MS = 10_000;
/** Queued bytes that make a push due at once. */
export const PUSH_NOW_BYTES = 64 * 1024;
export const PERSIST_INTERVAL_MS = 30_000;
export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 60_000;
export const BUDGET_FLOOR_BYTES = 16 * 1024;
/** Retention: 24 h (umbrella §6) and at most 8 MiB. */
export const RETAIN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const RETAIN_MAX_BYTES = 8 * 1024 * 1024;
/** How many dropped spans the view keeps. */
export const DROPPED_KEEP = 20;

/** `durable`: the file loaded or was created. `memory`: refused file. `loading`: read failed. */
export type Persistence = "loading" | "memory" | "durable";

export type UploaderHalt = "unsupported" | "revoked" | "error";

export type UploaderPhase =
  | "loading"
  | "no-target"
  | "offline"
  | "resyncing"
  | "ok"
  | "sending"
  | "waiting"
  | UploaderHalt;

/** The error classes the shell maps a failed `sensor/*` call to. */
export type CallErrorKind =
  | "link"
  | "timeout"
  | "method-not-found"
  | "invalid-params"
  | "unauthorized"
  | "other";

export interface UploaderState {
  readonly outbox: OutboxState;
  /** Appends made while `loading` (never sent, never written). */
  readonly preload: OutboxState;
  readonly persistence: Persistence;
  readonly target: string | null;
  readonly linkUp: boolean;
  /** Bumped on every `linkUp`, `linkDown` and target change: an answer of an older one is ignored. */
  readonly gen: number;
  /** `sensor/state` answered on this connection. */
  readonly synced: boolean;
  readonly inFlight: null | {
    readonly kind: "state" | "push";
    readonly gen: number;
    readonly count: number;
    readonly bytes: number;
  };
  readonly halted: UploaderHalt | null;
  /** What the last landed write covers: per-key next seq and the target it names. */
  readonly persisted: {
    readonly nextSeq: Readonly<Record<string, number>>;
    readonly target?: string;
  } | null;
  readonly persisting: null | {
    readonly nextSeq: Readonly<Record<string, number>>;
    readonly target?: string;
    /** A re-sequencing resync ran while it was in flight: it covers nothing now. */
    readonly stale?: true;
  };
  /**
   * Left the foreground: write every change promptly until a write lands with
   * nothing left over (Review — S5, second reviewer, finding 11).
   */
  readonly bgFlush: boolean;
  /** The outbox changed since the last write was REQUESTED. */
  readonly dirty: boolean;
  readonly lastPersistAt: number;
  readonly persistRetryAt: number;
  readonly lastPushAt: number;
  /** The last push was full (a backlog): the next one is due at once. */
  readonly drain: boolean;
  readonly retryAt: number;
  readonly backoffMs: number;
  readonly budget: number;
  readonly maxBatches: number;
  readonly foreground: boolean;
  readonly fast: boolean;
  readonly sources: readonly SensorInfo[];
  readonly lastOkAt: number | null;
  readonly refused: number;
  readonly rejected: number;
  readonly notSaved: number;
  readonly dropped: readonly DroppedSpan[];
}

export type UploaderEvent =
  | {
      readonly type: "loaded";
      readonly outbox: OutboxState;
      readonly persistence: "durable" | "memory";
    }
  | { readonly type: "appended"; readonly inputs: readonly AppendInput[] }
  | { readonly type: "linkUp" }
  | { readonly type: "linkDown" }
  | { readonly type: "stopped"; readonly revoked: boolean }
  | { readonly type: "stateOk"; readonly gen: number; readonly acks: readonly SensorAck[] }
  | { readonly type: "stateErr"; readonly gen: number; readonly kind: CallErrorKind }
  | { readonly type: "pushOk"; readonly gen: number; readonly result: SensorPushResult }
  | { readonly type: "pushErr"; readonly gen: number; readonly kind: CallErrorKind }
  | { readonly type: "persisted"; readonly ok: boolean }
  | { readonly type: "target"; readonly id: string | null }
  | { readonly type: "foreground"; readonly on: boolean }
  | { readonly type: "fast"; readonly on: boolean }
  | { readonly type: "sources"; readonly sources: readonly SensorInfo[] }
  | { readonly type: "tick" };

export type UploaderNote =
  | {
      readonly kind: "refused";
      readonly sensor: string;
      readonly channel: string;
      readonly reason: string;
    }
  | { readonly kind: "bad-source"; readonly sensor: string }
  | { readonly kind: "rejected"; readonly count: number }
  | { readonly kind: "dropped"; readonly spans: readonly DroppedSpan[] }
  | { readonly kind: "not-saved" }
  | { readonly kind: "halt"; readonly halt: UploaderHalt; readonly why: string };

export type UploaderCommand =
  | { readonly type: "resync"; readonly gen: number }
  | { readonly type: "push"; readonly gen: number; readonly params: SensorPushParams }
  | { readonly type: "persist"; readonly outbox: OutboxState }
  | { readonly type: "wakeAt"; readonly at: number }
  | { readonly type: "note"; readonly note: UploaderNote };

export interface UploaderStep {
  readonly state: UploaderState;
  readonly commands: readonly UploaderCommand[];
}

export function emptyUploader(target: string | null = null): UploaderState {
  return {
    outbox: emptyOutbox(),
    preload: emptyOutbox(),
    persistence: "loading",
    target,
    linkUp: false,
    gen: 0,
    synced: false,
    inFlight: null,
    halted: null,
    persisted: null,
    persisting: null,
    dirty: false,
    lastPersistAt: Number.NEGATIVE_INFINITY,
    persistRetryAt: 0,
    lastPushAt: Number.NEGATIVE_INFINITY,
    drain: false,
    retryAt: 0,
    backoffMs: BACKOFF_MIN_MS,
    budget: SENSOR_PUSH_MAX_BYTES,
    maxBatches: SENSOR_PUSH_MAX_BATCHES,
    foreground: true,
    bgFlush: false,
    fast: false,
    sources: [],
    lastOkAt: null,
    refused: 0,
    rejected: 0,
    notSaved: 0,
    dropped: [],
  };
}

/** What S6 renders. S5 renders nothing. */
export interface UploaderView {
  readonly phase: UploaderPhase;
  readonly lastOkAt: number | null;
  readonly queued: number;
  readonly queuedBytes: number;
  readonly refused: number;
  readonly rejected: number;
  readonly notSaved: number;
  readonly dropped: readonly DroppedSpan[];
}

export function phaseOf(s: UploaderState): UploaderPhase {
  if (s.persistence === "loading") return "loading";
  if (s.target === null) return "no-target";
  if (s.halted !== null) return s.halted;
  if (!s.linkUp) return "offline";
  if (!s.synced) return "resyncing";
  if (s.inFlight?.kind === "push") return "sending";
  return s.outbox.entries.length > 0 ? "waiting" : "ok";
}

export function viewOf(s: UploaderState): UploaderView {
  const queue = s.persistence === "loading" ? s.preload : s.outbox;
  return {
    phase: phaseOf(s),
    lastOkAt: s.lastOkAt,
    queued: queue.entries.length,
    queuedBytes: queue.bytes,
    refused: s.refused,
    rejected: s.rejected,
    notSaved: s.notSaved,
    dropped: s.dropped,
  };
}

/** Re-append an entry's batch as a new input: its seq dropped, its `gapBefore` kept. */
function inputOf(batch: SensorBatch): AppendInput {
  return {
    sensor: batch.sensor,
    channel: batch.channel,
    t0: batch.t0,
    ...(batch.hz !== undefined ? { hz: batch.hz } : {}),
    ...(batch.dt !== undefined ? { dt: [...batch.dt] } : {}),
    ...(batch.dim !== undefined ? { dim: batch.dim } : {}),
    v: [...batch.v],
    ...(batch.gapBefore === true ? { gapBefore: true as const } : {}),
  };
}

function withBackoff(s: UploaderState, now: number, rand: number): UploaderState {
  const jitter = 0.8 + 0.4 * Math.min(1, Math.max(0, rand));
  return {
    ...s,
    retryAt: now + Math.round(s.backoffMs * jitter),
    backoffMs: Math.min(BACKOFF_MAX_MS, s.backoffMs * 2),
  };
}

function halt(
  s: UploaderState,
  h: UploaderHalt,
  why: string,
  out: UploaderCommand[],
): UploaderState {
  out.push({ type: "note", note: { kind: "halt", halt: h, why } });
  return { ...s, halted: h, inFlight: null };
}

/** Apply one event; then decide what is due. */
export function stepUploader(
  state: UploaderState,
  event: UploaderEvent,
  now: number,
  rand = 0.5,
): UploaderStep {
  const out: UploaderCommand[] = [];
  let s = state;
  switch (event.type) {
    case "loaded": {
      if (s.persistence !== "loading") break;
      let outbox = event.outbox;
      // The pre-load entries were never sent: re-appended AFTER the file's, so
      // they take seqs past every seq the file ever handed out.
      for (const entry of s.preload.entries) {
        outbox = append(outbox, inputOf(entry.batch), entry.addedAt).state;
      }
      const pendingGap = { ...outbox.pendingGap, ...s.preload.pendingGap };
      outbox = { ...outbox, pendingGap };
      s = {
        ...s,
        outbox,
        preload: emptyOutbox(),
        persistence: event.persistence,
        persisted:
          event.persistence === "durable"
            ? {
                nextSeq: event.outbox.nextSeq,
                ...(event.outbox.target !== undefined ? { target: event.outbox.target } : {}),
              }
            : null,
        dirty: s.preload.entries.length > 0 || Object.keys(s.preload.pendingGap).length > 0,
      };
      break;
    }
    case "appended": {
      if (event.inputs.length === 0) break;
      if (s.persistence === "loading") {
        let preload = s.preload;
        for (const input of event.inputs) preload = append(preload, input, now).state;
        const aged = expire(preload, now, {
          maxAgeMs: RETAIN_MAX_AGE_MS,
          maxBytes: RETAIN_MAX_BYTES,
        });
        s = reportDropped({ ...s, preload: aged.state }, aged.dropped, out);
        break;
      }
      let outbox = s.outbox;
      for (const input of event.inputs) outbox = append(outbox, input, now).state;
      s = { ...s, outbox, dirty: true };
      break;
    }
    case "linkUp": {
      // A new connection: the daemon's high-water must be learned again, and an
      // `unsupported`/`error` halt is retried exactly once per connection.
      s = {
        ...s,
        linkUp: true,
        gen: s.gen + 1,
        synced: false,
        inFlight: null,
        retryAt: 0,
        maxBatches: SENSOR_PUSH_MAX_BATCHES,
        halted: s.halted === "revoked" ? "revoked" : null,
      };
      break;
    }
    case "linkDown":
      s = { ...s, linkUp: false, gen: s.gen + 1, synced: false, inFlight: null };
      break;
    case "stopped":
      s = halt(
        { ...s, linkUp: false, gen: s.gen + 1, synced: false },
        event.revoked ? "revoked" : "error",
        event.revoked ? "revoked" : "link stopped",
        out,
      );
      break;
    case "target": {
      if (event.id === s.target) break;
      s = {
        ...s,
        target: event.id,
        gen: s.gen + 1,
        linkUp: false,
        synced: false,
        inFlight: null,
        halted: null,
        retryAt: 0,
        backoffMs: BACKOFF_MIN_MS,
      };
      break;
    }
    case "stateOk": {
      if (event.gen !== s.gen || s.inFlight?.kind !== "state" || s.target === null) break;
      // A resync to another target RE-SEQUENCES (core `resync`): the last
      // landed write — and one in flight — describe the old numbering, so
      // nothing is sendable until a write of the new one lands (Review — S5,
      // second reviewer, finding 9: X → Y → X reused seqs over other content).
      const resequenced = s.outbox.target !== s.target;
      s = {
        ...s,
        ...(resequenced
          ? {
              persisted: null,
              persisting: s.persisting === null ? null : { ...s.persisting, stale: true },
            }
          : {}),
        outbox: resync(s.outbox, event.acks, s.target),
        synced: true,
        inFlight: null,
        dirty: true,
        backoffMs: BACKOFF_MIN_MS,
        retryAt: 0,
      };
      break;
    }
    case "stateErr": {
      if (event.gen !== s.gen || s.inFlight?.kind !== "state") break;
      s = { ...s, inFlight: null };
      s = onCallError(s, event.kind, 1, 0, now, rand, out);
      break;
    }
    case "pushOk": {
      if (event.gen !== s.gen || s.inFlight?.kind !== "push") break;
      const full = s.inFlight.count >= s.maxBatches || s.inFlight.bytes * 2 > s.budget;
      const rejected = event.result.rejected.length;
      if (rejected > 0) out.push({ type: "note", note: { kind: "rejected", count: rejected } });
      s = {
        ...s,
        outbox: ack(s.outbox, event.result.acks),
        inFlight: null,
        dirty: true,
        lastOkAt: now,
        rejected: s.rejected + rejected,
        backoffMs: BACKOFF_MIN_MS,
        retryAt: 0,
        budget: Math.min(SENSOR_PUSH_MAX_BYTES, s.budget * 2),
        maxBatches: Math.min(SENSOR_PUSH_MAX_BATCHES, s.maxBatches * 2),
        drain: full,
      };
      break;
    }
    case "pushErr": {
      if (event.gen !== s.gen || s.inFlight?.kind !== "push") break;
      const { count, bytes } = s.inFlight;
      s = { ...s, inFlight: null };
      s = onCallError(s, event.kind, count, bytes, now, rand, out);
      break;
    }
    case "persisted": {
      const covered = s.persisting;
      s = { ...s, persisting: null };
      if (event.ok && covered !== null) {
        s = {
          ...s,
          ...(covered.stale === true
            ? {}
            : {
                persisted: {
                  nextSeq: covered.nextSeq,
                  ...(covered.target !== undefined ? { target: covered.target } : {}),
                },
              }),
          lastPersistAt: now,
          persistRetryAt: 0,
          bgFlush: s.bgFlush && s.dirty,
        };
      } else if (!event.ok) {
        out.push({ type: "note", note: { kind: "not-saved" } });
        s = { ...s, dirty: true, notSaved: s.notSaved + 1, persistRetryAt: now + s.backoffMs };
      }
      break;
    }
    case "foreground": {
      const leaving = s.foreground && !event.on;
      // The background transition writes what is queued (iOS may kill us
      // next), and keeps writing promptly until it has caught up.
      s = { ...s, foreground: event.on, bgFlush: event.on ? false : s.bgFlush || leaving };
      break;
    }
    case "fast":
      s = { ...s, fast: event.on };
      break;
    case "sources":
      s = { ...s, sources: event.sources };
      break;
    case "tick":
      break;
  }
  s = decide(s, now, out);
  return { state: s, commands: out };
}

function reportDropped(
  s: UploaderState,
  spans: readonly DroppedSpan[],
  out: UploaderCommand[],
): UploaderState {
  if (spans.length === 0) return s;
  out.push({ type: "note", note: { kind: "dropped", spans } });
  return { ...s, dropped: [...s.dropped, ...spans].slice(-DROPPED_KEEP) };
}

function onCallError(
  s: UploaderState,
  kind: CallErrorKind,
  count: number,
  bytes: number,
  now: number,
  rand: number,
  out: UploaderCommand[],
): UploaderState {
  switch (kind) {
    case "link":
    case "timeout": {
      // Due again as soon as the backoff ends (not one push interval later).
      let next = { ...withBackoff(s, now, rand), drain: true };
      if (kind === "timeout" && bytes > PUSH_NOW_BYTES) {
        next = { ...next, budget: Math.max(BUDGET_FLOOR_BYTES, Math.floor(next.budget / 2)) };
      }
      return next;
    }
    case "method-not-found":
      return halt(s, "unsupported", "sensor/* not served by this computer", out);
    case "invalid-params":
      // The push passed LOCAL validation, so the ends disagree (schema drift,
      // envelope): isolate by halving; one locally valid batch refused ⇒ stop,
      // the entry KEPT (never drained into `refused` by a remote refusal).
      if (count > 1) return { ...s, maxBatches: Math.max(1, Math.floor(count / 2)), drain: true };
      return halt(s, "error", "the computer refused a valid batch", out);
    case "unauthorized":
      // Only a non-device principal gets this on `sensor/*`: a wiring bug.
      return halt(s, "error", "sensor/* unauthorized", out);
    case "other":
      return { ...withBackoff(s, now, rand), drain: true };
  }
}

/** The entries a landed write covers, under the target it names. */
function sendable(s: UploaderState): OutboxState {
  if (s.persistence === "memory") return s.outbox;
  const p = s.persisted;
  if (p === null || p.target !== s.outbox.target) return { ...s.outbox, entries: [] };
  return {
    ...s.outbox,
    entries: s.outbox.entries.filter(
      (e) => e.batch.seq < (p.nextSeq[outboxKey(e.batch.sensor, e.batch.channel)] ?? 0),
    ),
  };
}

/** Local validation (rev 1, finding 1): drop only what fails HERE, with a gap marker. */
function refuseInvalid(s: UploaderState, out: UploaderCommand[]): UploaderState {
  const bad = new Set<OutboxEntry>();
  for (const entry of s.outbox.entries) {
    const shape = SensorBatchSchema.safeParse(entry.batch);
    const check = shape.success
      ? validateBatch(entry.batch)
      : { ok: false as const, reason: "schema" };
    if (!check.ok) {
      bad.add(entry);
      out.push({
        type: "note",
        note: {
          kind: "refused",
          sensor: entry.batch.sensor,
          channel: entry.batch.channel,
          reason: check.reason,
        },
      });
    }
  }
  if (bad.size === 0) return s;
  // The key's NEXT queued batch after a refused one carries the gap; with none
  // queued yet, the key's next append does (pendingGap).
  const owed = new Set<string>();
  const entries: OutboxEntry[] = [];
  for (const e of s.outbox.entries) {
    const key = outboxKey(e.batch.sensor, e.batch.channel);
    if (bad.has(e)) {
      owed.add(key);
      continue;
    }
    if (owed.has(key)) {
      owed.delete(key);
      entries.push({ ...e, batch: { ...e.batch, gapBefore: true as const } });
    } else {
      entries.push(e);
    }
  }
  const pendingGap = { ...s.outbox.pendingGap };
  for (const key of owed) pendingGap[key] = true;
  return {
    ...s,
    outbox: {
      ...s.outbox,
      entries,
      pendingGap,
      bytes: entries.reduce((sum, e) => sum + JSON.stringify(e.batch).length, 0),
    },
    refused: s.refused + bad.size,
    dirty: true,
  };
}

function validSources(s: UploaderState, out: UploaderCommand[]): SensorInfo[] {
  const kept: SensorInfo[] = [];
  for (const source of s.sources) {
    if (kept.length >= SENSOR_PUSH_MAX_SOURCES) break;
    const parsed = SensorInfoSchema.safeParse(source);
    if (parsed.success) kept.push(parsed.data);
    else out.push({ type: "note", note: { kind: "bad-source", sensor: String(source.sensor) } });
  }
  return kept;
}

function pushInterval(s: UploaderState): number {
  return s.foreground || s.fast ? PUSH_INTERVAL_ACTIVE_MS : PUSH_INTERVAL_BACKGROUND_MS;
}

/**
 * The wall clock went BACK (the person, or a network time fix): a stamp in the
 * future would hold pushes and writes for as long as the jump (Review — S5,
 * second reviewer, finding 10). A future "last" stamp is forgotten; a future
 * retry is capped at the longest backoff from now.
 */
function clockBack(s: UploaderState, now: number): UploaderState {
  const cap = now + BACKOFF_MAX_MS;
  if (s.lastPushAt <= now && s.lastPersistAt <= now && s.retryAt <= cap && s.persistRetryAt <= cap)
    return s;
  return {
    ...s,
    lastPushAt: s.lastPushAt > now ? Number.NEGATIVE_INFINITY : s.lastPushAt,
    lastPersistAt: s.lastPersistAt > now ? Number.NEGATIVE_INFINITY : s.lastPersistAt,
    retryAt: Math.min(s.retryAt, cap),
    persistRetryAt: Math.min(s.persistRetryAt, cap),
  };
}

/** What is due now, and when to wake next. */
function decide(state: UploaderState, now: number, out: UploaderCommand[]): UploaderState {
  let s = clockBack(state, now);
  const wakes: number[] = [];
  const connected =
    s.target !== null && s.linkUp && s.halted === null && s.persistence !== "loading";

  // 1. Resync first on every connection.
  if (connected && !s.synced && s.inFlight === null) {
    if (now >= s.retryAt) {
      s = { ...s, inFlight: { kind: "state", gen: s.gen, count: 0, bytes: 0 } };
      out.push({ type: "resync", gen: s.gen });
    } else {
      wakes.push(s.retryAt);
    }
  }

  // 2. Is a push due?
  const pushDue = (x: UploaderState): boolean =>
    x.outbox.entries.length > 0 &&
    (x.drain || x.outbox.bytes >= PUSH_NOW_BYTES || now >= x.lastPushAt + pushInterval(x));
  const canPush = connected && s.synced && s.inFlight === null;

  // 3. Persist: before a due push (durable), at most every 30 s otherwise, and
  //    on the background transition. Retention runs before each write.
  if (s.persistence === "durable" && s.dirty && s.persisting === null) {
    const wantForPush =
      canPush && pushDue(s) && sendable(s).entries.length < s.outbox.entries.length;
    const periodic = s.bgFlush || now >= s.lastPersistAt + PERSIST_INTERVAL_MS;
    if ((wantForPush || periodic) && now >= s.persistRetryAt) {
      const aged = expire(s.outbox, now, {
        maxAgeMs: RETAIN_MAX_AGE_MS,
        maxBytes: RETAIN_MAX_BYTES,
      });
      s = reportDropped({ ...s, outbox: aged.state }, aged.dropped, out);
      const snapshot = s.outbox;
      s = {
        ...s,
        dirty: false,
        persisting: {
          nextSeq: snapshot.nextSeq,
          ...(snapshot.target !== undefined ? { target: snapshot.target } : {}),
        },
      };
      out.push({ type: "persist", outbox: snapshot });
    } else if (now < s.persistRetryAt) {
      wakes.push(s.persistRetryAt);
    } else {
      wakes.push(s.lastPersistAt + PERSIST_INTERVAL_MS);
    }
  } else if (s.persistence !== "durable" && s.persistence !== "loading") {
    // `memory`: retention still runs (bounded queue), no write.
    const aged = expire(s.outbox, now, { maxAgeMs: RETAIN_MAX_AGE_MS, maxBytes: RETAIN_MAX_BYTES });
    s = reportDropped({ ...s, outbox: aged.state }, aged.dropped, out);
  }

  // 4. Push.
  if (canPush && s.outbox.entries.length > 0) {
    if (now < s.retryAt) {
      wakes.push(s.retryAt);
    } else if (!pushDue(s)) {
      wakes.push(s.lastPushAt + pushInterval(s));
    } else {
      s = refuseInvalid(s, out);
      const push = nextPush(sendable(s), s.budget, s.maxBatches);
      if (push.batches.length > 0) {
        const params: SensorPushParams = {
          sentAt: Math.max(0, Math.round(now)),
          sources: validSources(s, out),
          batches: push.batches,
        };
        if (SensorPushParamsSchema.safeParse(params).success) {
          s = {
            ...s,
            inFlight: { kind: "push", gen: s.gen, count: push.batches.length, bytes: push.bytes },
            lastPushAt: now,
            drain: false,
          };
          out.push({ type: "push", gen: s.gen, params });
        } else {
          s = halt(s, "error", "a push failed local validation", out);
        }
      }
      // Nothing sendable yet (waiting for a write to land): the `persisted`
      // event re-runs this decision.
    }
  }

  const next = wakes.filter((t) => Number.isFinite(t) && t > now);
  if (next.length > 0) out.push({ type: "wakeAt", at: Math.min(...next) });
  return s;
}
