import type { BackgroundExitNotice, EndReason, SessionEvent } from "@tentacle/client";
/**
 * The transcript model (docs/feat/mobile-session-view.md 12b): a pure fold from
 * what a session yields into the ROWS a virtualised `FlatList` renders.
 *
 * Same semantics as the TUI's fold (`packages/tui/src/state.ts`), pinned to it
 * by `test/transcript-parity.test.ts` on shared fixtures — the phone owns its
 * fold (Owner Q5), and this module is the one place its behaviour is decided
 * (AGENTS §7 "logic lives in pure modules": a component only renders rows).
 *
 * Inputs are exactly what a `RemoteSession` gives a consumer: its
 * `SessionEvent`s, its `history` activity, the turn bracket, the link status and
 * the session's end. No React, no client, no I/O.
 */
import type { AttachmentRef, ChatMessage, Notice, ToolDiffDetail } from "@tentacle/core";
import {
  CONNECTION_DROPPED_HEADLINE,
  cutReplyNotice,
  describeNotice,
  emptyTurnNotice,
  jobEndNotice,
  noticeRow,
  toolLabel,
  unsupportedText,
} from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import { compactionRow, historyRows, jobEndRow, restartPromptOf } from "./transcript-history.ts";
import {
  type ImageRef,
  type LocalPhoto,
  type NoticeRow,
  type Row,
  type SubProgress,
  type ToolRow,
  type ToolStatus,
  type TurnRow,
  imageRef,
  imageRefWithLocal,
} from "./transcript-rows.ts";

export type {
  AssistantRow,
  ImageRef,
  LocalPhoto,
  NoticeRow,
  ReasoningRow,
  Row,
  SubProgress,
  ToolRow,
  ToolStatus,
  TurnRow,
  UserRow,
} from "./transcript-rows.ts";
export { imageRef, imageRefWithLocal, imageRowText } from "./transcript-rows.ts";
export { CONTEXT_RESET_HEADER, restartPromptOf } from "./transcript-history.ts";

/** A turn's outcome, as `turn_end` / a cut stream gives it. */
export type TurnOutcome = "ended" | "cancelled" | "interrupted" | "lost" | "failed";

/**
 * The agent's own events, derived from `SessionEvent` instead of naming
 * `@tentacle/agent`'s `AgentEvent`: the app package must not reference the agent
 * at all (plan P8 — the TUI's `resume.ts` pulling it at runtime is exactly what
 * this slice avoids), and the client's union already contains them.
 */
type StreamEvent = Exclude<
  SessionEvent,
  { readonly type: "history_reset" | "user_message" | "unsupported" }
>;

/**
 * What the fold takes. The `SessionEvent` members stand on their own (the same
 * objects a `RemoteSession` yields); the rest are the session-level facts a
 * client raises beside the turn stream.
 */
export type TranscriptInput =
  | SessionEvent
  | {
      readonly type: "history";
      readonly messages: readonly ChatMessage[];
      /**
       * Each message's arrival time, index-aligned with `messages`
       * (docs/fix/mobile-open-at-end.md, slice B), `0` = not known. Absent for an
       * older daemon or a page the client could not pair, and then no row shows
       * a time — never a mispaired one.
       */
      readonly times?: readonly number[];
      /** The barrier that caused it (`RemoteSession`'s activity reason). */
      readonly reason: "compact" | "context_reset" | "clear" | null;
      /** This client caused the compaction: another device's notice is not ours. */
      readonly own?: true;
    }
  /**
   * This phone's OWN prompt, folded before the daemon re-delivers it (a
   * `user_message` the client never sends back to its sender). `photos` is the
   * LOCAL copy of each ref this phone just uploaded (item 2): the only pixels
   * that exist for a fresh send (`thumbnails.ts:19-25` — no read-back method).
   */
  | {
      readonly type: "own_prompt";
      readonly text: string;
      readonly attachments?: readonly AttachmentRef[];
      readonly photos?: readonly LocalPhoto[];
      /**
       * The attached files' row labels (`[pdf: report.pdf]`), docs/feat/pdf-read.md
       * D7: the compose half knows their NAMES, and that is all it knows — the
       * page count is the daemon's fact and never travels back on the turn, so a
       * live row names the file without inventing a count (the count appears on
       * RESUME, from `ChatMessage.media`). Absent for a text-only prompt.
       */
      readonly documents?: readonly string[];
    }
  | { readonly type: "turn_started"; readonly turnId: string; readonly own: boolean }
  | {
      readonly type: "turn_ended";
      /**
       * WHICH turn this end is about. A bracket is one at a time, and a stale
       * stream's late end must never close a NEWER turn's bracket
       * (docs/fix/mobile-stale-running.md): the fold clears only its own.
       */
      readonly turnId: string;
      readonly outcome: TurnOutcome;
      /** The failure's own words (for `failed`). */
      readonly message?: string;
    }
  | { readonly type: "closed"; readonly reason: EndReason }
  /** A job or sub-agent ended (the session's `job_end` activity, pod strings gated). */
  | { readonly type: "job_end"; readonly exit: BackgroundExitNotice }
  | { readonly type: "link"; readonly status: "up" | "down" }
  /**
   * A line THIS phone's own command leaves (docs/feat/mobile-hub-commands.md C2
   * item 12): a compaction's or a clear's outcome, Retry's "photos not re-sent".
   * Never from the daemon; its level is the caller's (docs/fix/notice-typed.md).
   */
  | { readonly type: "local_notice"; readonly notice: Notice };

/** A turn's token figures (the TUI's shape, `state.ts`'s `TokenTotals`). */
export interface TokenTotals {
  readonly prompt: number;
  readonly completion: number;
}

/**
 * The fold's state. `rows` is the transcript (oldest first; the last row may
 * still be streaming); `turn` is the running bracket, which the screen draws as
 * its indicator — one place decides it, and no row is a moving target for a
 * virtualised list's keys.
 */
export interface State {
  readonly rows: readonly Row[];
  readonly turn: TurnRow | null;
  readonly link: "up" | "down";
  /** The session ended daemon-side: rows stay, nothing new arrives. */
  readonly closed: EndReason | null;
  /** Update kinds already reported (one notice per kind, ever). */
  readonly unsupported: readonly string[];
  /**
   * This session's token totals as its turns measured them (`agent_usage`).
   * They are the SESSION's, not this history's: a replaced history keeps them
   * (docs/feat/mobile-session-info.md, the TUI's `sessionTokens`).
   */
  readonly sessionTokens: TokenTotals;
  /**
   * The last measured turn's figures — its `prompt` is the CONTEXT FILL, which is
   * what the header's bar shows. `null` until a turn measures one, and after a
   * replaced history (it described the chat that was dropped).
   */
  readonly lastTurnTokens: TokenTotals | null;
  /** Row-key counter: monotonic, never reused. */
  readonly seq: number;
}

export const initialState: State = {
  rows: [],
  turn: null,
  link: "up",
  closed: null,
  unsupported: [],
  sessionTokens: { prompt: 0, completion: 0 },
  lastTurnTokens: null,
  seq: 0,
};

/** The notice for an update type this client does not know (the shared sentence). */
export const UNSUPPORTED_NOTICE = unsupportedText("the app");

/** A turn whose stream ended with no outcome: unknown here, never guessed. */
export const TURN_INTERRUPTED_NOTICE = "Stopped before it finished";

/** A turn whose stream vanished (a cut link): what arrived is what is shown. */
export const TURN_LOST_NOTICE = "Connection lost mid-reply · showing what arrived";

/**
 * A turn that failed on the DAEMON (`turn_end{stopReason:"error"}`): the fault is
 * NAMED, and the model's own words hang under it as the notice's `detail`
 * (docs/fix/mobile-turn-error.md). The Mac's wording, word for word; «Warning ·»
 * carries the level in WORDS, because the owner is colour-blind and a glyph is
 * not spoken (D6 — the `○` shape for every system line is a later audit task).
 */
export const TURN_FAILED_HEADLINE = "The model returned an error";

/** The most of a failed turn's own words the transcript shows (the Mac's cap). */
export const TURN_ERROR_MAX = 600;

/**
 * Where to look when a failed turn is a CONFIG failure (`model-error.ts`
 * `REMOTE_MODEL_HINT`): a phone's session always reaches a daemon on another
 * host, so the model, its endpoint and its key are THAT host's (AGENTS §7).
 */
export const TURN_ERROR_HINT =
  'the daemon runs its own model: check its config and key with "tentacle config" on that host';

/**
 * "Something to fix in the daemon host's model config": a key (401/403), a wrong
 * URL or model (404), a proxy (407), or a connect / DNS / timeout failure — the
 * Mac's own rule (`packages/tui/src/model-error.ts`), mirrored verbatim and
 * pinned to it by `test/turn-error.test.ts`'s parity table.
 */
const TURN_ERROR_CONFIG =
  /status\s*(?:401|403|404|407)\b|\bECONN[A-Z]+\b|\bETIMEDOUT\b|\bEPIPE\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bE(?:HOST|NET)UNREACH\b|\bunreachable\b|could not connect|\bapi[-_ ]?key\b|\bunauthori[sz]ed\b|\bauthentication\b/i;

/**
 * One display line of untrusted text: control characters and runs of whitespace
 * become one space, bidi overrides/isolates and zero-width characters are
 * dropped (the TUI's `oneLine`, `packages/tui/src/commands.ts:56-64`, mirrored:
 * a phone cannot import the TUI).
 */
function oneLineForError(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: flattening untrusted text is the point
      .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ")
      .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
      .trim()
  );
}

/**
 * The failed turn's own words, as the phone draws them (its `⎿` line): one
 * clean line, capped at `TURN_ERROR_MAX` with «…», and — for a config-shaped
 * failure — the hint that names the RIGHT config. Empty text still reads as a
 * failure, never as a blank line. The rules are the Mac's
 * (`modelErrorNotice(error, true)`), deliberately: the two screens say the same
 * thing about the same failure.
 */
export function turnErrorDetail(message: string | undefined): string {
  const shown = oneLineForError(message ?? "");
  if (shown === "") {
    return "turn failed";
  }
  const capped = shown.length > TURN_ERROR_MAX ? `${shown.slice(0, TURN_ERROR_MAX - 1)}…` : shown;
  return TURN_ERROR_CONFIG.test(capped) ? `${capped} — ${TURN_ERROR_HINT}` : capped;
}

/**
 * The row a session that ended elsewhere leaves, or `null` when the screen's
 * banner already says it and stays in view (writing rule 8).
 */
export function closedNotice(reason: EndReason): string | null {
  return reason === "deleted" ? "Deleted on another device" : null;
}

/** A tool row's status after a phase signal: a settled row never moves (the TUI's rule). */
export function nextToolStatus(current: ToolStatus, phase: "queued" | "running"): ToolStatus {
  if (current === "ok" || current === "error" || current === "denied") {
    return current;
  }
  return phase;
}

function keyOf(state: State): string {
  return `r${state.seq + 1}`;
}

function push(state: State, make: (key: string) => Row): State {
  return { ...state, rows: [...state.rows, make(keyOf(state))], seq: state.seq + 1 };
}

/** Append `rows`, minting each key from the state's counter (one bump per row). */
function append(state: State, build: (nextKey: () => string) => readonly Row[]): State {
  let seq = state.seq;
  const rows = build(() => {
    seq += 1;
    return `r${seq}`;
  });
  return { ...state, rows: [...state.rows, ...rows], seq };
}

/** The last row, when it is the kind a delta can extend. */
function lastTextRow<T extends "assistant" | "reasoning">(
  state: State,
  kind: T,
): (Row & { kind: T }) | undefined {
  const last = state.rows[state.rows.length - 1];
  return last !== undefined && last.kind === kind ? (last as Row & { kind: T }) : undefined;
}

/** The local copies by the ref id they became (empty when there are none). */
function photosById(photos: readonly LocalPhoto[] | undefined): ReadonlyMap<string, LocalPhoto> {
  return new Map((photos ?? []).map((photo) => [photo.id, photo]));
}

/** Fold one input into the transcript. `now` is the RECEIPT time (epoch ms) a
 * row created by this input takes as its arrival time (slice B) — absent when the
 * caller has no clock (a unit fold), and then the row carries none. A history's
 * rows never use it: their times are the daemon's (`input.times`). */
export function apply(stateIn: State, input: TranscriptInput, now?: number): State {
  const at = now === undefined || now <= 0 ? {} : { at: now };
  const state = closeThought(stateIn, input, at.at);
  switch (input.type) {
    case "history":
      return applyHistory(state, input);
    case "turn_started":
      return startTurn(state, input.turnId, input.own);
    case "turn_ended":
      return endTurn(state, input);
    case "closed": {
      // A session ending elsewhere is news, not a fault (Owner Q3: info).
      const said = closedNotice(input.reason);
      const closed: State = { ...state, closed: input.reason };
      return said === null ? closed : push(closed, (key) => ({ kind: "notice", key, text: said }));
    }
    case "job_end":
      return foldJobEnd(state, input.exit);
    case "link":
      return state.link === input.status ? state : { ...state, link: input.status };
    case "local_notice":
      return pushNotice(
        state,
        input.notice.text,
        input.notice.level === "warning" ? "warn" : undefined,
        input.notice.detail,
      );
    case "history_reset":
      // A reset REPLACED the history (the branch below appends): the measured
      // fill goes with it, the session's totals stay.
      return apply(
        { ...state, lastTurnTokens: null },
        { type: "history", messages: input.messages, ...withTimes(input.times), reason: null },
      );
    case "own_prompt":
      // The phone's own message: the refs AND the local files behind them, so
      // the bubble shows the photo that was just sent (item 2).
      return push(state, (key) => ({
        kind: "user",
        key,
        text: input.text,
        images: (input.attachments ?? []).map(
          (ref): ImageRef => imageRefWithLocal(ref, photosById(input.photos).get(ref.id)),
        ),
        ...(input.documents === undefined || input.documents.length === 0
          ? {}
          : { documents: input.documents }),
        ...at,
      }));
    case "user_message":
      return push(state, (key) => ({
        kind: "user",
        key,
        text: input.text,
        images: (input.attachments ?? []).map((ref): ImageRef => imageRef(ref)),
        // A PDF's rows are NOT on the wire (docs/feat/pdf-read.md D6/D7): the
        // daemon sends `media` into the message it PERSISTS, never into
        // `turn_start`, so another device's PDF prompt shows its text here and
        // its row when the transcript is reloaded from the log
        // (`transcript-history.ts`). Said plainly rather than guessed at.
        // The fired turn's own ref (docs/feat/scheduled-fire-row.md): display data
        // the client already trust-gated and sanitized, carried as sent — the
        // same record a reload reads from `ChatMessage.scheduled`.
        ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
        ...at,
      }));
    case "unsupported":
      return applyUnsupported(state, input.kind);
    default:
      return applyAgentEvent(state, input, at);
  }
}

/**
 * A live thought ends at the next input that is not more of it (text, a tool,
 * the turn's end…): its duration is fixed then, first delta → this receipt —
 * the edges the agent measures the stored `thought.ms` between
 * (docs/fix/thought-placeholder.md), so live and reload read the same.
 */
function closeThought(state: State, input: TranscriptInput, now: number | undefined): State {
  if (now === undefined || input.type === "reasoning" || input.type === "link") {
    return state;
  }
  const last = state.rows[state.rows.length - 1];
  if (last?.kind !== "reasoning" || last.at === undefined || last.ms !== undefined) {
    return state;
  }
  return {
    ...state,
    rows: [...state.rows.slice(0, -1), { ...last, ms: Math.max(0, now - last.at) }],
  };
}

/** `{times}` spreadable, or `{}` when the caller carries none (an older daemon). */
function withTimes(times: readonly number[] | undefined): { times?: readonly number[] } {
  return times === undefined ? {} : { times };
}

/** Begin a turn: the bracket the screen draws as its running indicator. */
export function startTurn(state: State, turnId: string, own: boolean): State {
  return {
    ...state,
    turn: { kind: "turn", key: keyOf(state), turnId, own },
    seq: state.seq + 1,
  };
}

/**
 * End a turn: the bracket goes; an outcome nobody stated becomes a notice.
 *
 * The LOST notice gets one extra rule (docs/fix/mobile-stream-lost-repeat.md):
 * it knows WHICH turns it is about (`NoticeRow.lostTurns`), so a re-subscribed
 * turn that throws again cannot stack a second row, and a turn later seen
 * COMPLETING retracts its own loss. The bracket is the only turn this fold can
 * name (`state.turn`, read before it is cleared), so nothing else is guessed.
 *
 * The end NAMES its turn (`turnId`): an open bracket another turn owns is left
 * alone — a stale stream's late `turn_end` used to close the new turn's bracket,
 * and the screen cleared an indicator for a turn that was still running
 * (docs/fix/mobile-stale-running.md).
 */
export function endTurn(
  state: State,
  input: Extract<TranscriptInput, { type: "turn_ended" }>,
): State {
  const open = state.turn;
  if (open !== null && open.turnId !== input.turnId) {
    return state; // not this turn's end: the bracket belongs to another
  }
  const turnId = open === null ? null : open.turnId;
  const base: State = { ...settleReask(state, input.outcome === "ended"), turn: null };
  if (input.outcome === "lost") {
    return foldLostNotice(base, turnId);
  }
  if (input.outcome === "ended" || input.outcome === "cancelled") {
    // The daemon's end arrived through a live stream, so the phone has the
    // reply: nothing is lost for THAT turn any more. `failed`/`interrupted` do
    // not retract — the turn did not complete for the phone.
    return retractLostNotice(base, turnId);
  }
  // A cut connection already said it: one event, one line (the TUI's `failTurn`).
  const said = input.outcome === "failed" && noticeSeenThisTurn(base, CONNECTION_DROPPED_HEADLINE);
  const notice = said ? null : outcomeNotice(input);
  return notice === null
    ? base
    : push(base, (key) => ({
        kind: "notice",
        key,
        text: notice.text,
        ...levelOf(notice),
        ...(notice.detail === undefined ? {} : { detail: notice.detail }),
      }));
}

/** The one LOST notice a turn's loss adds, deduped and never stacked. */
function foldLostNotice(state: State, turnId: string | null): State {
  if (turnId === null) {
    // No open bracket: today's plain notice, never merged nor retracted — a
    // guess must not delete a real loss.
    return push(state, (key) => ({ kind: "notice", key, text: TURN_LOST_NOTICE, level: "warn" }));
  }
  // Rule 2a: this turn's loss is ALREADY said — anywhere, not only on the last
  // row (a later loss of another turn may have followed it).
  if (state.rows.some((row) => isLostNotice(row) && row.lostTurns?.includes(turnId) === true)) {
    return state; // re-subscription of the same turn's stream: one row
  }
  const at = state.rows.findLastIndex((row) => isLostNotice(row));
  const notice = at < 0 ? undefined : (state.rows[at] as NoticeRow);
  if (notice !== undefined && at === state.rows.length - 1 && notice.lostTurns !== undefined) {
    // Rule 2b: the LAST row is a LOST notice, so two turns lost back-to-back
    // read as one line (a row in between keeps them apart).
    const rows = [...state.rows];
    rows[at] = { ...notice, lostTurns: [...notice.lostTurns, turnId] };
    return { ...state, rows };
  }
  return push(state, (key) => ({
    kind: "notice",
    key,
    text: TURN_LOST_NOTICE,
    level: "warn",
    lostTurns: [turnId],
  }));
}

/**
 * Drop `turnId` from every LOST notice (a notice left with none goes). A notice
 * that names no turns (an older shape, or one folded with no bracket) is left
 * alone: it is not known to be about this turn.
 */
function retractLostNotice(state: State, turnId: string | null): State {
  if (turnId === null) {
    return state;
  }
  let changed = false;
  const rows = state.rows.flatMap((row): readonly Row[] => {
    if (!isLostNotice(row) || row.lostTurns === undefined || !row.lostTurns.includes(turnId)) {
      return [row];
    }
    changed = true;
    const rest = row.lostTurns.filter((id) => id !== turnId);
    return rest.length === 0 ? [] : [{ ...row, lostTurns: rest }];
  });
  return changed ? { ...state, rows } : state;
}

/** A LOST notice: its text is the one constant, so nothing else can be mistaken for it. */
function isLostNotice(row: Row): row is NoticeRow {
  return row.kind === "notice" && row.text === TURN_LOST_NOTICE;
}

/**
 * The line an unexplained outcome leaves, with its harness level
 * (docs/feat/mobile-harness-notices.md Owner Q3): a LOST turn stream is something
 * that went wrong (a warning), an interrupted one is news (info). A `failed`
 * turn went wrong too, so it WARNS as well — the level carries the word
 * «Warning» (`noticeHeadline`), so its text has no marker of its own.
 *
 * A `failed` turn is the daemon STATING the fault, so its headline names it and
 * the daemon's words become the notice's `detail`, cleaned once by
 * `turnErrorDetail` (docs/fix/mobile-turn-error.md).
 */
function outcomeNotice(
  input: Extract<TranscriptInput, { type: "turn_ended" }>,
): { readonly text: string; readonly warn?: true; readonly detail?: string } | null {
  switch (input.outcome) {
    case "interrupted":
      return { text: TURN_INTERRUPTED_NOTICE };
    case "failed":
      return { text: TURN_FAILED_HEADLINE, warn: true, detail: turnErrorDetail(input.message) };
    default:
      // ended / cancelled: the transcript says what happened. `lost` is decided
      // by `foldLostNotice` alone (it needs the turn's id, not just its text).
      return null;
  }
}

/** `{level}` spreadable for a notice that is a WARNING (`{}` for info). */
function levelOf(notice: { readonly warn?: true }): { level?: "warn" } {
  return notice.warn === true ? { level: "warn" } : {};
}

function applyUnsupported(state: State, kind: string): State {
  if (state.unsupported.includes(kind)) {
    return state;
  }
  const next = { ...state, unsupported: [...state.unsupported, kind] };
  // Said once per SESSION, whatever the kind.
  return state.unsupported.length > 0
    ? next
    : push(next, (key) => ({ kind: "notice", key, text: UNSUPPORTED_NOTICE }));
}

/** Append the daemon's history after what is shown (a context reset keeps the old transcript). */
function appendHistory(
  state: State,
  messages: readonly ChatMessage[],
  times?: readonly number[],
): State {
  return append(state, (nextKey) => historyRows(messages, nextKey, times));
}

/** The daemon's history replaced what is shown (a resync, `/clear`, a fresh attach). */
function withHistory(
  state: State,
  messages: readonly ChatMessage[],
  times?: readonly number[],
): State {
  // The measured fill described the chat this replace just dropped: forgotten,
  // or the header's bar would sit at the old conversation's figure for ever
  // (the TUI's `forgetContextFill`, `packages/tui/src/state.ts:645-654`).
  const next = append({ ...state, rows: [], lastTurnTokens: null }, (nextKey) =>
    historyRows(messages, nextKey, times),
  );
  return { ...next, rows: keepKeys(state.rows, next.rows) };
}

/**
 * A replace re-projects rows that are mostly ALREADY on screen (a foreground
 * return, a pull, a Retry): those keep their keys — and, unchanged, the very
 * same row objects (docs/fix/mobile-foreground-jump.md). The list measures its
 * virtualised cells per key, so fresh keys threw away every measurement above
 * the viewport: the estimated spacer moved the visible rows, and the content
 * height change read as "New messages". Only the leading run of rows that are
 * the same SLOT keeps its keys; from the first mismatch on, every row is fresh
 * (minted by `append`, so never a key in use).
 */
function keepKeys(old: readonly Row[], fresh: readonly Row[]): readonly Row[] {
  let same = true;
  const rows = fresh.map((row, i) => {
    const prior = old[i];
    if (!same || prior === undefined || !sameSlot(prior, row)) {
      same = false;
      return row;
    }
    const kept = { ...row, key: prior.key } as Row;
    return rowEqual(prior, kept) ? prior : kept;
  });
  return rows.length === old.length && rows.every((row, i) => row === old[i]) ? old : rows;
}

/** The same place in the conversation: its kind, and what identifies it there. */
function sameSlot(a: Row, b: Row): boolean {
  switch (a.kind) {
    case "user":
    case "notice":
      return b.kind === a.kind && b.text === a.text;
    case "tool":
      return b.kind === "tool" && b.id === a.id;
    case "context":
      // A step of the SAME fact keeps its key across a resync (so a step the
      // person opened stays open); a body that changed is another fact and
      // mints a new key, which honestly closes it.
      return b.kind === "context" && b.event === a.event && b.body === a.body;
    default:
      // An answer or a thought of a turn whose earlier rows all matched: its text
      // may differ (a live reasoning body is never stored; a cut stream), its
      // place does not.
      return b.kind === a.kind;
  }
}

/** Deep equality of two plain rows (JSON-shaped data, no functions or cycles). */
function rowEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return (
    ka.length === kb.length &&
    ka.every((k) => rowEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

function applyHistory(state: State, input: Extract<TranscriptInput, { type: "history" }>): State {
  if (input.reason === "context_reset") {
    // The old transcript stays; the new history follows it (decision 9).
    return appendHistory(state, input.messages, input.times);
  }
  if (input.reason === "compact") {
    // The transcript stays; the compaction leaves ONE step — the same row a
    // reopen draws from its summary (docs/feat/mobile-reset-in-timeline.md 1A),
    // and now for THIS phone's own compaction too (Q4-A: the client's history
    // carries the summary on the own path as well).
    return push(state, (key) => compactionRow(key, input.messages));
  }
  return withHistory(state, input.messages, input.times);
}

/** The `at` a live row created by this fold input takes (`{}` when there is no clock). */
type At = { readonly at?: number };

/** Fold one `StreamEvent` (the turn's own stream, from here or another device). */
function applyAgentEvent(state: State, event: StreamEvent, at: At): State {
  switch (event.type) {
    case "text": {
      const last = lastTextRow(state, "assistant");
      if (last !== undefined) {
        // An UPSERT: the row already has its time, and a delta never restamps it.
        return {
          ...state,
          rows: [
            ...state.rows.slice(0, -1),
            {
              ...last,
              text: last.text + event.delta,
              version: last.text.length + event.delta.length,
            },
          ],
        };
      }
      return push(state, (key) => ({
        kind: "assistant",
        key,
        text: event.delta,
        version: event.delta.length,
        ...at,
      }));
    }
    case "reasoning": {
      const last = lastTextRow(state, "reasoning");
      if (last !== undefined) {
        return {
          ...state,
          rows: [
            ...state.rows.slice(0, -1),
            {
              ...last,
              text: last.text + event.delta,
              version: last.text.length + event.delta.length,
            },
          ],
        };
      }
      if (event.delta.trim() === "") {
        // Reasoning that says nothing is not a thought: no row at all, so there
        // is no `Thought · N s` here that a reload would never show — the agent
        // stores no placeholder for such a run either (Review round 1 MEDIUM-1).
        return state;
      }
      return push(state, (key) => ({
        kind: "reasoning",
        key,
        text: event.delta,
        version: event.delta.length,
        ...at,
      }));
    }
    case "tool_start":
      return pushTool(state, (key) => ({
        kind: "tool",
        key,
        id: event.id,
        name: event.name,
        label: toolLabel(event.name),
        args: event.arguments,
        status: "running",
        ...at,
      }));
    case "tool_phase":
      return updateTool(state, event.id, (row) => {
        const status = nextToolStatus(row.status, event.phase);
        return status === row.status ? row : { ...row, status };
      });
    case "tool_result":
      return applyToolResult(state, event, at);
    // The daemon's OWN explanation for something the person would otherwise see
    // as a silent anomaly. Each is a notice, as in the TUI: dropping one hides
    // why a reply was cut, why the history was repaired, or that a turn produced
    // nothing at all (plan F20's sibling rule — never silent on what a client
    // must act on). The words are core's ONE describer
    // (docs/feat/context-turn-notice.md).
    case "turn_notice": {
      const answered = hasAnswerText(state);
      if (event.cause === "context_full") {
        // `null` for an auto-compaction: its barrier already drew the separator
        // with the same figures, as in the TUI.
        const row = noticeRow(event, { answered });
        return row === null ? state : pushTyped(state, row);
      }
      // A re-asked round repeats its cause: said ONCE per turn, as the TUI does
      // (`noticeSeenThisTurn`). A re-ask that cuts AGAIN is the same fact
      // continued, so it REPLACES that line in place (docs/feat/harness-notices.md
      // S2.6) — the phone folds the same agent events as the TUI and a parity
      // test pins the two agrees. Only the re-ask's OWN round merges, and a
      // `stream_cut` never does: a cut later in the turn is a separate fact
      // (Review round 3 MEDIUM-1).
      const at = event.cause === "output_limit" ? reaskContinueAt(state) : -1;
      const notice = describeNotice(event, {
        answered,
        ...(at >= 0 ? { again: true } : {}),
      }).short;
      if (at >= 0) {
        return mergeContinueNotice(state, at, notice);
      }
      if (noticeSeenThisTurn(state, notice.text)) {
        return state;
      }
      const live = event.cause === "output_limit" && event.outcome === "retrying";
      return pushTyped(state, notice, live ? (answered ? "answered" : "empty") : undefined);
    }
    case "empty_turn":
      return pushTyped(state, emptyTurnNotice());
    case "history_repaired":
      return state; // not shown (D1)
    case "dsml_leak":
      return dropLeakedRound(state); // the wrong text goes, nothing is said (D9)
    case "privacy_notice":
      // The same system line as the TUI (docs/feat/mobile-sensors-tools.md D5).
      return pushNotice(state, `Privacy: ${event.text}`);
    case "context_note":
      // Only a HOOK's note is shown (the loop's own nudge and background note
      // reach the model, not the person).
      return event.reason === "hook" ? pushNotice(state, event.text) : state;
    case "steer":
      // A queued message was injected mid-turn: it belongs in the transcript at
      // the point it entered the conversation.
      return push(state, (key) => ({ kind: "user", key, text: event.text, images: [], ...at }));
    case "history_commit":
      // A bookkeeping marker: nothing to show.
      return state;
    case "usage": {
      // The turn's token figures (docs/feat/mobile-session-info.md Owner
      // decision 4): the header's context bar shows the FILL (`prompt`), and the
      // session's counters accumulate — the same rule as the TUI's fold
      // (`packages/tui/src/state.ts:485-497`), pinned by `transcript-parity`.
      return {
        ...state,
        sessionTokens: {
          prompt: state.sessionTokens.prompt + event.usage.promptTokens,
          completion: state.sessionTokens.completion + event.usage.completionTokens,
        },
        lastTurnTokens: {
          prompt: event.usage.promptTokens,
          completion: event.usage.completionTokens,
        },
      };
    }
    case "context_reset": {
      // The model renewed its context mid-turn: the old transcript stays, the
      // new history follows it. An in-turn AUTO-compaction (the recovery
      // ladder) is a COMPACTION, not a renewal: its new history is the old one
      // plus a summary, so appending it would repeat the verbatim tail — the
      // transcript stays and ONE step marks the point, as a `/compact`'s.
      if (event.cause === "auto_compact") {
        return push(state, (key) => compactionRow(key, event.messages));
      }
      return appendHistory(state, event.messages);
    }
    // A foreground sub-agent's progress, on its `agent_task` row — the TUI's
    // rules (`packages/tui/src/state.ts`). Dropping these made a long, legitimate
    // child look like a hang (docs/fix/mobile-chat-glitches.md, item 10). An
    // unknown call id is a no-op (`updateTool`).
    case "subagent_start":
      return updateTool(state, event.id, (row) => ({ ...row, sub: EMPTY_SUB }));
    case "subagent_usage":
      return updateTool(state, event.id, (row) => {
        const prev = row.sub ?? EMPTY_SUB;
        return {
          ...row,
          sub: { ...prev, tokens: prev.tokens + event.promptTokens + event.completionTokens },
        };
      });
    case "subagent_tool":
      return updateTool(state, event.id, (row) => {
        const prev = row.sub ?? EMPTY_SUB;
        return {
          ...row,
          sub: {
            ...prev,
            activities: [...prev.activities, subLabel(event.label)].slice(-SUB_ACTIVITY_CAP),
            toolUses: prev.toolUses + 1,
          },
        };
      });
    case "subagent_end":
      return updateTool(state, event.id, (row) => ({
        ...row,
        sub: {
          ...(row.sub ?? EMPTY_SUB),
          toolUses: event.toolUses,
          done: true,
          stopReason: event.stopReason,
          ...(event.agentId !== undefined ? { movedTo: event.agentId } : {}),
        },
      }));
    default:
      // An agent's `background_exit` (the line comes from the `job_end`
      // activity) and `turn_end` (the turn bracket's job): not a silent drop.
      return state;
  }
}

/**
 * A job's or sub-agent's end, live (docs/fix/job-end-parity.md): core's line,
 * the one a history rebuilds from the note. A replayed frame adds nothing.
 */
function foldJobEnd(state: State, exit: BackgroundExitNotice): State {
  if (state.rows.some((row) => row.kind === "notice" && row.jobId === exit.jobId)) {
    return state;
  }
  const notice = jobEndNotice({
    id: exit.jobId,
    command: exit.command,
    status: exit.status,
    ...(exit.exitCode === null ? {} : { exitCode: exit.exitCode }),
    ...(exit.name === undefined ? {} : { name: exit.name }),
    ...(exit.description === undefined ? {} : { description: exit.description }),
    ...(exit.agent === undefined ? {} : { stopReason: exit.agent.stopReason }),
    ...(exit.agent?.error === undefined ? {} : { why: exit.agent.error }),
  });
  return push(state, (key) => ({ ...jobEndRow(key, notice), jobId: exit.jobId }));
}

/** Append a standalone notice (the TUI's `appendNotice`, same wording).
 * `level` is the TUI's own table (`packages/tui/src/state.ts:724`, `:730`): a
 * cut reply and an empty turn WARN, everything else is info. */
function pushNotice(state: State, text: string, level?: "warn", detail?: string): State {
  return push(state, (key) => ({
    kind: "notice",
    key,
    text,
    ...(level === "warn" ? { level } : {}),
    ...(detail === undefined ? {} : { detail }),
  }));
}
/** Whether this turn's MODEL text reached the screen (a cut reply with none must not claim an answer). */
function hasAnswerText(state: State): boolean {
  const at = state.rows.findLastIndex((row) => row.kind === "user");
  return state.rows
    .slice(at + 1)
    .some((row) => (row.kind === "assistant" && row.text.trim() !== "") || row.kind === "tool");
}

/** Whether this turn already carries a notice with this exact text (`noticeSeenThisTurn`). */
function noticeSeenThisTurn(state: State, text: string): boolean {
  const at = state.rows.findLastIndex((row) => row.kind === "user");
  return state.rows.slice(at + 1).some((row) => row.kind === "notice" && row.text === text);
}

/**
 * The index of this turn's "asking it to continue" notice when the cut being
 * reported is the re-ask's OWN round — else `-1` (the TUI's `reaskContinueAt`).
 * The re-ask budget is per turn while the re-ask may run tools and further
 * rounds, so only a cut with nothing but the re-ask's own reply after the line
 * is the same fact continued (Review round 3 MEDIUM-1).
 */
function reaskContinueAt(state: State): number {
  const at = state.rows.findLastIndex((row) => row.kind === "notice");
  const row = at < 0 ? undefined : state.rows[at];
  if (row === undefined || row.kind !== "notice" || row.reask === undefined) {
    return -1;
  }
  // `reasoning` is a ROW here and a flag in the TUI, so it is not a round
  // boundary: leaving it in would make the two folds disagree on the same events
  // (the parity test's own normalization, `transcript-parity.test.ts`).
  const after = state.rows.slice(at + 1).filter((r) => r.kind !== "reasoning");
  const answers = after.filter((r) => r.kind === "assistant").length;
  return after.length === answers && answers <= 1 ? at : -1;
}

/**
 * Swap this turn's "asking it to continue" line for the merged `again` warning,
 * IN PLACE (the TUI's `mergeContinueNotice`): the block keeps its position above
 * the reply, and its KEY (a virtualised list's identity:
 * docs/feat/mobile-harness-notices.md failure modes).
 */
function mergeContinueNotice(state: State, at: number, notice: Notice): State {
  const prev = state.rows[at];
  if (prev === undefined || prev.kind !== "notice") {
    return pushTyped(state, notice);
  }
  const rows = state.rows.slice();
  rows[at] = settledRow(prev, notice);
  return { ...state, rows };
}

/** A typed `Notice` as a row; `reask` marks the live "asking it to continue" line. */
function pushTyped(state: State, notice: Notice, reask?: "answered" | "empty"): State {
  return push(state, (key) => ({
    kind: "notice",
    key,
    text: notice.text,
    ...(notice.level === "warning" ? { level: "warn" as const } : {}),
    ...(notice.detail === undefined ? {} : { detail: notice.detail }),
    ...(reask === undefined ? {} : { reask }),
  }));
}

/** `row` saying `notice` instead: same key, no longer live. */
function settledRow(row: NoticeRow, notice: Notice): NoticeRow {
  const { reask: _spent, detail: _old, level: _level, ...rest } = row;
  return {
    ...rest,
    text: notice.text,
    ...(notice.level === "warning" ? { level: "warn" as const } : {}),
    ...(notice.detail === undefined ? {} : { detail: notice.detail }),
  };
}

/** The TUI's `settleReask`: a completed reply removes the live line, any other end warns. */
export function settleReask(state: State, completed: boolean): State {
  if (!state.rows.some((row) => row.kind === "notice" && row.reask !== undefined)) {
    return state;
  }
  const rows = state.rows.flatMap((row): readonly Row[] => {
    if (row.kind !== "notice" || row.reask === undefined) {
      return [row];
    }
    return completed ? [] : [settledRow(row, cutReplyNotice(row.reask === "answered"))];
  });
  return { ...state, rows };
}

/** The TUI's `dropLeakedRound` (D9): the trailing run of model text and thought. */
export function dropLeakedRound(state: State): State {
  let end = state.rows.length;
  while (end > 0) {
    const kind = state.rows[end - 1]?.kind;
    if (kind !== "assistant" && kind !== "reasoning") {
      break;
    }
    end -= 1;
  }
  return end === state.rows.length ? state : { ...state, rows: state.rows.slice(0, end) };
}

function pushTool(state: State, make: (key: string) => ToolRow): State {
  return push(state, make);
}

/**
 * How many sub-agent activities a row keeps. The phone draws only the latest
 * (the TUI's panel lists more: its cap is 50), so 3 bounds a long child's row.
 */
export const SUB_ACTIVITY_CAP = 3;
/** A sub-agent label's longest (the client already strips and bounds it: belt and braces). */
export const SUB_LABEL_MAX = 120;

const EMPTY_SUB: SubProgress = { activities: [], toolUses: 0, tokens: 0, done: false };

function subLabel(label: string): string {
  return label.length > SUB_LABEL_MAX ? `${label.slice(0, SUB_LABEL_MAX - 1)}…` : label;
}

/** A result lands on its call's row (a result with no call opens one: never dropped). */
function applyToolResult(
  state: State,
  event: Extract<StreamEvent, { type: "tool_result" }>,
  when: At,
): State {
  const at = state.rows.findLastIndex((row) => row.kind === "tool" && row.id === event.id);
  // A diff and an artifact are the two details an own card carries; each stays
  // in its own field (`diff` opens below the row, `artifact` IS the card).
  const settled: ToolDiffDetail | undefined =
    event.result.details?.kind === "diff" ? event.result.details : undefined;
  const artifact: ArtifactMeta | undefined =
    event.result.details?.kind === "artifact" ? event.result.details.artifact : undefined;
  const update = (row: ToolRow): ToolRow => ({
    ...row,
    // A refusal with a reply is its own status (the TUI shows `✗ Denied · <text>`).
    status:
      event.result.denialReply !== undefined
        ? "denied"
        : event.result.isError === true
          ? "error"
          : "ok",
    output: event.result.content,
    ...(settled !== undefined ? { diff: settled } : {}),
    ...(artifact !== undefined ? { artifact } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.result.hook !== undefined ? { hook: event.result.hook } : {}),
    ...(event.result.spill !== undefined ? { spill: event.result.spill } : {}),
    ...(event.result.denialReply !== undefined ? { denialReply: event.result.denialReply } : {}),
    ...(when.at === undefined ? {} : { endedAt: when.at }),
  });
  if (at >= 0) {
    const row = state.rows[at] as ToolRow;
    const rows = [...state.rows];
    rows[at] = update(row);
    return { ...state, rows };
  }
  return push(state, (key) =>
    update({
      kind: "tool",
      key,
      id: event.id,
      name: event.name,
      label: toolLabel(event.name),
      args: "",
      status: "running",
      // No call row existed (a truncated history): THIS is its creation.
      ...when,
    }),
  );
}

/** Replace a tool row (by id) via `fn`; a no-op when it is not there. */
function updateTool(state: State, id: string, fn: (row: ToolRow) => ToolRow): State {
  const at = state.rows.findLastIndex((row) => row.kind === "tool" && row.id === id);
  if (at < 0) {
    return state;
  }
  const row = state.rows[at] as ToolRow;
  const nextRow = fn(row);
  if (nextRow === row) {
    return state;
  }
  const rows = [...state.rows];
  rows[at] = nextRow;
  return { ...state, rows };
}

/** Whether `text` is a context reset's restart prompt (the history mapper's rule). */
export function isRestartPrompt(text: string): boolean {
  return restartPromptOf(text) !== null;
}
