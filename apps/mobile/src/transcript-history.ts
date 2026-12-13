/**
 * The daemon's history (`ChatMessage[]`) as transcript rows — the same view the
 * TUI's `messagesToItems` builds (`packages/tui/src/resume.ts`), for the phone.
 *
 * Why a copy instead of an import: the TUI's resume pulls `@tentacle/agent` at
 * runtime (`restartPromptOf`), which the app bundle must not carry (plan P8 /
 * Owner Q5). The ONE format string this repeats — the context-reset header — is
 * pinned to the real function by `test/transcript-parity.test.ts`.
 */
import type { ChatMessage, Notice } from "@tentacle/core";
import {
  COMPACTION_SUMMARY_HEAD,
  compactionOf,
  compactionSeparatorText,
  jobEndOfNote,
  splitFileBlocks,
  toolLabel,
} from "@tentacle/core";
import {
  type ContextRow,
  type ImageRef,
  type NoticeRow,
  type Row,
  imageRef,
  mediaRowText,
} from "./transcript-rows.ts";

/** The context reset's header (mirrors `agent/src/context-reset.ts`; pinned by a test). */
export const CONTEXT_RESET_HEADER =
  "[context reset] You renewed your own context with context_reset.\nEverything before it was discarded. Your restart prompt:";

const OPEN = "\n<restart_prompt>\n";
const CLOSE = "\n</restart_prompt>";

/**
 * The restart prompt a context reset's first user message carries, or null for
 * any other content (`restartPromptOf`, duplicated — see the module comment).
 */
export function restartPromptOf(content: string): string | null {
  const head = `${CONTEXT_RESET_HEADER}${OPEN}`;
  if (!content.startsWith(head)) {
    return null;
  }
  const end = content.lastIndexOf(CLOSE);
  return end < head.length ? null : content.slice(head.length, end);
}

/**
 * A compaction as ONE timeline STEP (1A of docs/feat/mobile-reset-in-timeline.md),
 * whatever device made it and whenever it is seen — live from another device or
 * after a reopen — replacing the old `compacted · ctx A → B` separator notice.
 * `figures` is the separator's own wording minus the word (`ctx 182k → ~9k`),
 * and absent when the summary carries none (a legacy one): never a faked number.
 */
export function compactionRow(key: string, messages: readonly ChatMessage[]): ContextRow {
  const summary = messages.find((m) => compactionOf(m) !== null);
  const view = summary === undefined ? {} : (compactionOf(summary) ?? {});
  const figures = compactionSeparatorText(view).replace(/^compacted · /, "");
  return {
    kind: "context",
    key,
    event: "compact",
    body: summary === undefined ? "" : summaryBody(summary.content),
    ...(figures === "compacted" ? {} : { figures }),
  };
}

/**
 * A compaction summary's body: the message's content WITHOUT its head line —
 * the running-jobs and skills notes stay, because they are part of what the
 * model continues from (`packages/agent/src/compact.ts:342`). A message whose
 * content does not open with the head (a newer daemon's shape) is shown whole:
 * honest, never a guess at what to cut.
 */
function summaryBody(content: string): string {
  return content.startsWith(COMPACTION_SUMMARY_HEAD)
    ? content.slice(COMPACTION_SUMMARY_HEAD.length).replace(/^\n+/, "")
    : content;
}

/** One job-end line as a row: the live fold and a history build the SAME one. */
export function jobEndRow(key: string, notice: Notice): NoticeRow {
  return {
    kind: "notice",
    key,
    text: notice.text,
    ...(notice.level === "warning" ? { level: "warn" as const } : {}),
    ...(notice.detail === undefined ? {} : { detail: notice.detail }),
  };
}

/** A tentacle-written note (a job's exit, a sub-agent's report): a notice, never a user row. */
function noteRow(key: string, m: ChatMessage): Row {
  // A job's or sub-agent's end reads as it did live, never as the note written
  // for the model (docs/fix/job-end-parity.md). `note` stays: Activity joins on it.
  const end = jobEndOfNote(m);
  if (end !== null) {
    return {
      ...jobEndRow(key, end.notice),
      ...(end.body === undefined ? {} : { body: end.body }),
      ...(m.note === undefined ? {} : { note: m.note }),
    };
  }
  const [first = "", ...rest] = m.content.split("\n");
  const body = rest.join("\n").trim();
  return {
    kind: "notice",
    key,
    text: first,
    ...(body === "" ? {} : { body }),
    ...(m.note === undefined ? {} : { note: m.note }),
  };
}

/**
 * The arrival time of message `index`, as a spreadable row property: `{}` when
 * nothing is known (no `times`, a short array, or `0` — a message a reload or
 * compaction re-logged was not received now, docs/fix/mobile-open-at-end.md).
 */
function atOf(times: readonly number[] | undefined, index: number): { at?: number } {
  const at = times?.[index];
  return at !== undefined && at > 0 ? { at } : {};
}

/**
 * A stored user message's text and its document rows (D5, the TUI's
 * `userMessageView`): WITH `media` the `<file …>` blocks are stripped — the
 * model has that text, the person has the file it came from — and each entry
 * becomes one row. WITHOUT `media` (an older log, a build that dropped the
 * field) the content is shown RAW: honest degradation, never a guess about
 * which `<file>` block was a PDF.
 */
function userMessageOf(m: ChatMessage): { text: string; documents?: readonly string[] } {
  const media = m.media;
  if (media === undefined || media.length === 0) {
    return { text: m.content };
  }
  return { text: splitFileBlocks(m.content).text, documents: media.map(mediaRowText) };
}

/**
 * Rows for `messages`; `nextKey` mints one key per row (the fold's own counter).
 * `times` is the daemon's `SnapshotResult.times`, index-aligned with `messages`
 * (docs/fix/mobile-open-at-end.md, slice B): a row whose time is `0` (not known
 * — a message a reload or compaction re-logged) carries none at all.
 */
export function historyRows(
  messages: readonly ChatMessage[],
  nextKey: () => string,
  times?: readonly number[],
): readonly Row[] {
  const rows: Row[] = [];
  /** toolCallId → index in `rows` (a result lands on its call's row). */
  const toolAt = new Map<string, number>();
  for (const [index, m] of messages.entries()) {
    const at = atOf(times, index);
    if (m.role === "system") {
      continue; // the system prompt is not visible
    }
    if (m.role === "user") {
      const restart = restartPromptOf(m.content);
      if (restart !== null) {
        // A context reset is ONE step holding the restart prompt (1A): the old
        // divider notice plus a user-shaped bubble are both gone.
        rows.push({ kind: "context", key: nextKey(), event: "reset", body: restart, ...at });
      } else if (compactionOf(m) !== null) {
        rows.push({ ...compactionRow(nextKey(), [m]), ...at });
      } else if (m.note !== undefined) {
        rows.push(noteRow(nextKey(), m));
      } else {
        const own = userMessageOf(m);
        rows.push({
          kind: "user",
          key: nextKey(),
          text: own.text,
          images: (m.attachments ?? []).map((ref): ImageRef => imageRef(ref)),
          ...(own.documents === undefined ? {} : { documents: own.documents }),
          // A fired wake's record (docs/feat/scheduled-fire-row.md): the same
          // `schedule` a live turn's ref gives, so the node is identical.
          ...(m.scheduled === undefined ? {} : { schedule: m.scheduled }),
          ...at,
        });
      }
    } else if (m.role === "assistant") {
      // The round's thinking, as stored: a placeholder with its duration only
      // (docs/fix/thought-placeholder.md). Before the text it is its own
      // `Thought · 12 s` row; before a call it folds into that step — the
      // layout decides, as for a live reasoning row.
      if (m.thought !== undefined) {
        rows.push({ kind: "reasoning", key: nextKey(), text: "", version: 0, ms: m.thought.ms });
      }
      if (m.content.trim() !== "") {
        rows.push({
          kind: "assistant",
          key: nextKey(),
          text: m.content,
          version: m.content.length,
          ...at,
        });
      }
      for (const call of m.toolCalls ?? []) {
        toolAt.set(call.id, rows.length);
        rows.push({
          kind: "tool",
          key: nextKey(),
          id: call.id,
          name: call.name,
          label: toolLabel(call.name),
          args: call.arguments,
          // Not known to have run until its result is in this history: a call
          // without one is IN FLIGHT at the snapshot's cut (waiting for its ask,
          // or running) — never drawn finished (docs/fix/browser-ask-banner.md).
          // `queued` is unsettled, so the replayed phase still moves it; its
          // result (below) settles it.
          status: "queued",
          ...at,
        });
      }
    } else if (m.role === "tool") {
      // This result's own daemon time: where a thinking period after it starts.
      const ended = atOf(times, index).at;
      const at = m.toolCallId !== undefined ? toolAt.get(m.toolCallId) : undefined;
      const tool = at !== undefined ? rows[at] : undefined;
      if (at !== undefined && tool?.kind === "tool") {
        rows[at] = {
          ...tool,
          output: m.content,
          // A refused call is known from its reply, a failed one from its stored
          // flag (docs/fix/mobile-qa-1117.md, bug 2): the status live showed.
          status: m.denialReply !== undefined ? "denied" : m.isError === true ? "error" : "ok",
          ...(m.spill !== undefined ? { spill: m.spill } : {}),
          ...(m.denialReply !== undefined ? { denialReply: m.denialReply } : {}),
          ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
          ...(ended === undefined ? {} : { endedAt: ended }),
        };
      } else {
        // A result with no matching call (a truncated history): shown plainly.
        rows.push({ kind: "notice", key: nextKey(), text: m.content });
      }
    }
  }
  return rows;
}
