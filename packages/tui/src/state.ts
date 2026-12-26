/**
 * Display state model + pure reducer.
 *
 * Translates the agent's `AgentEvent` stream into a flat list of display items
 * (the transcript), token totals, and timing anchors. The TUI renders this list
 * itself into a virtualized scroll buffer (see `render-lines.ts`), so — unlike
 * an Ink `<Static>` approach — there is no committed/active split here: the last
 * item may still be streaming. Keeping the reducer pure makes the whole UI
 * logic testable without React.
 */
import type { AgentEvent, AgentStopReason } from "@tentacle/agent";
import type {
  AttachmentRef,
  ChatMessage,
  ScheduledRef,
  ToolResult,
  ToolResultDetail,
  ToolResultSpill,
} from "@tentacle/core";
import {
  CONNECTION_DROPPED_HEADLINE,
  type JobRowView,
  type Notice,
  compactionOf,
  cutReplyNotice,
  describeNotice,
  emptyTurnNotice,
  info,
  jobEndNotice,
  jobNaming,
  noticeRow,
  unsupportedText,
  warning,
} from "@tentacle/core";
import { imageRowText } from "./attach-draft.ts";
import { oneLine } from "./commands.ts";
import { HOP_WAKE_ROW } from "./hop-wake.ts";
import type { PaletteName } from "./mascot.ts";
import { type ArtifactCardMap, compactionItemOf, messagesToItems } from "./resume.ts";
import {
  type RateState,
  foldDelta,
  foldToolStart,
  foldTurnEnd,
  foldUsage,
  formatSummary,
  resetRate,
  showSummary,
  turnSummary,
} from "./token-rate.ts";
import { nextToolStatus } from "./tool-phase-view.ts";

/**
 * `queued`: approved in a parallel group, not started yet
 * (docs/feat/parallel-tools.md); unanswered like `running`, but never blinks.
 */
export type ToolStatus = "queued" | "running" | "ok" | "error";

export interface UserItem {
  readonly kind: "user";
  readonly text: string;
  /**
   * The prompt's attachment rows, precomputed (`[image: name]`, docs/feat/attachments-tui.md
   * D7): one line under the text, and for an attachment-only prompt the ONLY rows.
   */
  readonly images?: readonly string[];
  /**
   * The prompt's PDF rows (`[pdf: report.pdf · 2 pp]`, docs/feat/pdf-read.md D5):
   * after the image rows, in the same slot — the block itself is never shown.
   */
  readonly documents?: readonly string[];
  /** The model's restart prompt after a context reset (labelled "restart prompt"). */
  readonly restart?: true;
  /**
   * The scheduled wake that started this turn (docs/feat/scheduled-fire-row.md):
   * live, the `turn_start.schedule` ref; reloaded, `ChatMessage.scheduled` —
   * the same record, so the row is the same. Absent for an ordinary turn and
   * for an older daemon or log: the row then reads the durable
   * `[scheduled sc-1 · …]` prefix in `text` (`firedRowLines`).
   */
  readonly schedule?: ScheduledRef;
}

export interface AssistantItem {
  readonly kind: "assistant";
  readonly text: string;
  /**
   * A command's reply (`/mcp`, `/model`, …), rendered like the model's text.
   * Model text never extends it: a notice can land mid-reply (or, for an async
   * one like `/mcp`, after the next prompt started), so the next chunk opens a
   * new item instead of merging into the notice.
   */
  readonly notice?: true;
}

/** A standalone system line (e.g. a background job finishing). */
export interface NoticeItem {
  readonly kind: "notice";
  readonly text: string;
  /** The reason under `⎿` (`Notice.detail`): its own field, never parsed from `text`. */
  readonly detail?: string;
  /**
   * `warn` for something that went WRONG and the person should see (a reply cut
   * at its output limit, an empty turn, a failed compaction); absent means info.
   * It adds the WORD «Warning» to the line (docs/fix/notice-typed.md) — the
   * owner is colour-blind, so the word is the signal and amber only a cue.
   */
  readonly level?: "warn";
  /**
   * A re-ask is running for this cut reply (docs/feat/notices-wording.md D13):
   * display bookkeeping, settled at the turn's end (`settleReask`). It says
   * whether any of the reply had reached the screen, for the wording the line
   * takes when the turn ends any other way than completed.
   */
  readonly reask?: "answered" | "empty";
  /** A grey aside after the text (`(/settings sync to use this terminal's values, or /clear)`): its own field, never parsed from `text`. */
  readonly hint?: string;
  /** Identifies a background-job notice so the live + event paths dedupe. */
  readonly jobId?: string;
  /** Drawn as a full-width rule around `text` (the context-reset separator). */
  readonly separator?: true;
  /**
   * From the host's `NoticeFeed` (an attach's notice is raised before its
   * history arrives): a history that replaces the transcript keeps it, after
   * the history (docs/fix/detach-live.md A6).
   */
  readonly host?: true;
  /**
   * A tentacle note's body (a finished sub-agent's report): shown under `text`
   * only when expanded (Ctrl+O), else hinted at (docs/feat/subagent-ledger-log.md).
   */
  readonly body?: string;
  /** Which `ChatMessage.note.kind` this notice came from (display only). */
  readonly noteKind?: string;
}

/** Live progress of a sub-agent spawned by an `agent_task` tool call. */
export interface SubAgentProgress {
  readonly agentType: string;
  readonly description: string;
  /** Child tool-call labels, newest last (capped). */
  readonly activities: readonly string[];
  readonly toolUses: number;
  /**
   * The sub-agent's OWN tokens (prompt + completion, summed over its model calls).
   * Shown on its row only: never in `sessionTokens` nor the context meter (owner 2026-10-26).
   */
  readonly tokens: number;
  readonly done: boolean;
  /**
   * Why it stopped (`end_turn`, `error`, `cancelled`, `max_iterations`, and
   * `background` when it MOVED to the background while it ran). Set with
   * `done` by `subagent_end`. Absent only while it runs — a finished child
   * always has one: `AgentEvent.stopReason` is required (`agent.ts:264-269`)
   * and the client DROPS a `subagent_end` without it
   * (`client/src/mapping.ts:128-136`). Optional so a hand-built state still
   * types.
   */
  readonly stopReason?: string;
  /**
   * The `sa-N` it became, when it MOVED to the background
   * (docs/feat/subagent-detach.md): its report arrives later as a
   * `[background]` note, so the block says where the work went.
   */
  readonly movedTo?: string;
}

export interface ToolItem {
  readonly kind: "tool";
  readonly id: string;
  readonly name: string;
  readonly args: string;
  readonly status: ToolStatus;
  readonly resultText?: string;
  readonly detail?: ToolResultDetail;
  /** A user hook blocked this call or rewrote its input (H1, docs/feat/hooks-core.md). */
  readonly hook?: ToolResult["hook"];
  /** The result was spilled: shown as a short note, not the model's banner (docs/feat/tui-spill-note.md). */
  readonly spill?: ToolResultSpill;
  /** The daemon-measured run time; absent when the tool never ran or the record predates it (docs/fix/tool-duration.md). */
  readonly durationMs?: number;
  /** Refused with the person's reply: shown as `✗ Denied · <text>`, not the model's text (docs/feat/permission-reply.md). */
  readonly denialReply?: string;
  /** Set when this tool call is a sub-agent (`agent_task`) with nested progress. */
  readonly sub?: SubAgentProgress;
  /**
   * How a call about a background job is DRAWN. Set only by `job-items.ts`'s
   * render-time projection: never by the fold, never persisted.
   */
  readonly job?: JobRowView;
}

/**
 * The startup header (docs/feat/tui-mascot.md D2): tentacle and its version,
 * the model and folder, the `/help` hint, and beside them the mascot.
 *
 * A display-only kind of its OWN, never a flag on the assistant item, so it can
 * never merge with streamed model text (`chat` extends a trailing assistant
 * item), be counted as an answer, or be exported by `/save` as `## Assistant`.
 * It is not persisted: a resume rebuilds items from messages, and a fresh
 * session's header is seeded at mount (AGENTS §7 persistence).
 */
export interface HeaderItem {
  readonly kind: "header";
  /** The CLI's release version; absent → line 1 is `tentacle` alone. */
  readonly version?: string;
  /** What is PAINTED as the model's name (`modelLabel ?? model`). */
  readonly model: string;
  readonly cwd: string;
  /** `os.homedir()`, so the cwd reads `~/…`. */
  readonly home?: string;
  /** Picked once at mount: random per start, stable across every re-render. */
  readonly palette: PaletteName;
}

export type DisplayItem =
  | UserItem
  | AssistantItem
  | ToolItem
  | NoticeItem
  | HeaderItem
  | CommandItem
  | RateItem;

/**
 * A finished turn's speed line (docs/feat/tui-tokens-per-second.md D4): `1.8k tok
 * in 43 s · 42 tok/s · first token 1.2 s`, dim, under the LAST reply only (a new
 * turn's line replaces the earlier one: `withRateSummary`). A display-only
 * kind of its OWN (modelled on `HeaderItem`): never a prompt row like `command`,
 * never a `notice` that `/save` exports, never rebuilt by a resume (items are
 * rebuilt from messages only). Appended only when `tui.tokenRate` is `summary`
 * or `both`.
 */
export interface RateItem {
  readonly kind: "rate";
  readonly text: string;
}

/**
 * A slash command the person typed, echoed into the transcript as `› /cmd`
 * (docs/feat/remote-access-ra5.md OD2/OD3). A kind of its OWN, never a
 * `UserItem`: an echo is not a prompt. `lastUserText` (`/retry`) and the
 * "this turn" scopes (`turnNotices`, `turnHasAnswerText`) read the last `user`
 * item, and `/save` exports the conversation — all three must skip it, which
 * they do by construction.
 */
export interface CommandItem {
  readonly kind: "command";
  /** The typed line, exactly as recalled (`oneLine`d): `› /remote-control off`. */
  readonly text: string;
}

export interface TokenTotals {
  readonly prompt: number;
  readonly completion: number;
}

export interface DisplayState {
  /** The transcript, oldest first. The final item may still be streaming. */
  readonly items: readonly DisplayItem[];
  readonly running: boolean;
  readonly reasoning: boolean;
  readonly reasoningStartedAt: number | null;
  readonly turnStartedAt: number | null;
  readonly sessionTokens: TokenTotals;
  readonly lastTurnTokens: TokenTotals | null;
  readonly lastStopReason: AgentStopReason | null;
  /**
   * Tokens per second (docs/feat/tui-tokens-per-second.md): `null` when
   * `tui.tokenRate` is `off` — every fold below then skips, so the default path
   * does no added work. Seeded once at mount (the mode is a prop, not an event).
   */
  readonly rate: RateState | null;
}

export const initialState: DisplayState = {
  items: [],
  running: false,
  reasoning: false,
  reasoningStartedAt: null,
  turnStartedAt: null,
  sessionTokens: { prompt: 0, completion: 0 },
  lastTurnTokens: null,
  lastStopReason: null,
  rate: null,
};

/** `initialState` for a `/clear`: same transcript-less start, the rate MODE kept. */
export function freshState(prev: DisplayState): DisplayState {
  return { ...initialState, rate: resetRate(prev.rate, 0) };
}

function append(items: readonly DisplayItem[], item: DisplayItem): DisplayItem[] {
  return [...items, item];
}

/**
 * Build the display notice for a finished background job. It is named by core's
 * `jobNaming` (D10): its name when valid, else `job #N`/`agent #N` — never by
 * `jobId`, which only dedupes the two feeds — and its note is the intent, else
 * the command (docs/feat/job-rows-s3.md D10).
 */
export function backgroundExitNotice(
  jobId: string,
  naming: { readonly label: string; readonly note: string },
  status: string,
  exitCode: number | null,
  /** Set for a sub-agent's exit: `jobId` is its `sa-N`. */
  agent?: { readonly stopReason: string; readonly error?: string },
): NoticeItem {
  // The words are core's (`jobEndNotice`), the same a resume rebuilds from the
  // note (docs/fix/job-end-parity.md). `label` is a valid name or the unnamed
  // label, which the function derives from the id itself.
  const n = jobEndNotice({
    id: jobId,
    name: naming.label,
    description: naming.note,
    status,
    ...(exitCode !== null ? { exitCode } : {}),
    ...(agent ? { stopReason: agent.stopReason } : {}),
    ...(agent?.error !== undefined ? { why: agent.error } : {}),
  });
  return { ...noticeItemOf(n), jobId };
}

/** A caller's typed {@link Notice} as a transcript item: the ONE level mapping. */
export function noticeItemOf(n: Notice): NoticeItem {
  return {
    kind: "notice",
    text: n.text,
    ...(n.level === "warning" ? { level: "warn" as const } : {}),
    ...(n.detail ? { detail: n.detail } : {}),
  };
}

/** Append a standalone system notice (e.g. a failed session save). */
export function appendNotice(
  state: DisplayState,
  text: string,
  opts: {
    readonly host?: true;
    readonly hint?: string;
    readonly level?: "warn";
    readonly detail?: string;
    /**
     * Drawn as a full-width grey rule instead of a harness line: the context
     * reset's separator and a compaction's (docs/feat/harness-notices.md S3).
     */
    readonly separator?: true;
    /** The rule's body, shown only when expanded (a resumed compaction's brief). */
    readonly body?: string;
  } = {},
): DisplayState {
  const item: NoticeItem = {
    kind: "notice",
    text,
    ...(opts.hint ? { hint: opts.hint } : {}),
    ...(opts.host ? { host: true as const } : {}),
    ...(opts.level ? { level: opts.level } : {}),
    ...(opts.detail ? { detail: opts.detail } : {}),
    ...(opts.separator ? { separator: true as const } : {}),
    ...(opts.body === undefined || opts.body === "" ? {} : { body: opts.body }),
  };
  return { ...state, items: append(state.items, item) };
}

/** This TURN's notices (after the last user item): the dedupe + merge scope. */
function turnNotices(state: DisplayState): readonly NoticeItem[] {
  const at = state.items.findLastIndex((item) => item.kind === "user");
  const rest = state.items.slice(at + 1);
  return rest.filter((item) => item.kind === "notice");
}

/**
 * Whether the transcript already carries a notice whose text is `text` in this
 * TURN — the current turn's items only, so a new message may say the same thing
 * again. Used by the notices that must appear ONCE per turn rather than once per
 * round (a re-asked round repeats its cause, docs/fix/truncated-reply-silent.md).
 */
function noticeSeenThisTurn(state: DisplayState, text: string): boolean {
  return turnNotices(state).some((item) => item.text === text);
}

/**
 * The index of THIS turn's "asked it to continue" notice when the cut being
 * reported is the re-ask's OWN round — else `-1`, and the cut is a new line.
 *
 * Two conditions, because the re-ask budget is per TURN (`MAX_TRUNCATION_REASKS`)
 * while the re-ask itself may run tools and further rounds afterwards
 * (Review round 3 MEDIUM-1):
 * - it is the turn's LAST notice, so nothing has been said since it;
 * - nothing but the re-ask's own reply follows it: at most ONE answer item and
 *   no other item. A tool row (or a second answer item) means a round ENDED in
 *   between, so a cut now is a separate fact far below this line, and rewriting
 *   the line in place would move it (and lose the first fact).
 *
 * "This turn's" falls out of the structure, no separate check: a new turn
 * appends a `user` item, which is neither an answer item nor absent — so an
 * earlier turn's line can never qualify.
 */
function reaskContinueAt(state: DisplayState): number {
  const at = state.items.findLastIndex((item) => item.kind === "notice");
  const notice = at < 0 ? undefined : state.items[at];
  if (notice === undefined || notice.kind !== "notice") {
    return -1;
  }
  if (notice.reask === undefined) {
    return -1;
  }
  const after = state.items.slice(at + 1);
  const answers = after.filter((item) => item.kind === "assistant").length;
  return after.length === answers && answers <= 1 ? at : -1;
}

/**
 * Swap the turn's "asking it to continue" line for the merged `again` warning,
 * IN PLACE: the block keeps its position in the transcript (above the reply that
 * follows the cut) instead of a second line appearing below it.
 */
function mergeContinueNotice(state: DisplayState, at: number, notice: Notice): DisplayState {
  const { reask: _spent, detail: _old, level: _level, ...prev } = state.items[at] as NoticeItem;
  const merged: NoticeItem = { ...prev, ...noticeItemOf(notice) };
  return { ...state, items: [...state.items.slice(0, at), merged, ...state.items.slice(at + 1)] };
}

/**
 * The turn is over: a live "asking it to continue" line is REMOVED when the
 * reply completed, and otherwise becomes the cut warning, in place (D13). It
 * never outlives its turn: it would claim a continuation that is not coming.
 */
export function settleReask(state: DisplayState, completed: boolean): DisplayState {
  if (!state.items.some((item) => item.kind === "notice" && item.reask !== undefined)) {
    return state;
  }
  const items = state.items.flatMap((item): readonly DisplayItem[] => {
    if (item.kind !== "notice" || item.reask === undefined) {
      return [item];
    }
    if (completed) {
      return [];
    }
    const { reask, ...rest } = item;
    return [{ ...rest, ...noticeItemOf(cutReplyNotice(reask === "answered")) }];
  });
  return { ...state, items };
}

/**
 * The transcript without the round the model's leaked tool call streamed (D9):
 * the trailing run of model text. An earlier round ends in a tool call, so a
 * tool row always separates its text from this one.
 */
export function dropLeakedRound(state: DisplayState): DisplayState {
  let end = state.items.length;
  while (end > 0) {
    const item = state.items[end - 1];
    if (item === undefined || item.kind !== "assistant" || item.notice === true) {
      break;
    }
    end -= 1;
  }
  return end === state.items.length ? state : { ...state, items: state.items.slice(0, end) };
}

/**
 * Whether any of this turn's MODEL text reached the screen: a cut reply that had
 * none must not claim "this answer is incomplete" (there is no answer on
 * screen). A command notice (`notice: true`) is not model text.
 */
function turnHasAnswerText(state: DisplayState): boolean {
  const at = state.items.findLastIndex((item) => item.kind === "user");
  return state.items
    .slice(at + 1)
    .some(
      (item) =>
        (item.kind === "assistant" && item.notice !== true && item.text.trim() !== "") ||
        item.kind === "tool",
    );
}

/**
 * A pending entry becomes its outcome: `lines` take its place in the transcript
 * (none: it just goes). Found by identity. If a history reset already took it,
 * the lines are appended, never lost.
 */
export function replaceWithNotices(
  state: DisplayState,
  item: DisplayItem,
  lines: readonly { readonly text: string; readonly hint?: string }[],
): DisplayState {
  const notices = lines.map(
    ({ text, hint }): NoticeItem => ({ kind: "notice", text, ...(hint ? { hint } : {}) }),
  );
  const at = state.items.indexOf(item);
  return {
    ...state,
    items:
      at < 0
        ? [...state.items, ...notices]
        : [...state.items.slice(0, at), ...notices, ...state.items.slice(at + 1)],
  };
}

/**
 * Append a background-job notice, unless one for the same job is already shown
 * — the live `JobController` subscription and the agent's `background_exit`
 * event both surface the same exit, whichever arrives first.
 */
export function appendBackgroundExit(state: DisplayState, notice: NoticeItem): DisplayState {
  if (notice.jobId && state.items.some((i) => i.kind === "notice" && i.jobId === notice.jobId)) {
    return state;
  }
  return { ...state, items: append(state.items, notice) };
}

/** Max child activity lines retained for a sub-agent's nested progress tree. */
const SUB_ACTIVITY_CAP = 50;

const EMPTY_SUB: SubAgentProgress = {
  agentType: "sub-agent",
  description: "",
  activities: [],
  toolUses: 0,
  tokens: 0,
  done: false,
};

/** Replace a tool item (by id) via `fn`; a no-op if it isn't found. */
function updateTool(
  state: DisplayState,
  id: string,
  fn: (tool: ToolItem) => ToolItem,
): DisplayState {
  const idx = state.items.findIndex((i) => i.kind === "tool" && i.id === id);
  const item = idx >= 0 ? state.items[idx] : undefined;
  if (!item || item.kind !== "tool") {
    return state;
  }
  const items = state.items.slice();
  items[idx] = fn(item);
  return { ...state, items };
}

/** A failed turn's headline; its reason is the detail. */
const TURN_FAILED_HEADLINE = "The model returned an error";

/**
 * A daemon loss cut the turn in flight and the session was restored from its
 * history: said once, under the restored transcript (the replace wiped the
 * failed turn's row — docs/fix/silent-turn-end.md, owner's text).
 */
export const TURN_LOST_NOTICE: Notice = warning(
  "Connection lost: turn interrupted, type to continue",
);

/** End a turn abnormally (e.g. a model/network error), surfacing a message. */
export function failTurn(stateIn: DisplayState, message: string, _now: number): DisplayState {
  const state = settleReask(stateIn, false);
  // A cut connection already said it: one event, one line (audit §1 MERGE).
  const said = noticeSeenThisTurn(state, CONNECTION_DROPPED_HEADLINE);
  return {
    ...state,
    items: said
      ? state.items
      : append(state.items, noticeItemOf(warning(TURN_FAILED_HEADLINE, message))),
    running: false,
    reasoning: false,
    reasoningStartedAt: null,
  };
}

/** Begin a new turn: append the user's message and mark the turn running. */
export function startTurn(
  state: DisplayState,
  text: string,
  now: number,
  images?: readonly string[],
  documents?: readonly string[],
): DisplayState {
  return {
    ...state,
    items: append(state.items, {
      kind: "user",
      text,
      ...(images !== undefined && images.length > 0 ? { images } : {}),
      ...(documents !== undefined && documents.length > 0 ? { documents } : {}),
    }),
    running: true,
    reasoning: false,
    reasoningStartedAt: null,
    turnStartedAt: now,
    lastStopReason: null,
    rate: resetRate(state.rate, now),
  };
}

/**
 * Begin an autonomous continuation turn: mark the turn running WITHOUT appending
 * a user message (there is no user input — the agent is reacting to a
 * background-job exit injected server-side at turn start).
 */
export function startContinuation(
  state: DisplayState,
  now: number,
  /** An attach to a turn already running: the rate only saw part of its first round. */
  joined = false,
): DisplayState {
  return {
    ...state,
    running: true,
    reasoning: false,
    reasoningStartedAt: null,
    turnStartedAt: now,
    lastStopReason: null,
    rate: resetRate(state.rate, now, joined),
  };
}

/**
 * Begin a HOP'S OWN WAKE turn (docs/feat/session-hop-ux OD6): running, with a dim
 * `↻ continuing after the move` row instead of a user bubble. A REAL prompt all
 * the same — unlike `startContinuation` it carries the hop's line, and it is saved
 * as conversation — so this only decides what the frame shows at the start.
 */
export function startHopWake(state: DisplayState, now: number): DisplayState {
  return {
    ...startContinuation(state, now),
    items: append(state.items, { kind: "notice", text: HOP_WAKE_ROW }),
  };
}

/**
 * An own prompt lost the slot before its turn streamed anything (another
 * device's turn took it, docs/feat/tui-foreign-turns.md C3): its bubble —
 * `item`, the object `startTurn` appended, removed by IDENTITY, never by text
 * — goes, and the turn is not running. A reset meanwhile already replaced it:
 * nothing to remove.
 */
export function withdrawUserTurn(state: DisplayState, item: DisplayItem | undefined): DisplayState {
  return {
    ...state,
    items: item === undefined ? state.items : state.items.filter((i) => i !== item),
    running: false,
    reasoning: false,
    reasoningStartedAt: null,
  };
}

/**
 * A foreign turn's stream closed with no end (it ended behind a resync's cut):
 * idle, with NO stop reason — its outcome is unknown here and never guessed.
 */
export function endWithoutOutcome(state: DisplayState): DisplayState {
  return {
    ...settleReask(state, false),
    running: false,
    reasoning: false,
    reasoningStartedAt: null,
    lastStopReason: null,
  };
}

/** Append a system line (tentacle speaking): always a notice, never the model's look. */
export function pushNoticeItem(state: DisplayState, notice: Notice): DisplayState {
  return { ...state, items: append(state.items, noticeItemOf(notice)) };
}

/** A host-feed notice: typed, and marked to outlive the history that follows it. */
export function appendHostNotice(state: DisplayState, notice: Notice): DisplayState {
  const item: NoticeItem = { ...noticeItemOf(notice), host: true };
  return { ...state, items: append(state.items, item) };
}

/** Append a command's multi-line ANSWER (`/help`, `/mcp`, …; see `AssistantItem.notice`). */
export function pushReply(state: DisplayState, text: string): DisplayState {
  return { ...state, items: append(state.items, { kind: "assistant", text, notice: true }) };
}

/**
 * The `› /cmd` echo (docs/feat/remote-access-ra5.md OD2/OD3): one row above the
 * command's outcome, for EVERY command the person runs. `raw` is the typed line,
 * made one row; an empty line has nothing to echo.
 */
export function appendCommandEcho(state: DisplayState, raw: string): DisplayState {
  const text = oneLine(raw.trim());
  if (text === "") {
    return state;
  }
  return { ...state, items: append(state.items, { kind: "command", text }) };
}

/** The rate fold of a text/reasoning delta: nothing at all when the key is `off`. */
function foldedDelta(
  state: DisplayState,
  delta: string,
  now: number,
): { readonly rate?: RateState } {
  return state.rate === null ? {} : { rate: foldDelta(state.rate, delta.length, now) };
}

/** `turn_end` with the rate on: close the round, and add the speed line when asked. */
function withRateSummary(state: DisplayState, now: number): DisplayState {
  if (state.rate === null) {
    return state;
  }
  const rate = foldTurnEnd(state.rate, now);
  const summary = showSummary(rate.mode) ? turnSummary(rate) : null;
  return {
    ...state,
    rate,
    // At most ONE speed line in the transcript (docs/fix/tui-rate-last-only.md):
    // the new one replaces every earlier line; with no new line the old stays.
    items:
      summary === null
        ? state.items
        : append(
            state.items.filter((i) => i.kind !== "rate"),
            { kind: "rate", text: formatSummary(summary) },
          ),
  };
}

/** Fold one agent event into the display state. */
export function applyEvent(state: DisplayState, event: AgentEvent, now: number): DisplayState {
  switch (event.type) {
    case "text": {
      const last = state.items.at(-1);
      if (last && last.kind === "assistant" && !last.notice) {
        const items = state.items.slice(0, -1);
        items.push({ kind: "assistant", text: last.text + event.delta });
        return { ...state, items, reasoning: false, ...foldedDelta(state, event.delta, now) };
      }
      return {
        ...state,
        items: append(state.items, { kind: "assistant", text: event.delta }),
        reasoning: false,
        ...foldedDelta(state, event.delta, now),
      };
    }

    case "reasoning":
      return {
        ...state,
        reasoning: true,
        reasoningStartedAt: state.reasoningStartedAt ?? now,
        ...foldedDelta(state, event.delta, now),
      };

    case "tool_start": {
      const tool: ToolItem = {
        kind: "tool",
        id: event.id,
        name: event.name,
        args: event.arguments,
        status: "running",
      };
      return {
        ...state,
        items: append(state.items, tool),
        reasoning: false,
        ...(state.rate === null ? {} : { rate: foldToolStart(state.rate, now) }),
      };
    }

    case "tool_result": {
      const idx = state.items.findIndex((i) => i.kind === "tool" && i.id === event.id);
      const base: ToolItem =
        idx >= 0 && state.items[idx]?.kind === "tool"
          ? (state.items[idx] as ToolItem)
          : {
              kind: "tool",
              id: event.id,
              name: event.name,
              args: "",
              status: "running",
            };
      const finished: ToolItem = {
        ...base,
        status: event.result.isError ? "error" : "ok",
        resultText: event.result.content,
        // The daemon's value only, never this client's receipt time (docs/fix/tool-duration.md).
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        ...(event.result.details ? { detail: event.result.details } : {}),
        ...(event.result.hook ? { hook: event.result.hook } : {}),
        ...(event.result.spill ? { spill: event.result.spill } : {}),
        ...(event.result.denialReply !== undefined
          ? { denialReply: event.result.denialReply }
          : {}),
      };
      const items = state.items.slice();
      if (idx >= 0) {
        items[idx] = finished;
      } else {
        items.push(finished);
      }
      return { ...state, items };
    }

    case "tool_phase": {
      // The latest row of that id; an unknown id creates nothing.
      const idx = state.items.findLastIndex((i) => i.kind === "tool" && i.id === event.id);
      const item = state.items[idx];
      if (item?.kind !== "tool") {
        return state;
      }
      const status = nextToolStatus(item.status, event.phase);
      if (status === item.status) {
        return state;
      }
      const items = state.items.slice();
      items[idx] = { ...item, status };
      return { ...state, items };
    }

    case "usage": {
      const sessionTokens: TokenTotals = {
        prompt: state.sessionTokens.prompt + event.usage.promptTokens,
        completion: state.sessionTokens.completion + event.usage.completionTokens,
      };
      return {
        ...state,
        sessionTokens,
        lastTurnTokens: {
          prompt: event.usage.promptTokens,
          completion: event.usage.completionTokens,
        },
        ...(state.rate === null
          ? {}
          : { rate: foldUsage(state.rate, event.usage.completionTokens, now) }),
      };
    }

    case "subagent_start":
      return updateTool(state, event.id, (t) => ({
        ...t,
        sub: {
          agentType: event.agentType,
          description: event.description,
          activities: [],
          toolUses: 0,
          tokens: 0,
          done: false,
        },
      }));

    case "subagent_usage":
      return updateTool(state, event.id, (t) => {
        const prev = t.sub ?? EMPTY_SUB;
        return {
          ...t,
          sub: { ...prev, tokens: prev.tokens + event.promptTokens + event.completionTokens },
        };
      });

    case "subagent_tool":
      return updateTool(state, event.id, (t) => {
        const prev = t.sub ?? EMPTY_SUB;
        return {
          ...t,
          sub: {
            ...prev,
            activities: [...prev.activities, event.label].slice(-SUB_ACTIVITY_CAP),
            toolUses: prev.toolUses + 1,
          },
        };
      });

    case "subagent_end":
      return updateTool(state, event.id, (t) => ({
        ...t,
        sub: {
          ...(t.sub ?? EMPTY_SUB),
          toolUses: event.toolUses,
          done: true,
          stopReason: event.stopReason,
          ...(event.agentId !== undefined ? { movedTo: event.agentId } : {}),
        },
      }));

    case "background_exit":
      return appendBackgroundExit(
        state,
        backgroundExitNotice(
          event.jobId,
          jobNaming({ command: event.command }, event.jobId),
          event.status,
          event.exitCode,
          event.agent,
        ),
      );

    case "steer":
      // A queued message was injected into the running turn; show it as a user
      // turn at the point it entered the conversation.
      return { ...state, items: append(state.items, { kind: "user", text: event.text }) };

    // A user hook's note is shown, dimmed (R1, docs/feat/hooks-turn.md): a
    // user must see what their hooks injected. The loop's own notes (the
    // nudge, a background note — the exit itself renders from
    // `background_exit`) stay hidden.
    case "context_note":
      return event.reason === "hook" ? appendNotice(state, event.text) : state;

    // The reply was refused as a leaked DSML tool call and the model re-asked:
    // the wrong text is REMOVED and nothing is said (D9). The event keeps its
    // text for the logs and the model (docs/fix/deepseek-dsml-leak.md).
    case "dsml_leak":
      return dropLeakedRound(state);
    case "privacy_notice":
      // A system line in the owner's wording (docs/feat/mobile-sensors-tools.md
      // D5): neutral grey, and the word says WHAT it is even in monochrome.
      return pushNoticeItem(state, info(`Privacy: ${event.text}`));

    // A reply cut at the model's output limit, a stream cut outright, or a
    // context the recovery ladder trimmed/compacted: ONE typed fact, worded by
    // core's `describeNotice` (docs/feat/context-turn-notice.md). A partial
    // answer presented as complete is the bug being fixed; a silent prune is
    // the other one.
    case "turn_notice": {
      const answered = turnHasAnswerText(state);
      if (event.cause === "context_full") {
        // The row is core's: `null` for an auto-compaction, whose barrier
        // already drew the separator with the same figures.
        const row = noticeRow(event, { answered });
        return row === null ? state : pushNoticeItem(state, row);
      }
      // The loop says whether a re-ask is coming; the frontends no longer guess
      // it from the cause. A re-ask that cuts AGAIN is the same fact continued,
      // not a second one: it REPLACES the line it belongs to (in place, so the
      // block keeps its position above the reply) with the merged wording,
      // instead of printing two near-identical lines
      // (docs/feat/harness-notices.md S2.6).
      //
      // Only the re-ask's OWN round merges (`reaskContinueAt`): a cut LATER in
      // the turn — after the re-asked reply ran tools or was followed by more
      // text — is a separate fact and is appended at its own place, never
      // rewritten onto the line near the top of the turn (Review round 3
      // MEDIUM-1). A `stream_cut` is a different fact too (the stream died, no
      // re-ask follows), so it never merges either.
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
      const item = noticeItemOf(notice);
      const live = event.cause === "output_limit" && event.outcome === "retrying";
      const reask = answered ? ("answered" as const) : ("empty" as const);
      return { ...state, items: append(state.items, live ? { ...item, reask } : item) };
    }

    // The turn is ending with nothing produced: SAY so, never leave the screen
    // as it was (the reported "looks hung").
    case "empty_turn":
      return pushNoticeItem(state, emptyTurnNotice());

    // The model was sent a repaired copy of the history: not shown (D1). The
    // event stays for the logs and `tentacle -p`.
    case "history_repaired":
      return state;

    // A daemon-side bookkeeping marker: nothing to render.
    case "history_commit":
      return state;

    // The model renewed its context mid-turn: the transcript stays, the new
    // history follows it (its restart message renders the separator). An
    // in-turn AUTO-compaction (the recovery ladder) also keeps the transcript,
    // but its new history is the OLD one plus a summary — appending it would
    // show the verbatim tail twice — so only the summary's separator rule is
    // added, exactly as a `/compact`'s (review round 1 H1).
    case "context_reset": {
      if (event.cause === "auto_compact") {
        const summary = event.messages.find((message) => compactionOf(message) !== null);
        return summary === undefined
          ? state
          : { ...state, items: append(state.items, compactionItemOf(summary)) };
      }
      return appendHistory(state, event.messages);
    }

    case "turn_end": {
      const settled = {
        ...settleReask(state, event.reason === "end_turn"),
        running: false,
        reasoning: false,
        reasoningStartedAt: null,
        lastStopReason: event.reason,
      };
      return state.rate === null ? settled : withRateSummary(settled, now);
    }
  }
}

/**
 * What a session yields to the App: the agent's events, plus two that only a
 * remote session produces after a reconnect that had to resync — replace the
 * transcript with the daemon's history, and the turn's own prompt re-delivered
 * after that reset (docs/feat/client-reattach.md). Same shape as
 * `@tentacle/client`'s `SessionEvent`.
 */
export type SessionEvent =
  | AgentEvent
  | {
      readonly type: "history_reset";
      readonly messages: readonly ChatMessage[];
      /** The reset follows a turn the daemon lost (docs/fix/silent-turn-end.md). */
      readonly lostTurn?: true;
    }
  | {
      readonly type: "user_message";
      readonly text: string;
      /** The prompt's image refs, when it had any (docs/feat/attachments-tui.md D7). */
      readonly attachments?: readonly AttachmentRef[];
      /**
       * The scheduled wake that started this turn (`turn_start.schedule`,
       * docs/feat/cron-tool.md S5 / D5): the daemon's own claim, already trusted
       * and sanitized by the CLIENT (`firedScheduleRef`, which gates on
       * `daemonWakes`), so this is display data and nothing here acts on it.
       */
      readonly schedule?: ScheduledRef;
    }
  /** A newer daemon's update type this client does not know (once per type per session). */
  | { readonly type: "unsupported"; readonly kind: string };

/** The notice for an update type this client does not know: said once per session. */
export const UNSUPPORTED_NOTICE = unsupportedText("tentacle");

/**
 * Forget the MEASURED context fill after the history this TUI measured was
 * replaced (a `/clear`, a compaction): `lastTurnTokens.prompt` was the fill of a
 * chat that no longer exists, and the meter fell back to it for ever (the
 * measured figure outranks the daemon's count at open, `contextShown`) — so it
 * sat at the old chat's figure until the next turn happened to measure one
 * (docs/fix/connect-functest-batch.md item E). The SESSION totals stay: they
 * are this session's usage, not this history's fill.
 *
 * The caller then asks the daemon for the count of what it holds NOW
 * (`session/context`), which is the meter's figure until a turn measures again.
 */
export function forgetContextFill(state: DisplayState): DisplayState {
  return state.lastTurnTokens === null ? state : { ...state, lastTurnTokens: null };
}

/**
 * Replace the transcript with `messages` (a resync), keeping the turn's state.
 * A call with no result in a turn that is still running is running (or waiting
 * for approval), not done — `messagesToItems` marks every historical call `ok`.
 * The host's notices are kept, after the history.
 *
 * `byCall` is the card metadata this TUI already learned (`artifact/list`): the
 * rebuilt rows carry no `detail`, so it is attached here — a resync must not
 * blank the cards of a session that had them (docs S6a review finding 2).
 */
export function resetHistory(
  state: DisplayState,
  messages: readonly ChatMessage[],
  byCall?: ArtifactCardMap,
): DisplayState {
  const hosted = state.items.filter((item) => item.kind === "notice" && item.host === true);
  return { ...state, items: [...historyItems(state, messages, byCall), ...hosted] };
}

/**
 * Append `messages` after the transcript (a context reset: the old transcript
 * stays on screen, decision 9 of docs/eval/context-reset.md), the turn's state
 * kept — the same item rules as `resetHistory` (and the same `byCall` join).
 */
export function appendHistory(
  state: DisplayState,
  messages: readonly ChatMessage[],
  byCall?: ArtifactCardMap,
): DisplayState {
  return { ...state, items: [...state.items, ...historyItems(state, messages, byCall)] };
}

function historyItems(
  state: DisplayState,
  messages: readonly ChatMessage[],
  byCall?: ArtifactCardMap,
): DisplayItem[] {
  return messagesToItems(messages, byCall).map((item) =>
    state.running && item.kind === "tool" && item.resultText === undefined
      ? { ...item, status: "running" as const }
      : item,
  );
}

/** Fold one session event: the two reconnect events here, everything else in `applyEvent`. */
export function applySessionEvent(
  state: DisplayState,
  event: SessionEvent,
  now: number,
): DisplayState {
  if (event.type === "history_reset") {
    const reset = resetHistory(state, event.messages);
    return event.lostTurn
      ? { ...reset, items: append(reset.items, noticeItemOf(TURN_LOST_NOTICE)) }
      : reset;
  }
  if (event.type === "user_message") {
    return {
      ...state,
      items: append(state.items, {
        kind: "user",
        text: event.text,
        ...(event.attachments !== undefined && event.attachments.length > 0
          ? { images: event.attachments.map(imageRowText) }
          : {}),
        // A PDF's chip is NOT on the wire (docs/feat/pdf-read.md D6): the daemon
        // sends `media` into the message it persists, never into `turn_start`,
        // so another device's PDF prompt shows its text here and its chip when
        // the transcript is reloaded from the log (`resume.ts`, which reads
        // `ChatMessage.media`). Said plainly rather than guessed at: naming a
        // chip this build was never told about would be an invention.
        // Its own row (cron-tool S5, M4 option B); absent paints option A.
        ...(event.schedule === undefined ? {} : { schedule: event.schedule }),
      }),
    };
  }
  if (event.type === "unsupported") {
    const said = state.items.some((i) => i.kind === "notice" && i.text === UNSUPPORTED_NOTICE);
    return said ? state : appendNotice(state, UNSUPPORTED_NOTICE);
  }
  return applyEvent(state, event, now);
}
