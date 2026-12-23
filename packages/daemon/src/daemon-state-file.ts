/**
 * The `serve` daemon's state file, `<uid>.state.json`, and how a session is
 * rebuilt from it and its log `<uid>.jsonl` (docs/feat/session-log-serve-store.md).
 * Pure: no I/O, no clock — the persister and the store supply both.
 *
 * The log (`session-log-file.ts`, the laptop's format) holds the committed
 * history; the state file holds everything else a reload needs (the turn and
 * its pending asks, the idempotency keys, the title, the archive stamp) plus
 * the log entry it was captured at (`logHead`) and the OVERLAY: `k`, the
 * length of the prefix the capture shares with the log's projection, and
 * `tail`, the captured messages after it (a prompt accepted but not committed
 * yet; an in-place annotation). The state file is written AFTER the log, so
 * it is the unit's commit marker: a reload folds the log only THROUGH
 * `logHead` (entries after it belong to a capture that never landed). A
 * `logHead` the log does not hold (a crash after a rewrite's rename, before
 * its state file) cannot be paired: the log's last segment is loaded, and the
 * turn is never resumed (`paired: false`, FM 4).
 *
 * Versioned on its own (`DAEMON_STATE_VERSION`), apart from the log's header
 * and the wire: an unknown version is refused and the files are left as they are.
 *
 * A version-6 file is not the daemon's state at all: it is an OWNERSHIP MARKER
 * (`OwnerMarker`, docs/feat/remote-access-u0a.md) naming which writer owns the
 * session — no history, no turn, no switches. The daemon's own saves stay v1–v5
 * and mean "the daemon's"; `session-owner.ts` reads the ownership from that.
 */
import type { RecordTitle } from "@tentacle/agent";
import { RECORD_TITLE_MAX } from "@tentacle/agent";
import {
  type ChatMessage,
  type ScheduledJob,
  subagentLoadNotes,
  unitsFromSegment,
  workflowLoadNotes,
} from "@tentacle/core";
import {
  AttachmentsSchema,
  ChatMessageSchema,
  type HandoverCarry,
  type LogCursor,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MessageMediaSchema,
  type ReturnedEntry,
  ScheduledJobSchema,
  hasAttachments,
} from "@tentacle/protocol";
import { z } from "zod";
import { type AppRecord, parseAppRecords } from "./apps-records.ts";
import {
  type DaemonSessionRecord,
  type PendingPermission,
  type PersistedTurn,
  type PersistedTurnKey,
  type SteerExtra,
  type UntrustedMark,
  hasQueuedMedia,
  hasUntrusted,
} from "./persisted-session.ts";
import { parseScheduleRecords } from "./schedules-view.ts";
import {
  type ParsedLogFile,
  currentSegment,
  entriesThrough,
  foldThrough,
  lastCapabilities,
  tipEntry,
  titleOf,
} from "./session-log-file.ts";

/** The state file's `format` tag. */
export const DAEMON_STATE_FORMAT = "tentacle-daemon-state";
/**
 * The state file's own version (separate from the log header's and the wire's).
 *
 * 1: no image refs anywhere in the file.
 * 2: some `tail` message carries image refs (`attachments`), written only when
 *    it does. The bump exists for the SAME reason as the media log entry types
 *    (AGENTS §7, "never half-loads"): an older build's `ChatMessageSchema`
 *    strips `attachments` silently, so a v1-stamped file with refs in its tail
 *    would reload as a plain message — a half-load. Stamping 2 makes that
 *    build refuse the ONE session loudly and leave its files untouched, and
 *    keeps every session without images readable by both.
 */
export const DAEMON_STATE_VERSION = 2;
/** The version a state file without image refs is written as (readable by every build). */
export const DAEMON_STATE_VERSION_NO_MEDIA = 1;
/**
 * 3: the file carries `schedules` (docs/feat/cron-tool.md D6, owner Q8), written
 * only when it does; it may carry image refs too. Same reason as 2: an older
 * build would DROP the table silently and rewrite the file without it — losing
 * the user's wake-ups. Stamped 3, that build refuses the one session loudly and
 * leaves its files untouched; every session without schedules stays 1 or 2.
 */
export const DAEMON_STATE_VERSION_SCHEDULES = 3;
/**
 * 4: some schedule starts a WORKFLOW or is of kind `daily`
 * (docs/feat/agent-workflows.md slice 10), written only then. A v3 reader keeps
 * such a job but DROPS its `target` — it would fire the job's label as a model
 * turn. Stamped 4, that build refuses the one session loudly instead.
 */
export const DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES = 4;
/**
 * 5: the file carries `apps`, the session's published public pages
 * (docs/feat/session-apps-publish.md D8), written only then; it may carry
 * anything an earlier version does. An older build would DROP them and rewrite
 * the file — leaving a public page nobody renews or can stop from this session.
 * Stamped 5, that build refuses the one session loudly instead.
 */
export const DAEMON_STATE_VERSION_APPS = 5;
/**
 * 6: an OWNERSHIP MARKER (docs/feat/remote-access-u0a.md): the file names
 * which writer owns the session and carries no daemon state at all. Written
 * beside a log by the hand-over, never by the daemon's own save (its units stay
 * 1-5, which mean "the daemon's").
 */
export const DAEMON_STATE_VERSION_OWNER = 6;
/**
 * 7: the daemon's own state carrying `untrusted` (docs/feat/web-grant-core.md
 * §5), the browser-started turn marks, written only then; it may carry anything
 * v1–v5 does. An older build would DROP the mark and auto-answer a browser's
 * resumed turn as the computer. Stamped 7, that build refuses the one session
 * loudly instead.
 */
export const DAEMON_STATE_VERSION_UNTRUSTED = 7;
/**
 * 8: a queued steer (`turn.steeringExtra`) or a returned row carries images /
 * files (docs/feat/attachments-mid-turn.md D5), written ONLY then; it may carry
 * anything v1–v5 and v7 do. An older build's parser would strip them and
 * restore the steer as plain text — a half-load. Stamped 8, that build refuses
 * the one session loudly instead. (A sidecar version, not a log entry type: the
 * log's `media_message` is unchanged.)
 */
export const DAEMON_STATE_VERSION_QUEUED_MEDIA = 8;
/**
 * 9: an OWNERSHIP MARKER that also CARRIES a hand-over `carry` (the armed
 * scheduled wakes and the auto-accept that move with the session,
 * docs/feat/hop-carry-schedules.md D2). Written ONLY when the carry is
 * non-empty; an empty one stays v6 byte-identical. An older build reads v9 as
 * an unknown version and refuses every write, its files untouched.
 */
export const DAEMON_STATE_VERSION_OWNER_CARRY = 9;
/**
 * 10: the session's auto-accept is `guarded` (docs/feat/decision-guard.md R4.1),
 * in the daemon's own state (`autoAccept: "guarded"`) OR in an ownership
 * marker's carry (`carry.autoAccept: "guarded"`); written ONLY then, above every
 * other rung, and it may carry anything v1–v9 does. An older build would read
 * the value as plain auto-accept — or, today's, as off: either way not the
 * guard. Stamped 10, every older build refuses the file loudly, untouched, and
 * a marker is `unknown` to both sides until a v10 build takes it.
 */
export const DAEMON_STATE_VERSION_GUARDED = 10;
/** The versions this build READS (a tail without refs is equally valid as either). */
export const DAEMON_STATE_VERSIONS: readonly number[] = [
  DAEMON_STATE_VERSION_NO_MEDIA,
  DAEMON_STATE_VERSION,
  DAEMON_STATE_VERSION_SCHEDULES,
  DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES,
  DAEMON_STATE_VERSION_APPS,
  DAEMON_STATE_VERSION_OWNER,
  DAEMON_STATE_VERSION_UNTRUSTED,
  DAEMON_STATE_VERSION_QUEUED_MEDIA,
  DAEMON_STATE_VERSION_OWNER_CARRY,
  DAEMON_STATE_VERSION_GUARDED,
];

/** Which writer class owns a session on disk. */
export type SessionOwner = "daemon" | "laptop";

/** A v6 state file: ownership only, no conversation state (U0a). */
export interface OwnerMarker {
  readonly format: typeof DAEMON_STATE_FORMAT;
  readonly schemaVersion:
    | typeof DAEMON_STATE_VERSION_OWNER
    | typeof DAEMON_STATE_VERSION_OWNER_CARRY
    | typeof DAEMON_STATE_VERSION_GUARDED;
  /** The hand-over's carry, when this marker moved one (v9 only; never empty). */
  readonly carry?: HandoverCarry;
  readonly id: string;
  readonly host: SessionOwner;
  readonly logHead: LogCursor;
  readonly title?: string | RecordTitle;
}

/** What a state file is: the daemon's own state, or an ownership marker. */
export type StateFile =
  | { readonly kind: "unit"; readonly sidecar: DaemonSidecar }
  | { readonly kind: "marker"; readonly marker: OwnerMarker };

/** Whether a table holds v4 content (a workflow target or a `daily` job). */
export function hasWorkflowSchedules(table: readonly ScheduledJob[] | undefined): boolean {
  return (table ?? []).some((job) => job.target !== undefined || job.kind === "daily");
}

/** The state file, as written (compact JSON, one object). */
export interface DaemonSidecar {
  readonly format: typeof DAEMON_STATE_FORMAT;
  /** `1` without image refs in the tail, `2` when some tail message carries them. */
  readonly schemaVersion: number;
  readonly id: string;
  /** The log entry this state was captured at: the loader reads the log only through it. */
  readonly logHead: LogCursor;
  /** How many leading messages the capture shares with the log's projection at `logHead`. */
  readonly k: number;
  /** The captured messages after those `k` (the overlay). */
  readonly tail: readonly ChatMessage[];
  readonly lastActiveAt: number;
  /** The last conversation change (never the write time). */
  readonly updatedAt: number;
  /** In the record's form (`encodeTitle`): authoritative for the daemon (the log's `title` entries are for readers). */
  readonly title: string | RecordTitle;
  readonly turns: readonly PersistedTurnKey[];
  readonly enqueueIds: readonly string[];
  readonly returned: readonly ReturnedEntry[];
  readonly turn?: PersistedTurn;
  readonly archivedAt?: number;
  readonly head?: number;
  /**
   * The session's auto-accept, present ONLY when on (docs/feat/session-auto-accept.md
   * D3): absent = off, so a file this build writes without it stays readable by
   * an older one, and a damaged or unknown value never yields ON (the same
   * fail-closed rule as the laptop's shared-auto-accept file). `"guarded"`
   * only in a v10 file (docs/feat/decision-guard.md R4.1).
   */
  readonly autoAccept?: true | "guarded";
  /**
   * When the session was pinned (docs/feat/mobile-session-actions.md), present
   * ONLY when pinned: an older build ignores it (a lost pin, nothing else), and
   * a malformed value loads as not pinned — never a refusal.
   */
  readonly pinnedAt?: number;
  /** The scheduled wakes, present ONLY when there is one (and then the file is v3). */
  readonly schedules?: readonly ScheduledJob[];
  /** The published apps, present ONLY when there is one (and then the file is v5). */
  readonly apps?: readonly AppRecord[];
  /** The browser-started turn marks, present ONLY when non-empty (and then the file is v7). */
  readonly untrusted?: UntrustedMark;
}

/** The length of the prefix `a` and `b` share BY REFERENCE (messages are immutable values). */
export function sharedPrefix(a: readonly ChatMessage[], b: readonly ChatMessage[]): number {
  const n = Math.min(a.length, b.length);
  let k = 0;
  while (k < n && a[k] === b[k]) k++;
  return k;
}

/** The state file of `record` (its overlay computed against `record.logged`, by reference). */
export function sidecarOf(record: DaemonSessionRecord): DaemonSidecar {
  const k = sharedPrefix(record.logged, record.messages);
  const tail = record.messages.slice(k);
  const schedules = record.schedules !== undefined && record.schedules.length > 0;
  const apps = record.apps !== undefined && record.apps.length > 0;
  const untrusted = hasUntrusted(record.untrusted);
  const queuedMedia = hasQueuedMedia(record.turn, record.returned);
  return {
    format: DAEMON_STATE_FORMAT,
    // v8 exactly when a queued steer / returned row carries images or files,
    // else v7 exactly when it carries an untrusted mark, else v5 exactly when it
    // carries apps, else v3/v4 exactly when it carries schedules, else v2
    // exactly when a tail message carries refs: a file with none is readable
    // by every build, which is the whole point of the split.
    // v10 first, above every rung, exactly when the switch is `guarded`
    // (decision-guard R4.1): an off/on file stays byte-identical to an older build's.
    schemaVersion:
      record.autoAccept === "guarded"
        ? DAEMON_STATE_VERSION_GUARDED
        : queuedMedia
          ? DAEMON_STATE_VERSION_QUEUED_MEDIA
          : untrusted
            ? DAEMON_STATE_VERSION_UNTRUSTED
            : apps
              ? DAEMON_STATE_VERSION_APPS
              : hasWorkflowSchedules(record.schedules)
                ? DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES
                : schedules
                  ? DAEMON_STATE_VERSION_SCHEDULES
                  : tail.some(hasAttachments)
                    ? DAEMON_STATE_VERSION
                    : DAEMON_STATE_VERSION_NO_MEDIA,
    id: record.id,
    logHead: { seq: record.logHead.seq, id: record.logHead.id },
    k,
    tail,
    lastActiveAt: record.lastActiveAt,
    updatedAt: record.updatedAt,
    title: record.title,
    turns: record.turns,
    enqueueIds: record.enqueueIds,
    returned: record.returned,
    ...(record.turn ? { turn: record.turn } : {}),
    ...(record.archivedAt !== undefined ? { archivedAt: record.archivedAt } : {}),
    ...(record.head !== undefined ? { head: record.head } : {}),
    ...(record.autoAccept === "on" ? { autoAccept: true as const } : {}),
    ...(record.autoAccept === "guarded" ? { autoAccept: "guarded" as const } : {}),
    ...(record.pinnedAt !== undefined ? { pinnedAt: record.pinnedAt } : {}),
    ...(schedules ? { schedules: record.schedules } : {}),
    ...(apps ? { apps: record.apps } : {}),
    ...(untrusted && record.untrusted
      ? { untrusted: { turns: [...record.untrusted.turns], chain: record.untrusted.chain } }
      : {}),
  };
}

/** A well-formed `untrusted` value (copied), or null. */
function untrustedMark(value: unknown): UntrustedMark | null {
  if (!isObject(value) || !isStringArray(value.turns) || typeof value.chain !== "boolean") {
    return null;
  }
  if (Object.keys(value).some((key) => key !== "turns" && key !== "chain")) {
    return null;
  }
  return { turns: [...value.turns], chain: value.chain };
}

/** The state file's text. */
export function encodeSidecar(sidecar: DaemonSidecar): string {
  return `${JSON.stringify(sidecar)}\n`;
}

type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isWireStamp = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const STOP_REASONS = new Set([
  "end_turn",
  "max_tokens",
  "max_iterations",
  "max_token_budget",
  "cancelled",
  "error",
]);
const RETURN_CAUSES = new Set(["cancelled", "failed", "ended"]);
const TITLE_KEYS = new Set(["text", "source"]);

function turnEndProblem(end: unknown): string | null {
  if (!isObject(end) || typeof end.stopReason !== "string" || !STOP_REASONS.has(end.stopReason)) {
    return "has an invalid end";
  }
  if (end.error !== undefined) {
    const e = end.error;
    if (!isObject(e) || typeof e.message !== "string") {
      return "has an invalid end error";
    }
    if (e.code !== undefined && !Number.isInteger(e.code)) {
      return "has an invalid end error code";
    }
  }
  if (end.delivered !== undefined && typeof end.delivered !== "boolean") {
    return "has an invalid end delivered";
  }
  return null;
}

function pendingEntryOk(p: unknown): p is PendingPermission {
  return (
    isObject(p) &&
    typeof p.toolCallId === "string" &&
    typeof p.tool === "string" &&
    typeof p.resumable === "boolean" &&
    isFiniteNumber(p.requestedAt) &&
    (p.groupStart === undefined || typeof p.groupStart === "string")
  );
}

/** One id per steer, a non-empty pending list, a non-empty `inFlight`: anything else is not ours. */
function turnProblem(turn: unknown, version: number): string | null {
  if (!isObject(turn) || typeof turn.turnId !== "string" || !isStringArray(turn.steering)) {
    return '"turn" is malformed';
  }
  if (turn.steeringExtra !== undefined) {
    // Only v8 carries a steer's images / files (a malformed list refuses the
    // file: dropping it would restore the steer as plain text).
    if (version !== DAEMON_STATE_VERSION_QUEUED_MEDIA && version !== DAEMON_STATE_VERSION_GUARDED) {
      return `a schemaVersion ${version} state file carries "turn.steeringExtra" (it must be ${DAEMON_STATE_VERSION_QUEUED_MEDIA})`;
    }
    if (
      !Array.isArray(turn.steeringExtra) ||
      turn.steeringExtra.length !== turn.steering.length ||
      !turn.steeringExtra.every((e) => queuedExtra(e) !== null)
    ) {
      return '"turn.steeringExtra" is malformed';
    }
  }
  if (!isStringArray(turn.steeringIds) || turn.steeringIds.length !== turn.steering.length) {
    return '"turn.steeringIds" is malformed';
  }
  if (
    turn.pending !== undefined &&
    (!Array.isArray(turn.pending) ||
      turn.pending.length === 0 ||
      !turn.pending.every((p) => pendingEntryOk(p)))
  ) {
    return '"turn.pending" is malformed';
  }
  if (
    turn.inFlight !== undefined &&
    (!isStringArray(turn.inFlight) || turn.inFlight.length === 0)
  ) {
    return '"turn.inFlight" is malformed';
  }
  return null;
}

/** A string, or a chosen title with exactly `text` (non-empty, bounded) and `source` model|user. */
function titleProblem(title: unknown): string | null {
  if (typeof title === "string") {
    return null;
  }
  if (!isObject(title)) {
    return '"title" is not a string or a chosen title';
  }
  const extra = Object.keys(title).find((key) => !TITLE_KEYS.has(key));
  if (extra !== undefined) {
    return `"title" has unknown key "${extra}"`;
  }
  if (typeof title.text !== "string" || title.text === "" || title.text.length > RECORD_TITLE_MAX) {
    return '"title" has an invalid text';
  }
  if (title.source !== "model" && title.source !== "user") {
    return '"title" has an invalid source';
  }
  return null;
}

/** A queued row's `attachments` / `media` (copied, `{}` when none), or null when malformed. */
function queuedExtra(value: unknown): SteerExtra | null {
  if (!isObject(value) || Object.keys(value).some((k) => k !== "attachments" && k !== "media")) {
    return null;
  }
  const attachments =
    value.attachments === undefined ? undefined : AttachmentsSchema.safeParse(value.attachments);
  const media =
    value.media === undefined
      ? undefined
      : z.array(MessageMediaSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).safeParse(value.media);
  if (attachments?.success === false || media?.success === false) {
    return null;
  }
  return {
    ...(attachments?.success ? { attachments: attachments.data } : {}),
    ...(media?.success ? { media: media.data } : {}),
  };
}

/** Well-formed returned rows (copied), or null (rows with images / files only in a v8 file). */
function returnedRows(value: unknown, version: number): ReturnedEntry[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const rows: ReturnedEntry[] = [];
  for (const row of value) {
    if (
      !isObject(row) ||
      typeof row.id !== "string" ||
      row.id === "" ||
      typeof row.text !== "string" ||
      typeof row.cause !== "string" ||
      !RETURN_CAUSES.has(row.cause)
    ) {
      return null;
    }
    const extra = queuedExtra({ attachments: row.attachments, media: row.media });
    const carries = row.attachments !== undefined || row.media !== undefined;
    // An image-only row has no text; a text-less row with nothing else is not a row.
    if (
      extra === null ||
      (carries &&
        version !== DAEMON_STATE_VERSION_QUEUED_MEDIA &&
        version !== DAEMON_STATE_VERSION_GUARDED) ||
      (row.text === "" && !carries)
    ) {
      return null;
    }
    rows.push({
      id: row.id,
      text: row.text,
      ...(extra.attachments ? { attachments: [...extra.attachments] } : {}),
      ...(extra.media ? { media: [...extra.media] } : {}),
      cause: row.cause as ReturnedEntry["cause"],
    });
  }
  return rows;
}

/**
 * Parse a state file's text for session `id`: loud on anything it does not
 * know (another format, an unknown `schemaVersion`, a malformed field) — the
 * caller then leaves both files as they are and never writes them.
 */
/** The text of an ownership marker for `marker` (compact JSON plus a newline, like `encodeSidecar`). */
export function encodeOwnerMarker(marker: Omit<OwnerMarker, "format" | "schemaVersion">): string {
  const carried =
    marker.carry !== undefined &&
    ((marker.carry.schedules?.length ?? 0) > 0 || marker.carry.mode !== undefined);
  const guarded = marker.carry?.mode === "guarded";
  return `${JSON.stringify({
    format: DAEMON_STATE_FORMAT,
    // v10 first exactly when the carry holds `guarded` (decision-guard R4.1).
    schemaVersion: guarded
      ? DAEMON_STATE_VERSION_GUARDED
      : carried
        ? DAEMON_STATE_VERSION_OWNER_CARRY
        : DAEMON_STATE_VERSION_OWNER,
    id: marker.id,
    host: marker.host,
    logHead: { seq: marker.logHead.seq, id: marker.logHead.id },
    ...(marker.title !== undefined ? { title: marker.title } : {}),
    ...(carried && marker.carry !== undefined ? { carry: diskCarry(marker.carry) } : {}),
  })}\n`;
}

/**
 * The carry's ON-DISK shape (decision-guard R4.1), decoupled from the wire's
 * `HandoverCarry`: v9's `autoAccept: true` keeps its meaning (on), and
 * `autoAccept: "guarded"` exists only in a v10 file. Key order as v9 wrote it.
 */
function diskCarry(carry: HandoverCarry): Record<string, unknown> {
  return {
    ...(carry.schedules !== undefined ? { schedules: carry.schedules } : {}),
    ...(carry.mode === "on" ? { autoAccept: true } : {}),
    ...(carry.mode === "guarded" ? { autoAccept: "guarded" } : {}),
  };
}

const DiskCarrySchema = z.object({
  schedules: z.array(ScheduledJobSchema).optional(),
  autoAccept: z.union([z.literal(true), z.literal("guarded")]).optional(),
});

/**
 * Parse a state file's text for session `id`, whatever it is (see `StateFile`):
 * the daemon's own state (v1–v5) or an ownership marker (v6). Loud on anything
 * it does not know (another format, an unknown `schemaVersion`, a key the
 * version does not carry, a malformed field) — the caller then leaves both
 * files as they are and never writes them.
 */
export function parseStateFile(
  text: string,
  id: string,
  /** The versions read: an OLDER build's list in a skew test (state-v10-older-build). */
  knownVersions: readonly number[] = DAEMON_STATE_VERSIONS,
): Result<StateFile> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "the state file is not JSON" };
  }
  if (!isObject(value) || value.format !== DAEMON_STATE_FORMAT) {
    return { ok: false, reason: "not a tentacle daemon state file" };
  }
  if (!knownVersions.includes(value.schemaVersion as number)) {
    return {
      ok: false,
      reason: `state file schemaVersion ${JSON.stringify(value.schemaVersion)} is not ${knownVersions.join(" or ")} (written by another tentacle version): update tentacle`,
    };
  }
  const version = value.schemaVersion as number;
  if (value.id !== id) {
    return { ok: false, reason: `id ${JSON.stringify(value.id)} does not match the file name` };
  }
  const head = value.logHead;
  if (
    !isObject(head) ||
    !Number.isSafeInteger(head.seq) ||
    (head.seq as number) < 1 ||
    typeof head.id !== "string" ||
    head.id === ""
  ) {
    return { ok: false, reason: '"logHead" is malformed' };
  }
  // v6 is an OWNERSHIP MARKER, not the daemon's state (docs/feat/remote-access-u0a.md):
  // it carries no conversation state at all, so it is parsed on its own branch
  // and a key beyond its schema refuses the file (nothing may be dropped).
  // v10 is either: a marker (it names a `host`) or the daemon's own state.
  if (
    version === DAEMON_STATE_VERSION_OWNER ||
    version === DAEMON_STATE_VERSION_OWNER_CARRY ||
    (version === DAEMON_STATE_VERSION_GUARDED && value.host !== undefined)
  ) {
    return parseOwnerMarker(value, id, { seq: head.seq as number, id: head.id }, version);
  }
  // Every earlier version is the DAEMON's own state, which never carries a
  // host: one there would be silently dropped and the file would load as the
  // daemon's — refused loudly instead (AGENTS §7, never half-load).
  if (value.host !== undefined) {
    return {
      ok: false,
      reason: `a schemaVersion ${version} state file carries "host" (it must be ${DAEMON_STATE_VERSION_OWNER})`,
    };
  }
  // `"guarded"` exists only in a v10 file, and a v10 unit always holds it
  // (decision-guard R4.1): a buggy writer's `"guarded"` in a v9-or-below file is
  // refused, never read as on or off.
  if (value.autoAccept === "guarded" && version !== DAEMON_STATE_VERSION_GUARDED) {
    return {
      ok: false,
      reason: `a schemaVersion ${version} state file carries "autoAccept" "guarded" (it must be ${DAEMON_STATE_VERSION_GUARDED})`,
    };
  }
  if (version === DAEMON_STATE_VERSION_GUARDED && value.autoAccept !== "guarded") {
    return {
      ok: false,
      reason: `a schemaVersion ${DAEMON_STATE_VERSION_GUARDED} state file does not carry "autoAccept" "guarded"`,
    };
  }
  if (!isWireStamp(value.k)) {
    return { ok: false, reason: '"k" is not a non-negative integer' };
  }
  if (!Array.isArray(value.tail)) {
    return { ok: false, reason: '"tail" is not an array' };
  }
  const tail: ChatMessage[] = [];
  for (const [index, message] of value.tail.entries()) {
    const parsed = ChatMessageSchema.safeParse(message);
    if (!parsed.success) {
      return { ok: false, reason: `tail message ${index} is malformed` };
    }
    tail.push(parsed.data as ChatMessage);
  }
  // v1 PROMISES no refs in the tail, so a v1 file that has them is not this
  // build's file: refused loudly rather than loaded as the older build would
  // have (refs stripped — the half-load version 2 exists to prevent).
  if (version === DAEMON_STATE_VERSION_NO_MEDIA && tail.some(hasAttachments)) {
    return {
      ok: false,
      reason: 'a schemaVersion 1 state file carries image refs in its "tail" (it must be 2)',
    };
  }
  if (!isFiniteNumber(value.lastActiveAt)) {
    return { ok: false, reason: '"lastActiveAt" is not a finite number' };
  }
  // On the wire as it is (`session/list`, whose client rejects the whole page on one bad entry).
  if (!isWireStamp(value.updatedAt)) {
    return { ok: false, reason: '"updatedAt" is not a non-negative integer' };
  }
  const titleIssue = titleProblem(value.title);
  if (titleIssue !== null) {
    return { ok: false, reason: titleIssue };
  }
  if (!isStringArray(value.enqueueIds)) {
    return { ok: false, reason: '"enqueueIds" is not a string array' };
  }
  if (!Array.isArray(value.turns)) {
    return { ok: false, reason: '"turns" is not an array' };
  }
  for (const [index, key] of value.turns.entries()) {
    if (!isObject(key) || typeof key.turnId !== "string") {
      return { ok: false, reason: `turn key ${index} is malformed` };
    }
    const problem = key.end === undefined ? null : turnEndProblem(key.end);
    if (problem) {
      return { ok: false, reason: `turn key ${index} ${problem}` };
    }
  }
  if (value.turn !== undefined) {
    const problem = turnProblem(value.turn, version);
    if (problem) {
      return { ok: false, reason: problem };
    }
  }
  const returned = returnedRows(value.returned, version);
  if (returned === null) {
    return { ok: false, reason: '"returned" is malformed' };
  }
  if (value.archivedAt !== undefined && !isWireStamp(value.archivedAt)) {
    return { ok: false, reason: '"archivedAt" is not a non-negative integer' };
  }
  if (value.head !== undefined && !Number.isInteger(value.head)) {
    return { ok: false, reason: '"head" is malformed' };
  }
  // v1/v2 PROMISE no schedules (the version an older build reads): a file
  // that has them is not this build's own, refused like refs in a v1 tail.
  let schedules: ScheduledJob[] | undefined;
  if (value.schedules !== undefined) {
    if (
      version !== DAEMON_STATE_VERSION_SCHEDULES &&
      version !== DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES &&
      version !== DAEMON_STATE_VERSION_APPS &&
      version !== DAEMON_STATE_VERSION_UNTRUSTED &&
      version !== DAEMON_STATE_VERSION_QUEUED_MEDIA &&
      version !== DAEMON_STATE_VERSION_GUARDED
    ) {
      return {
        ok: false,
        reason: `a schemaVersion ${version} state file carries "schedules" (it must be ${DAEMON_STATE_VERSION_SCHEDULES})`,
      };
    }
    // v3 PROMISES no workflow target / `daily` (what a v3 build reads).
    const parsed = parseScheduleRecords(value.schedules, {
      workflowTargets:
        version === DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES ||
        version === DAEMON_STATE_VERSION_APPS ||
        version === DAEMON_STATE_VERSION_UNTRUSTED ||
        version === DAEMON_STATE_VERSION_QUEUED_MEDIA ||
        version === DAEMON_STATE_VERSION_GUARDED,
    });
    if (parsed === null) {
      return { ok: false, reason: '"schedules" is malformed' };
    }
    schedules = parsed;
  }
  // Every earlier version PROMISES no apps; a malformed list refuses the file
  // (dropping it would leave a public page nobody renews or can stop).
  let apps: AppRecord[] | undefined;
  if (value.apps !== undefined) {
    if (
      version !== DAEMON_STATE_VERSION_APPS &&
      version !== DAEMON_STATE_VERSION_UNTRUSTED &&
      version !== DAEMON_STATE_VERSION_QUEUED_MEDIA &&
      version !== DAEMON_STATE_VERSION_GUARDED
    ) {
      return {
        ok: false,
        reason: `a schemaVersion ${version} state file carries "apps" (it must be ${DAEMON_STATE_VERSION_APPS})`,
      };
    }
    const parsed = parseAppRecords(value.apps);
    if (parsed === null) {
      return { ok: false, reason: '"apps" is malformed' };
    }
    apps = parsed;
  }
  // Only v7 carries the untrusted mark; a malformed one refuses the file
  // (dropping it would let the computer auto-answer a browser's turn).
  let untrusted: UntrustedMark | undefined;
  if (value.untrusted !== undefined) {
    if (
      version !== DAEMON_STATE_VERSION_UNTRUSTED &&
      version !== DAEMON_STATE_VERSION_QUEUED_MEDIA &&
      version !== DAEMON_STATE_VERSION_GUARDED
    ) {
      return {
        ok: false,
        reason: `a schemaVersion ${version} state file carries "untrusted" (it must be ${DAEMON_STATE_VERSION_UNTRUSTED})`,
      };
    }
    const parsed = untrustedMark(value.untrusted);
    if (parsed === null) {
      return { ok: false, reason: '"untrusted" is malformed' };
    }
    untrusted = parsed;
  }
  const sidecar: DaemonSidecar = {
    format: DAEMON_STATE_FORMAT,
    schemaVersion: version,
    id,
    logHead: { seq: head.seq as number, id: head.id },
    k: value.k,
    tail,
    lastActiveAt: value.lastActiveAt,
    updatedAt: value.updatedAt,
    title: value.title as string | RecordTitle,
    turns: value.turns as PersistedTurnKey[],
    enqueueIds: value.enqueueIds,
    returned,
    ...(value.turn !== undefined ? { turn: value.turn as unknown as PersistedTurn } : {}),
    ...(value.archivedAt !== undefined ? { archivedAt: value.archivedAt } : {}),
    ...(value.head !== undefined ? { head: value.head as number } : {}),
    // Exactly `true` is on; anything else is off (a damaged file never turns
    // auto-accept ON). Never a refusal: the conversation is intact, and the
    // value is one switch nobody depends on to be preserved.
    ...(value.autoAccept === true ? { autoAccept: true as const } : {}),
    ...(value.autoAccept === "guarded" ? { autoAccept: "guarded" as const } : {}),
    // A stamp is a pin; anything else is none (dropped, like `autoAccept`:
    // the conversation is intact and a lost pin is harmless).
    ...(isWireStamp(value.pinnedAt) ? { pinnedAt: value.pinnedAt } : {}),
    ...(schedules !== undefined && schedules.length > 0 ? { schedules } : {}),
    ...(apps !== undefined && apps.length > 0 ? { apps } : {}),
    ...(hasUntrusted(untrusted) ? { untrusted } : {}),
  };
  return { ok: true, value: { kind: "unit", sidecar } };
}

/** The marker's keys, and nothing else: a v6 file that carries state is not ours. */
const MARKER_KEYS = new Set(["format", "schemaVersion", "id", "host", "logHead", "title"]);
/** v9 adds the hand-over carry (docs/feat/hop-carry-schedules.md D2). */
const MARKER_CARRY_KEYS = new Set([...MARKER_KEYS, "carry"]);

/** A v6 (or v9, with a carry) state file: `host` decides the owner, and any other key refuses it. */
function parseOwnerMarker(
  value: Record<string, unknown>,
  id: string,
  logHead: LogCursor,
  version: number,
): Result<StateFile> {
  const carried =
    version === DAEMON_STATE_VERSION_OWNER_CARRY || version === DAEMON_STATE_VERSION_GUARDED;
  if (value.host !== "daemon" && value.host !== "laptop") {
    return {
      ok: false,
      reason:
        value.host === undefined
          ? `a schemaVersion ${version} state file has no "host"`
          : `a schemaVersion ${version} state file has "host" ${JSON.stringify(value.host)}, not "daemon" or "laptop"`,
    };
  }
  const keys = carried ? MARKER_CARRY_KEYS : MARKER_KEYS;
  const extra = Object.keys(value).find((key) => !keys.has(key));
  if (extra !== undefined) {
    return {
      ok: false,
      reason:
        extra === "carry"
          ? `a schemaVersion ${DAEMON_STATE_VERSION_OWNER} state file carries "carry" (it must be ${DAEMON_STATE_VERSION_OWNER_CARRY})`
          : `a schemaVersion ${version} state file carries unknown key "${extra}"`,
    };
  }
  if (value.title !== undefined) {
    const issue = titleProblem(value.title);
    if (issue !== null) {
      return { ok: false, reason: issue };
    }
  }
  let carry: HandoverCarry | undefined;
  if (value.carry !== undefined) {
    // The DISK shape (decision-guard R4.1), never the wire's: a v9 file's
    // `autoAccept: true` means on, and `"guarded"` is valid only in v10.
    const parsed = DiskCarrySchema.strict().safeParse(value.carry);
    if (!parsed.success) {
      return { ok: false, reason: '"carry" is malformed' };
    }
    // The sidecar's own validator and caps (D1): a table this build does not
    // know refuses the whole file, never a half-loaded one (AGENTS §7).
    const jobs =
      parsed.data.schedules === undefined
        ? undefined
        : parseScheduleRecords(parsed.data.schedules, { workflowTargets: true });
    if (jobs === null) {
      return { ok: false, reason: 'the "carry"\'s "schedules" are malformed' };
    }
    const guardedCarry = parsed.data.autoAccept === "guarded";
    if (guardedCarry !== (version === DAEMON_STATE_VERSION_GUARDED)) {
      return {
        ok: false,
        reason: guardedCarry
          ? `a schemaVersion ${version} state file carries "autoAccept" "guarded" (it must be ${DAEMON_STATE_VERSION_GUARDED})`
          : `a schemaVersion ${DAEMON_STATE_VERSION_GUARDED} state file's "carry" does not hold "guarded"`,
      };
    }
    const moved: HandoverCarry = {
      ...(jobs !== undefined ? { schedules: jobs } : {}),
      ...(parsed.data.autoAccept === true ? { mode: "on" as const } : {}),
      ...(guardedCarry ? { mode: "guarded" as const } : {}),
    };
    // An EMPTY carry is never v9 (D2): a v9 file that carries nothing would be
    // a byte-identical twin of v6, and an older build would refuse it for nothing.
    if ((moved.schedules?.length ?? 0) === 0 && moved.mode === undefined) {
      return {
        ok: false,
        reason: `a schemaVersion ${version} state file carries an empty "carry"`,
      };
    }
    carry = moved;
  }
  if (version === DAEMON_STATE_VERSION_GUARDED && carry === undefined) {
    return {
      ok: false,
      reason: `a schemaVersion ${DAEMON_STATE_VERSION_GUARDED} ownership marker carries no "carry"`,
    };
  }
  return {
    ok: true,
    value: {
      kind: "marker",
      marker: {
        format: DAEMON_STATE_FORMAT,
        schemaVersion: (version === DAEMON_STATE_VERSION_GUARDED
          ? DAEMON_STATE_VERSION_GUARDED
          : carried
            ? DAEMON_STATE_VERSION_OWNER_CARRY
            : DAEMON_STATE_VERSION_OWNER) as OwnerMarker["schemaVersion"],
        id,
        host: value.host,
        logHead: { seq: logHead.seq, id: logHead.id },
        ...(value.title !== undefined ? { title: value.title as string | RecordTitle } : {}),
        ...(carry !== undefined ? { carry } : {}),
      },
    },
  };
}

/**
 * Parse a state file's DAEMON STATE for session `id` (`parseStateFile`'s v1–v5
 * branch). An ownership marker is not a daemon state: refused, never loaded as
 * one — a marker's history is U0c's.
 */
export function parseSidecar(text: string, id: string): Result<DaemonSidecar> {
  const parsed = parseStateFile(text, id);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.value.kind === "marker") {
    return {
      ok: false,
      reason: `the state file is an ownership marker (host ${JSON.stringify(parsed.value.marker.host)}), not a daemon session state`,
    };
  }
  return { ok: true, value: parsed.value.sidecar };
}

/** `index` is an integer naming a user message of `messages`. */
function isUserIndex(messages: readonly ChatMessage[], index: unknown): boolean {
  return Number.isInteger(index) && messages[index as number]?.role === "user";
}

/**
 * The head a state file does not mark (or, unpaired, cannot be trusted to):
 * the reload rule. An IDLE history that is a lone user message after the
 * system prompt may be a just-compacted one (or a first turn that ended with
 * no reply): read it as the summary, so a send-now there is `NoTurnRunning`,
 * never an unasked turn that may run tools. A capture cut short mid-turn has
 * none by this rule.
 */
function legacyHead(messages: readonly ChatMessage[], cutShort: boolean): number | undefined {
  const at = messages[0]?.role === "system" ? 1 : 0;
  return !cutShort && messages.length === at + 1 && messages[at]?.role === "user" ? at : undefined;
}

/**
 * The session `parsed` (its log) and `sidecar` (its state file) reload as, for
 * this daemon's project (`sameProject`). Paired (the log holds `logHead`): the
 * history is the log's projection THROUGH `logHead`, its first `k` messages,
 * then the overlay. Unpaired: the log's last segment as it is, `paired:
 * false` (the turn is then closed, never resumed). A failure names the reason:
 * the caller leaves both files untouched.
 */
export function rebuild(
  parsed: ParsedLogFile,
  sidecar: DaemonSidecar,
  sameProject: (cwd: string) => boolean,
): Result<DaemonSessionRecord> {
  const header = parsed.header;
  if (!sameProject(header.cwd)) {
    return { ok: false, reason: `belongs to another project (${header.cwd})` };
  }
  if (!isWireStamp(header.createdAt)) {
    return { ok: false, reason: '"createdAt" is not a non-negative integer' };
  }
  const through = foldThrough(parsed, sidecar.logHead);
  let logged: readonly ChatMessage[];
  let messages: readonly ChatMessage[];
  let head: number | undefined;
  // The entries the sub-agent notes are derived from: the segment THROUGH
  // `logHead` when paired (a marker after it belongs to a write whose sidecar
  // did not land — ignored, as the whole tail is, FM 17), else the last
  // segment's. `foldThrough` returns non-null exactly when `entriesThrough`
  // does (its first line), so there is no "paired but unprovable" case to
  // fall back from: one `entriesThrough` call, folded (`through !== null`) —
  // never a second, possibly different, segment source (review nit-1).
  const derivedFrom = entriesThrough(parsed, sidecar.logHead) ?? currentSegment(parsed).entries;
  if (through !== null) {
    if (sidecar.k > through.length) {
      return {
        ok: false,
        reason: `"k" (${sidecar.k}) is past the log's history (${through.length})`,
      };
    }
    logged = through;
    messages = [...through.slice(0, sidecar.k), ...sidecar.tail];
    if (sidecar.head !== undefined && !isUserIndex(messages, sidecar.head)) {
      return { ok: false, reason: '"head" is malformed' };
    }
    head = sidecar.head ?? legacyHead(messages, sidecar.turn !== undefined);
  } else {
    // FM 4: the capture's history is not provable — the log's own last segment.
    logged = currentSegment(parsed).messages;
    messages = logged;
    head = legacyHead(messages, sidecar.turn !== undefined);
  }
  // The notes a load appends (docs/feat/subagent-ledger-log.md), over the FINAL
  // messages: a note delivered after the last log write is in the sidecar's
  // tail, and closes its id. `reconcileOnReload` appends them.
  // A workflow run a crash left open (docs/feat/agent-workflows.md D4), same entries.
  const loadNotes = [
    ...subagentLoadNotes(derivedFrom, messages),
    ...workflowLoadNotes(derivedFrom, messages),
  ];
  // The switches (docs/feat/session-capabilities.md S3b): from the SAME
  // entries, so a change logged after `logHead` (its write never paired) is
  // ignored like the rest of that tail (F6).
  const capabilities = lastCapabilities(derivedFrom);
  // The units of work (docs/feat/a2a.md, Unification §3): the SAME entries
  // again, so a unit that ended after `logHead` is ignored like the rest.
  const units = unitsFromSegment(derivedFrom);
  return {
    ok: true,
    value: {
      id: sidecar.id,
      cwd: header.cwd,
      model: header.model,
      createdAt: header.createdAt,
      updatedAt: sidecar.updatedAt,
      title: sidecar.title,
      messages,
      lastActiveAt: sidecar.lastActiveAt,
      turns: sidecar.turns,
      enqueueIds: sidecar.enqueueIds,
      returned: sidecar.returned,
      ...(sidecar.turn ? { turn: sidecar.turn } : {}),
      ...(sidecar.archivedAt !== undefined ? { archivedAt: sidecar.archivedAt } : {}),
      ...(head !== undefined ? { head } : {}),
      ...(sidecar.autoAccept === true ? { autoAccept: "on" as const } : {}),
      ...(sidecar.autoAccept === "guarded" ? { autoAccept: "guarded" as const } : {}),
      ...(sidecar.pinnedAt !== undefined ? { pinnedAt: sidecar.pinnedAt } : {}),
      ...(sidecar.schedules !== undefined ? { schedules: sidecar.schedules } : {}),
      ...(sidecar.apps !== undefined ? { apps: sidecar.apps } : {}),
      ...(sidecar.untrusted !== undefined ? { untrusted: sidecar.untrusted } : {}),
      ...(capabilities !== undefined ? { capabilities } : {}),
      logged,
      logHead: sidecar.logHead,
      paired: through !== null,
      loadNotes,
      units,
    },
  };
}

/**
 * A session the LAPTOP handed over (`host: "daemon"` marker, docs/feat/
 * remote-access-u0c.md design 2): rebuild it as the daemon's own, from the log
 * alone. The marker carries no state — the laptop wrote it under the session's
 * lock, at the log's tip, at an idle boundary — so the projection is the
 * log's, exactly as `rebuild` derives it for a unit, with an empty overlay.
 *
 * Refused, with the reason, unless ALL of these hold (nothing is written, and
 * the id stays the laptop's, so it can take the session back):
 *   - the marker is a `host: "daemon"` one (only the laptop writes it);
 *   - its `logHead` is the LAST entry of the log's current segment, so the
 *     history the marker vouches for is all there is;
 *   - that head is foldable (`foldThrough`, i.e. the segment holds it);
 *   - the segment has no open turn: a hand-over happens at an idle boundary
 *     (docs/feat/session-hop.md D4), so a half-written turn is never adopted.
 */
export function rebuildFromMarker(
  parsed: ParsedLogFile,
  marker: OwnerMarker,
  sameProject: (cwd: string) => boolean,
  now: number,
): Result<DaemonSessionRecord> {
  if (marker.host !== "daemon") {
    return {
      ok: false,
      reason: `it is a laptop session (host ${JSON.stringify(marker.host)})`,
    };
  }
  if (!sameProject(parsed.header.cwd)) {
    return { ok: false, reason: `belongs to another project (${parsed.header.cwd})` };
  }
  const segment = currentSegment(parsed);
  const tip = tipEntry(parsed);
  if (tip === undefined) {
    return { ok: false, reason: "the log holds no entry to hand over" };
  }
  if (tip.id !== marker.logHead.id || tip.seq !== marker.logHead.seq) {
    return {
      ok: false,
      reason: `the marker's logHead (${marker.logHead.seq}) is not the log's tip (${tip.seq})`,
    };
  }
  const through = foldThrough(parsed, marker.logHead);
  if (through === null) {
    return { ok: false, reason: `the log does not hold entry ${marker.logHead.seq}` };
  }
  if (segment.openTurns.length > 0) {
    return {
      ok: false,
      reason: `a turn is still open in the log (${segment.openTurns.join(", ")})`,
    };
  }
  // The MINIMAL unit: no overlay, no turn, no key, no returned entry. Everything
  // else a reload needs is derived from the log by `rebuild` (the switches
  // included), and `title` is the laptop's own rule over the same messages.
  const sidecar: DaemonSidecar = {
    format: DAEMON_STATE_FORMAT,
    schemaVersion: DAEMON_STATE_VERSION_NO_MEDIA,
    id: marker.id,
    logHead: { seq: marker.logHead.seq, id: marker.logHead.id },
    k: through.length,
    tail: [],
    lastActiveAt: now,
    updatedAt: Math.round(now),
    title: titleOf(segment.title, through),
    turns: [],
    enqueueIds: [],
    returned: [],
  };
  return rebuild(parsed, sidecar, sameProject);
}
