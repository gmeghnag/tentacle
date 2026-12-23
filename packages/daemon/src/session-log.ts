/**
 * The daemon's side of `session/log` (docs/feat/session-log.md): an exact,
 * ordered log of a session's COMMITTED history, derived at the synchronous
 * points `HostedSession` already has (the cut, a history replacement, a head
 * swap). Pure: no I/O, no React, no clock of its own.
 *
 * Derivation (`commit`) is a reference diff of `messages[0, length)` against
 * the previous derivation's copy: messages are immutable values, so "changed"
 * ⇔ "another object at that index" (the plan's load-bearing assumption, pinned
 * by test D1). O(n) pointer compares, no stringify, no hashing: it runs inside
 * the steering window. A whole replacement (compaction, context reset) reuses
 * the SAME array, so it is never diffed: `replaced` starts a new segment and
 * RESETS the reference copy (F3). A shrink behind a cut — none exists today —
 * would still be logged (`truncate`), never lost.
 *
 * Reads are served ONLY from entries already derived — never from the live
 * array, which a concurrent request may observe mid-replacement. A checkpoint's
 * digest and every entry's size are computed lazily by the first read that
 * serves them, outside the steering window.
 *
 * Retention: the current segment and the previous one (F5 memory bound: their
 * entries reference the live message objects). A reader further behind is
 * `rebased` to the last `base`.
 */
import type { SessionCapabilities } from "@tentacle/agent";
import type {
  ChatMessage,
  SubagentBackgroundBody,
  SubagentEndBody,
  UnitEndBody,
  WorkflowEndBody,
  WorkflowStartBody,
  WorkflowStepBody,
} from "@tentacle/core";
import {
  type GuardVerdictBody,
  type KnownLogEntry,
  LOG_PAGE_MAX_CHARS,
  type LogBaseReason,
  type LogCursor,
  type LogResult,
  type LogWorkflowStepEntry,
  type SessionTitle,
  type Sha256,
  type StopReason,
  type UsageEntryBody,
  type WireChatMessage,
  appendEntryBody,
  digestOfDigests,
  isAppendEntry,
  messageDigest,
  replaceEntryBody,
  sanitizeUsageBody,
} from "@tentacle/protocol";
import type { AppRecord } from "./apps-records.ts";
import { toWireCapabilities } from "./mapping.ts";

/** One retained entry: its wire object (a checkpoint's built on first read) and its size, once known. */
export interface Slot {
  entry: KnownLogEntry | null;
  /** A checkpoint not served yet: the projection it asserts (immutable messages). */
  readonly lazy?: {
    readonly seq: number;
    readonly prev: string | null;
    readonly ts: number;
    readonly messages: readonly ChatMessage[];
  };
  size?: number;
}

/** Where a lineage continues from (`open{logBase}`): the client's head for the messages it seeded. */
export type LogBase = LogCursor;

/** What a `usage` entry carries (the round's facts, without its envelope; docs/feat/token-usage-log.md). */
export type UsageBody = UsageEntryBody;

export class SessionLog {
  private readonly slots: Slot[] = [];
  /** `seq` of `slots[0]`. */
  private firstSeq = 1;
  /** Index (in `slots`) of the current segment's `base`, and of the previous one (-1: none retained). */
  private current = 0;
  private previous = -1;
  /** The committed prefix as of the last derivation. */
  private ref: ChatMessage[] = [];
  /**
   * Each committed message's ARRIVAL time, parallel to `ref` (docs/fix/
   * mobile-open-at-end.md, slice B): epoch ms, `0` = not known (a message a
   * `base` re-logged was not received now — a reload or a compaction is not an
   * arrival). Append stamps the injected clock; a REPLACE keeps the first time
   * (editing a message is not receiving it); a truncate slices.
   */
  private times: number[] = [];
  private lastTitle: string | undefined;
  /** The digest of a message object (immutable: the object is the key). */
  private readonly digests = new WeakMap<object, string>();
  private nextSeq = 1;
  private lastId: string | null = null;
  /** The client head this incarnation was reseeded from (`open{logBase}`), if any. */
  private root: LogCursor | undefined;

  constructor(
    readonly inc: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** The first segment of this incarnation: a `base` + its messages, linked to `from` when the client gave one. */
  start(
    messages: readonly ChatMessage[],
    reason: LogBaseReason,
    from?: LogBase,
    turn?: string | null,
  ): void {
    if (from) {
      this.root = { seq: from.seq, id: from.id };
      this.firstSeq = from.seq + 1;
      this.nextSeq = from.seq + 1;
      this.lastId = from.id;
    }
    this.segment(messages, reason, turn);
  }

  /** A whole replacement (compaction, context reset): a new segment; the older-than-previous is dropped. */
  replaced(messages: readonly ChatMessage[], reason: LogBaseReason, turn?: string | null): void {
    this.segment(messages, reason, turn);
  }

  /** Derive the changes of `messages[0, length)` since the last derivation. Synchronous, O(length) compares. */
  commit(messages: readonly ChatMessage[], length: number): void {
    const old = this.ref.length;
    const shared = Math.min(old, length);
    for (let i = 0; i < shared; i++) {
      const message = messages[i];
      if (message !== undefined && message !== this.ref[i]) {
        this.push(replaceEntryBody(i, wire(message)));
      }
    }
    if (length < old) {
      this.push({ type: "truncate", critical: true, length });
    }
    for (let i = old; i < length; i++) {
      const message = messages[i];
      if (message !== undefined) {
        this.push(appendEntryBody(wire(message)));
      }
    }
    // Arrival times, in step with the derivation above (docs/fix/
    // mobile-open-at-end.md, slice B): a message REACHED the session when it was
    // appended; a replace (an edit, an annotation) is not a second arrival, and
    // a truncate drops what went with it.
    this.times = this.commitTimes(old, length);
    this.ref = messages.slice(0, length);
  }

  /** The next `times`, given the derivation's old/new prefix lengths. */
  private commitTimes(old: number, length: number): number[] {
    if (length <= old) {
      return this.times.slice(0, length);
    }
    const now = this.now();
    const next = this.times.slice(0, old);
    for (let i = old; i < length; i += 1) {
      next.push(now);
    }
    return next;
  }

  /**
   * The arrival times of `ref[start, end)` (docs/fix/mobile-open-at-end.md, slice
   * B): always the same length as the messages `snapshotPage` slices, so a client
   * can pair them by index. Clamped to the committed prefix.
   */
  timesOf(start: number, end: number): number[] {
    return this.times.slice(Math.max(0, start), Math.max(0, Math.min(end, this.times.length)));
  }

  /** A `title` entry when the wire title differs from the last one logged. */
  title(title: SessionTitle): void {
    const key = `${title.source}\u0000${title.text}`;
    if (key === this.lastTitle) {
      return;
    }
    this.lastTitle = key;
    this.push({ type: "title", title: { text: title.text, source: title.source } });
  }

  /**
   * The session's switches, the WHOLE state (docs/feat/session-capabilities.md
   * S3b): the caller logs it on every change and after a `base` when something
   * is off — the last one of a segment wins, none = everything on.
   */
  capabilities(state: SessionCapabilities): void {
    // A browser switch set live is RECORDED (B5b, Q2) — never restored from here.
    this.push({
      type: "capabilities",
      capabilities: toWireCapabilities(state, state.browser !== undefined),
    });
  }

  /**
   * The published apps' records, the WHOLE list (docs/fix/apps-down-on-exit.md):
   * on every change, and after a `base` while there is any. The last one wins.
   */
  apps(records: readonly AppRecord[]): void {
    this.push({ type: "apps", apps: records.map((record) => ({ ...record })) });
  }

  /**
   * One decision-guard verdict (docs/feat/decision-guard.md D7, R5.1): NOT
   * critical, projects nothing — the audit of an automatic yes put to the guard,
   * tied to the call it decided.
   */
  guard(body: GuardVerdictBody): void {
    this.push({ type: "guard", critical: false, ...body });
  }

  turnStart(turnId: string): void {
    this.push({ type: "turn_start", turnId });
  }

  turnEnd(turnId: string, stopReason: StopReason): void {
    this.push({ type: "turn_end", turnId, stopReason });
  }

  callStarted(callId: string): void {
    this.push({ type: "call_started", callId });
  }

  /** A sub-agent's `agent_task` call started it in the background (docs/feat/subagent-ledger-log.md). */
  subagentBackground(body: SubagentBackgroundBody): void {
    this.push({ type: "subagent_background", critical: false, ...body });
  }

  /** A background sub-agent ended (`report`: its capped work product). */
  subagentEnd(body: SubagentEndBody): void {
    this.push({ type: "subagent_end", critical: false, ...body });
  }

  /**
   * A workflow run started / one step execution ended / the run ended
   * (docs/feat/agent-workflows.md D4): NON-critical terminal facts. The body
   * comes from core's builders (`workflowStartBody`, …), which cap it and judge
   * it by the entry's schema, so the log never holds an entry a reader refuses.
   */
  workflowStart(body: WorkflowStartBody): void {
    this.push({ type: "workflow_start", critical: false, ...body });
  }

  workflowStep(body: WorkflowStepBody): void {
    this.push({ type: "workflow_step", critical: false, ...body });
  }

  workflowEnd(body: WorkflowEndBody): void {
    this.push({ type: "workflow_end", critical: false, ...body });
  }

  /**
   * An ENDED unit of work carried into the segment just started (docs/feat/a2a.md,
   * Unification §2): written only by the carry at a segment boundary, never at
   * the unit's end. NON-critical; the body comes from core's `unitEndBody`,
   * which caps it and judges it by the entry's schema.
   */
  unitEnd(body: UnitEndBody): void {
    this.push({ type: "unit_end", critical: false, ...body });
  }

  /**
   * One model round's measured spend (docs/feat/token-usage-log.md). NOT
   * critical and projects nothing: it is a fact about the conversation's cost,
   * not part of its history. An unmeasured field is absent, never 0.
   *
   * The body is SANITIZED against the entry's own schema first
   * (`sanitizeUsageBody`): a malformed known entry is fatal to every reader of
   * the log, so a field a provider reported oddly (a `null` cache count) is
   * dropped here rather than written — the file stays readable (fix round 1).
   */
  usage(body: UsageBody): void {
    const kept = sanitizeUsageBody(body);
    if (kept === null) {
      return;
    }
    this.push({ type: "usage", critical: false, ...kept });
  }

  /** Assert the projection here; its digest is computed by the first read that serves it. */
  checkpoint(): void {
    const seq = this.nextSeq++;
    const prev = this.lastId;
    this.lastId = `${this.inc}/${seq}`;
    this.slots.push({ entry: null, lazy: { seq, prev, ts: this.now(), messages: this.ref } });
  }

  /** The newest entry. */
  get tip(): LogCursor {
    return { seq: this.nextSeq - 1, id: this.lastId ?? "" };
  }

  /**
   * One page after `after` (a retained entry: same `seq` AND `id`), else from
   * the last `base` (`after` absent: a cold read; unknown, another lineage,
   * evicted: `rebased`). Pure over the retained entries; at least one entry
   * per page when any is due (a larger one travels alone).
   */
  read(after: LogCursor | undefined, maxChars: number, sha256: Sha256): LogResult {
    const budget = Math.max(1, Math.min(maxChars, LOG_PAGE_MAX_CHARS));
    let start = this.current;
    let rebased = false;
    if (after !== undefined) {
      const at = after.seq - this.firstSeq;
      const slot = at >= 0 && at < this.slots.length ? this.slots[at] : undefined;
      if (slot !== undefined && this.idOf(at) === after.id) {
        start = at + 1;
      } else {
        rebased = true;
      }
    }
    const entries: KnownLogEntry[] = [];
    let used = 0;
    let end = start;
    for (; end < this.slots.length; end++) {
      const slot = this.slots[end];
      if (slot === undefined) break;
      const entry = this.materialize(slot, sha256);
      slot.size ??= JSON.stringify(entry).length;
      if (entries.length > 0 && used + slot.size > budget) {
        break;
      }
      used += slot.size;
      entries.push(entry);
    }
    return {
      entries,
      more: end < this.slots.length,
      tip: this.tip,
      ...(rebased ? { rebased: true } : {}),
      // Entries from a base (cold or rebased): the head this incarnation was reseeded from.
      ...(start === this.current && this.root ? { root: this.root } : {}),
    };
  }

  /** The committed projection as of the last derivation (never mutated in place: each derivation replaces it). */
  get projection(): readonly ChatMessage[] {
    return this.ref;
  }

  /**
   * The retained entries after `after` as SLOT REFERENCES (the `serve`
   * persister's capture, docs/feat/session-log-serve-store.md §2): `after`
   * absent → from the last `base` (cold); unknown, evicted or of another
   * incarnation → from the last `base`, `rebased`. Never materializes a
   * checkpoint nor computes a size (it runs in the steering window): O(Δ)
   * references. A slot's entry is immutable once built, and a checkpoint's
   * is built from an immutable snapshot, so `materialize` later gives the same entry.
   */
  since(after?: LogCursor): {
    readonly slots: readonly Slot[];
    readonly head: LogCursor;
    readonly rebased: boolean;
  } {
    let start = this.current;
    let rebased = false;
    if (after !== undefined) {
      const at = after.seq - this.firstSeq;
      if (at >= 0 && at < this.slots.length && this.idOf(at) === after.id) {
        start = at + 1;
      } else {
        rebased = true;
      }
    }
    return { slots: this.slots.slice(start), head: this.tip, rebased };
  }

  private idOf(index: number): string {
    return `${this.inc}/${this.firstSeq + index}`;
  }

  /** A slot's wire entry (a checkpoint's digest computed here, once). */
  materialize(slot: Slot, sha256: Sha256): KnownLogEntry {
    if (slot.entry !== null) {
      return slot.entry;
    }
    const lazy = slot.lazy;
    if (lazy === undefined) {
      throw new Error("session log: an entry with no value");
    }
    const digests = lazy.messages.map((m) => {
      let d = this.digests.get(m);
      if (d === undefined) {
        d = messageDigest(wire(m), sha256);
        this.digests.set(m, d);
      }
      return d;
    });
    const seq = lazy.seq;
    const entry: KnownLogEntry = {
      type: "checkpoint",
      seq,
      id: `${this.inc}/${seq}`,
      ...(lazy.prev !== null ? { prev: lazy.prev } : {}),
      ts: lazy.ts,
      count: lazy.messages.length,
      digest: digestOfDigests(digests, sha256),
    };
    slot.entry = entry;
    return entry;
  }

  private segment(
    messages: readonly ChatMessage[],
    reason: LogBaseReason,
    turn: string | null | undefined,
  ): void {
    const baseIndex = this.slots.length;
    this.push({
      type: "base",
      critical: true,
      inc: this.inc,
      reason,
      count: messages.length,
      ...(turn ? { turn } : {}),
    });
    for (const message of messages) {
      this.push(appendEntryBody(wire(message)));
    }
    this.ref = messages.slice();
    // A base is not an arrival (docs/fix/mobile-open-at-end.md, slice B): every
    // message it re-logs was received earlier (or before this incarnation),
    // whichever `reason` brought it here, so none of them has a known time.
    this.times = messages.map(() => 0);
    // Every segment carries the title again (the caller logs it next): a cold
    // read from this base knows it.
    this.lastTitle = undefined;
    // Retention: the previous segment stays (a reader one segment behind reads
    // its tail exactly), anything older goes.
    if (this.previous >= 0) {
      const drop = this.current;
      this.slots.splice(0, drop);
      this.firstSeq += drop;
      this.previous = this.current - drop;
      this.current = baseIndex - drop;
    } else {
      this.previous = baseIndex === 0 ? -1 : this.current;
      this.current = baseIndex;
    }
  }

  /**
   * `session/workflow_step` (docs/feat/workflows-ui.md D1): the entry of ONE
   * step execution — the newest, or the `attempt`/`round` asked for. Scans the
   * RETAINED slots (the current segment and the previous one) newest-first, so
   * what compaction dropped is honestly `undefined` (the caller says "not
   * available") and never another step's text. Pure over the retained entries,
   * no await, no lock (§7).
   */
  workflowStepDetail(request: {
    readonly runId: string;
    readonly stepId: string;
    readonly attempt?: number;
    readonly round?: number;
  }): LogWorkflowStepEntry | undefined {
    for (let i = this.slots.length - 1; i >= 0; i--) {
      const slot = this.slots[i];
      if (slot === undefined) continue;
      const entry = slot.entry;
      // Only a materialized non-checkpoint slot can be a `workflow_step`: its
      // body is pushed whole (`push`), and a lazy slot is a message.
      if (entry === null || entry.type !== "workflow_step") continue;
      if (entry.runId !== request.runId || entry.stepId !== request.stepId) continue;
      if (request.attempt !== undefined && entry.attempt !== request.attempt) continue;
      if (request.round !== undefined && entry.round !== request.round) continue;
      return entry;
    }
    return undefined;
  }

  private push(body: DistributiveOmit<KnownLogEntry, "seq" | "id" | "prev" | "ts">): void {
    const seq = this.nextSeq++;
    const id = `${this.inc}/${seq}`;
    const entry = {
      ...body,
      seq,
      id,
      ...(this.lastId !== null ? { prev: this.lastId } : {}),
      ts: this.now(),
    } as KnownLogEntry;
    this.lastId = id;
    this.slots.push({ entry });
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** core `ChatMessage` is structurally the wire schema (the snapshot relies on it too). */
function wire(message: ChatMessage): WireChatMessage {
  return message as WireChatMessage;
}

/**
 * Replay entries from a `base` into a projection (tests; the client has its own
 * validating reader). Unknown or non-projecting types are ignored.
 */
export function replayFromBase(entries: readonly KnownLogEntry[]): ChatMessage[] {
  let projection: ChatMessage[] = [];
  for (const e of entries) {
    if (e.type === "base") projection = [];
    else if (isAppendEntry(e)) projection.push(e.message as ChatMessage);
    else if (e.type === "replace" || e.type === "media_replace")
      projection[e.index] = e.message as ChatMessage;
    else if (e.type === "truncate") projection.length = e.length;
  }
  return projection;
}
