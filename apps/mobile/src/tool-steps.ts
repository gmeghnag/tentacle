/**
 * How transcript rows become a thread of steps (docs/feat/mobile-tool-rows.md,
 * Design 2, mockup C). Pure and React-free (AGENTS §7): the screen memoises
 * `stepLayout(rows, running)` and each cell only draws what it is told.
 *
 * The contract is ONE list cell per row: the FlatList's data is the rows
 * (`listData`: same keys and indices, so "Show in chat" and open-at-end's follow
 * hold; the row a stream is writing is a stand-in), and the layout only says how
 * a row draws — a reasoning row folded into a step draws nothing (`hidden`); the
 * live "Thinking…" node is the list's footer (`tail`).
 */
import {
  type GroupInput,
  type JobRowView,
  type ToolRunGroup,
  groupSummary,
  shellExitCode,
  shellRowParts,
  toolRunGroups,
} from "@tentacle/core";
import { chartRowSpec } from "./chart-row.ts";
import { type FileBodyView, fileBodyView } from "./file-body.ts";
import {
  type ToolNameParts,
  type ToolTone,
  bodyCommand,
  liveElapsed,
  outputView,
  rowSubtitle,
  rowSubtitleTail,
  spokenDuration,
  toolMeta,
  toolName,
} from "./tool-summary.ts";
import type { ContextRow, ReasoningRow, Row, ToolRow, ToolStatus } from "./transcript-rows.ts";

/** Draw the thread segment above / below a node. */
export interface ThreadPos {
  readonly up: boolean;
  readonly down: boolean;
}

export interface StepNodeCell {
  readonly kind: "step";
  readonly thought: string | null;
  readonly thoughtFirst: boolean;
  readonly thread: ThreadPos;
  /**
   * The call the ask is for (docs/feat/mobile-tool-group-live.md D5): a steady
   * ring and «waiting for you», no clock and no blink. Absent: an ordinary step.
   */
  readonly waiting?: boolean;
}

export type StepCell =
  /** A reasoning row folded into a step, or into the live tail. */
  | { readonly kind: "hidden" }
  /**
   * A tool row; `thought` = the reasoning text folded into it, if any (live
   * only); `thoughtFirst` = a thought preceded it, text or stored placeholder
   * (docs/fix/thought-placeholder.md — "thought first" in its label).
   */
  | StepNodeCell
  /**
   * The FIRST row of a run of at least `minRun` calls (docs/feat/tool-group.md):
   * the anchor that draws the group's row (`groupCellView`), so keys and indices
   * never move. `step` is what the row would draw alone; `current` the call a
   * live row shows.
   */
  | {
      readonly kind: "group";
      readonly groupKey: string;
      readonly summary: string;
      /**
       * The live slot (docs/feat/mobile-tool-group-live.md D2): `null` closed (the
       * summary row), `"tool"` open with `current` live (this row IS the live
       * step), `"thinking"` open while the model thinks (the footer «Thinking» is
       * the slot, this row draws nothing collapsed).
       */
      readonly phase: "tool" | "thinking" | null;
      readonly current: ToolRow;
      readonly step: StepNodeCell;
      /**
       * A thought that came BEFORE the group's first call: the anchor draws it
       * right under the header (the list follows the header, D4), so the header
       * never moves down on tap. Absent: none.
       */
      readonly lead?: { readonly ms: number | undefined; readonly thread: ThreadPos };
    }
  /** Any other row of that run: today's step when the group is open, else nothing. */
  | { readonly kind: "member"; readonly groupKey: string; readonly step: StepNodeCell }
  /**
   * A thought of the group's expanded list (docs/feat/mobile-tool-group-live.md
   * D4): set on the batch's FIRST row, the others stay `hidden`. Drawn only while
   * the group is expanded (`groupThoughtCellView`).
   */
  | {
      readonly kind: "groupThought";
      readonly groupKey: string;
      readonly ms: number | undefined;
      readonly thread: ThreadPos;
    }
  /**
   * An orphan thought: reasoning with no tool to fold into (Owner Q1), drawn
   * `Thought · 12 s`, collapsed and not expandable (owner decision 2,
   * docs/fix/thought-placeholder.md). `ms` absent = not measured (no clock).
   */
  | { readonly kind: "thought"; readonly ms: number | undefined; readonly thread: ThreadPos }
  /**
   * A context reset or a compaction as a node of the rail
   * (docs/feat/mobile-reset-in-timeline.md 1A): the row's own body is drawn by
   * `contextRowView`, this only places it on the thread.
   */
  | { readonly kind: "context"; readonly thread: ThreadPos };

/** The row a stream is still writing: the last row while a turn runs, when it is text or reasoning. */
export function liveRow(rows: readonly Row[], running: boolean): Row | null {
  const last = rows.at(-1);
  return running && (last?.kind === "assistant" || last?.kind === "reasoning") ? last : null;
}

/**
 * The list's stand-in for the live row (same key, same index; it never changes
 * while that row streams): its content is read from the `tail` slice, so a delta
 * leaves the `FlatList` data alone (docs/feat/mobile-ui-fluidity-s4.md).
 */
export interface LiveSlot {
  readonly kind: "live";
  readonly key: string;
}

export type ListItem = Row | LiveSlot;

/** The `FlatList` data: the settled rows, then the stand-in when a row is live. */
export function listData(settled: readonly Row[], liveKey: string | null): readonly ListItem[] {
  return liveKey === null ? settled : [...settled, { kind: "live", key: liveKey }];
}

export interface StepLayout {
  /** By row key. A row absent from the map (user, text, notice) draws as today. */
  readonly cells: ReadonlyMap<string, StepCell>;
  /**
   * The live "Thinking…" footer node (Owner Q2), or null. `thought` is the live
   * reasoning ("" before any); `up` = it continues the thread of the node above;
   * `since` = when this thinking period began (epoch ms, `thinkingSince`), absent
   * when no row says.
   */
  readonly tail: {
    readonly thought: string;
    readonly up: boolean;
    readonly since?: number;
  } | null;
}

const FINISHED: ReadonlySet<ToolStatus> = new Set(["ok", "error", "denied"]);

const HIDDEN: StepCell = { kind: "hidden" };

/** Reasoning texts joined by a blank line; null when they say nothing. */
function joined(rows: readonly ReasoningRow[]): string | null {
  const texts = rows.map((r) => r.text.trim()).filter((t) => t !== "");
  return texts.length === 0 ? null : texts.join("\n\n");
}

/** A stored placeholder (a reload's reasoning row: no text, a duration). */
function placeheld(rows: readonly ReasoningRow[]): boolean {
  return rows.some((r) => r.ms !== undefined);
}

/** The runs' total duration, or undefined when none was measured. */
function totalMs(rows: readonly ReasoningRow[]): number | undefined {
  const measured = rows.flatMap((r) => (r.ms === undefined ? [] : [r.ms]));
  return measured.length === 0 ? undefined : measured.reduce((a, b) => a + b, 0);
}

/**
 * While `running`, the turn is "thinking" when the last row is reasoning, a
 * finished tool (and no tool of its trailing batch still runs or waits), the
 * user's own prompt, or a context step (a reset / compaction starts a new round,
 * so the model is about to answer). Streaming text or a running tool is its own
 * signal.
 */
function isThinking(rows: readonly Row[], running: boolean, askedCallId?: string): boolean {
  const last = rows.at(-1);
  // A turn blocked on the person's answer is not thinking
  // (docs/fix/browser-ask-banner.md): «Thinking» there told them it ran.
  if (!running || last === undefined || askedCallId !== undefined) {
    return false;
  }
  if (last.kind === "reasoning" || last.kind === "user" || last.kind === "context") {
    return true;
  }
  if (last.kind !== "tool") {
    return false;
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row?.kind !== "tool") {
      break;
    }
    if (!FINISHED.has(row.status)) {
      return false;
    }
  }
  return true;
}

/**
 * When the current thinking period began (docs/feat/mobile-ui-fluidity-s2.md,
 * decision 1), from the ROWS so a remount reads the same origin: the stamp of the
 * row that opened it — the prompt, a context step, or the finished tool batch (its
 * last result) above the trailing reasoning. Any other opener, or one with no
 * stamp → the first trailing reasoning row's; else undefined (no number: never
 * the time something mounted).
 */
function thinkingSince(rows: readonly Row[]): number | undefined {
  let i = rows.length - 1;
  let reasoningAt: number | undefined;
  for (let row = rows[i]; row?.kind === "reasoning"; row = rows[--i]) {
    reasoningAt = row.at;
  }
  const opener = rows[i];
  if (opener?.kind === "user" || opener?.kind === "context") {
    return opener.at ?? reasoningAt;
  }
  let batchEnd: number | undefined;
  for (let row: Row | undefined = opener; row?.kind === "tool"; row = rows[--i]) {
    if (row.endedAt !== undefined) {
      batchEnd = Math.max(batchEnd ?? row.endedAt, row.endedAt);
    }
  }
  return batchEnd ?? reasoningAt;
}

type Node = { key: string } & (
  | { kind: "step"; thought: string | null; thoughtFirst: boolean }
  | { kind: "thought"; ms: number | undefined }
  | { kind: "context" }
);

/** The tool that renews the model's context (its call is one fact with the reset step). */
const CONTEXT_RESET_TOOL = "context_reset";

/**
 * The first row after `from` that says a FACT (a step, a text, a context step…),
 * skipping reasoning: thinking is not a node boundary for the Q3-A merge — a
 * thought between a `context_reset` call and the reset it caused belongs to the
 * round before, and is flushed as an orphan Thought either way.
 */
function nextFactRow(rows: readonly Row[], from: number): Row | undefined {
  for (let i = from + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row !== undefined && row.kind !== "reasoning") {
      return row;
    }
  }
  return undefined;
}

/**
 * The keys of the `context_reset` calls that draw NOTHING (owner Q3-A): a
 * successful call immediately followed by the reset step it produced is the same
 * fact, so live shows one node — exactly what a reopen shows (the call is
 * discarded with the old history). A running, failed or denied call stays an
 * ordinary step: no reset happened.
 */
function mergedResetCalls(rows: readonly Row[]): ReadonlySet<string> {
  const merged = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (row.kind !== "tool" || row.name !== CONTEXT_RESET_TOOL || row.status !== "ok") {
      continue;
    }
    const next = nextFactRow(rows, i);
    if (next?.kind === "context" && next.event === "reset") {
      merged.add(row.key);
    }
  }
  return merged;
}

/**
 * `isBlock`: a tool row that draws as a block instead of a step (a chart, an
 * artifact card). It is not a node: like assistant text, it ends the run and is
 * absent from `cells`, and no thought folds into it.
 */
export function stepLayout(
  rows: readonly Row[],
  running: boolean,
  isBlock: (row: ToolRow) => boolean = () => false,
  /**
   * The call an ask is pending for (docs/feat/mobile-tool-group-live.md D5): it
   * leaves the live slot for its own `waiting` row, and the steps before it close
   * into `Ran …`. Absent: no ask is up.
   */
  askedCallId?: string,
): StepLayout {
  const thinking = isThinking(rows, running, askedCallId);
  const merged = mergedResetCalls(rows);
  const cells = new Map<string, StepCell>();
  // Nodes per run, in order; a run ends at any row that is not a step/thought/
  // context step (hidden cells are transparent).
  const runs: Node[][] = [[]];
  let pending: ReasoningRow[] = [];

  const input: GroupInput[] = rows.map((row) => groupInputOf(row, merged, isBlock, askedCallId));
  // The phone passes `minRun: 1`: a lone call groups too (docs/feat/mobile-tool-group-live.md
  // D1). The TUI keeps core's default (2), so its frames are unchanged.
  const groups = toolRunGroups(input, running, { minRun: 1 });
  const slotThinking = groups.some((g) => {
    const live = g.open ? rows[g.current] : undefined;
    return live?.kind === "tool" && !isLiveStatus(live.status);
  });

  const node = (n: Node): void => {
    runs[runs.length - 1]?.push(n);
  };
  const endRun = (): void => {
    if ((runs.at(-1)?.length ?? 0) > 0) {
      runs.push([]);
    }
  };
  /** Reasoning with no tool to fold into: one Thought node (or nothing, if empty). */
  const flushOrphan = (): void => {
    const first = pending[0];
    if (first !== undefined) {
      for (const r of pending) {
        cells.set(r.key, HIDDEN);
      }
      if (joined(pending) !== null || placeheld(pending)) {
        node({ key: first.key, kind: "thought", ms: totalMs(pending) });
      }
    }
    pending = [];
  };

  let batchOpen = false; // the previous non-hidden row was a tool (a parallel batch)
  for (const row of rows) {
    if (row.kind === "reasoning") {
      pending.push(row);
      batchOpen = false;
      continue;
    }
    if (row.kind === "context") {
      // A step of the rail like a tool's: the reasoning written before it belongs
      // to the round it ENDED, so it flushes as an orphan Thought (never folds
      // into the new round), then the context step joins the thread.
      flushOrphan();
      node({ key: row.key, kind: "context" });
      batchOpen = false;
      continue;
    }
    if (row.kind === "tool" && !isBlock(row)) {
      if (merged.has(row.key)) {
        // The call that caused the reset step below it: one fact, one node (Q3-A).
        // Transparent like a folded reasoning row: it neither ends the run nor
        // opens a batch.
        cells.set(row.key, HIDDEN);
        continue;
      }
      let thought: string | null = null;
      let thoughtFirst = false;
      if (pending.length > 0) {
        for (const r of pending) {
          cells.set(r.key, HIDDEN);
        }
        thought = joined(pending);
        thoughtFirst = thought !== null || placeheld(pending);
        pending = [];
      }
      node({
        key: row.key,
        kind: "step",
        thought: batchOpen ? null : thought,
        thoughtFirst: !batchOpen && thoughtFirst,
      });
      batchOpen = true;
      continue;
    }
    flushOrphan();
    endRun();
    batchOpen = false;
  }

  // The live tail's own reasoning stays the footer's: it becomes a groupThought
  // only once it is no longer the live tail (D4).
  const liveTail = thinking ? (pending[0]?.key ?? undefined) : undefined;

  // Trailing reasoning: the live tail shows it, else it is an orphan.
  let tailThought = "";
  if (thinking && pending.length > 0) {
    for (const r of pending) {
      cells.set(r.key, HIDDEN);
    }
    tailThought = joined(pending) ?? "";
    pending = [];
  } else {
    flushOrphan();
  }

  // The tail continues the thread only if the last non-hidden row is a node —
  // and not while the open group's slot IS the footer «Thinking» (D2).
  const last = runs.at(-1) ?? [];
  const tailJoins = thinking && last.length > 0 && !slotThinking;

  for (const run of runs) {
    run.forEach((n, i) => {
      const thread: ThreadPos = {
        up: i > 0,
        down: i < run.length - 1 || (tailJoins && run === last),
      };
      cells.set(
        n.key,
        n.kind === "step"
          ? { kind: "step", thought: n.thought, thoughtFirst: n.thoughtFirst, thread }
          : n.kind === "context"
            ? { kind: "context", thread }
            : { kind: "thought", ms: n.ms, thread },
      );
    });
  }

  groupCells(rows, groups, cells, liveTail, running);
  // The call the ask is for leaves the slot for its own row: the steady ring and
  // «waiting for you» (D5). It cannot be a group member (`solo` ends the run).
  // The ask names the CALL id (`row.id`); a cell is keyed by the row's own key.
  const askedKey =
    askedCallId === undefined
      ? undefined
      : rows.find((r) => r.kind === "tool" && r.id === askedCallId)?.key;
  const asked = askedKey === undefined ? undefined : cells.get(askedKey);
  if (askedKey !== undefined && asked?.kind === "step") {
    cells.set(askedKey, { ...asked, waiting: true });
  }

  if (!thinking) {
    return { cells, tail: null };
  }
  const since = thinkingSince(rows);
  return {
    cells,
    tail: { thought: tailThought, up: tailJoins, ...(since === undefined ? {} : { since }) },
  };
}

/**
 * The group input of one row: the ONE place a row becomes a `GroupInput`, so the
 * rule (core's `toolRunGroups`) sees the same shape for both phones and tests.
 * `solo`: a block / a sub-agent launch draws alone, and so does the call an ask
 * is for (`askedCallId`, D5).
 */
function groupInputOf(
  row: Row,
  merged: ReadonlySet<string>,
  isBlock: (row: ToolRow) => boolean,
  askedCallId: string | undefined,
): GroupInput {
  if (row.kind === "reasoning" || (row.kind === "tool" && merged.has(row.key))) {
    return "transparent";
  }
  if (row.kind !== "tool") {
    return "gap";
  }
  return {
    id: row.key,
    name: row.name,
    status: row.status,
    // Blocks, a sub-agent launch and the asked call stay solo; a failed or
    // denied call joins the group on the phone and is counted as an error
    // (mobile-tool-group-header decision 1).
    solo: isBlock(row) || row.name === "agent_task" || row.id === askedCallId,
  };
}

/** Live = a call that has not settled: the group's slot shows its own step. */
function isLiveStatus(status: ToolStatus | undefined): boolean {
  return status === "running" || status === "queued";
}

/** One node of a group's expanded list, in row order (D4). */
type GroupItem =
  | { readonly kind: "member"; readonly key: string; readonly n: number }
  | { readonly kind: "thought"; readonly key: string; readonly ms: number | undefined };

/**
 * The group's expanded list, in ROW order (docs/feat/mobile-tool-group-live.md
 * D4): every thought batch folded into a member, plus the one that trails the
 * last member (the batch the gap closed with). A batch with neither a text nor a
 * placeholder yields no node, like `flushOrphan`.
 */
function groupItems(
  rows: readonly Row[],
  g: ToolRunGroup,
  keys: readonly string[],
  liveTail: string | undefined,
): readonly GroupItem[] {
  const at: { readonly at: number; readonly item: GroupItem }[] = [];
  const batch = (from: number, to: number): void => {
    const first = rows[from];
    if (from >= to || first === undefined || first.kind !== "reasoning") {
      return;
    }
    // The batch the footer is drawing right now: not a node yet (D4).
    if (first.key === liveTail) {
      return;
    }
    const thought = rows.slice(from, to).filter((r): r is ReasoningRow => r.kind === "reasoning");
    if (joined(thought) === null && !placeheld(thought)) {
      return;
    }
    at.push({ at: from, item: { kind: "thought", key: first.key, ms: totalMs(thought) } });
  };
  g.members.forEach((m, n) => {
    let from = m;
    while (from > 0 && rows[from - 1]?.kind === "reasoning") {
      from--;
    }
    batch(from, m);
    const key = keys[n];
    if (key !== undefined) {
      at.push({ at: m, item: { kind: "member", key, n } });
    }
  });
  const lastMember = g.members[g.members.length - 1];
  if (lastMember !== undefined) {
    let to = lastMember + 1;
    while (to < rows.length && rows[to]?.kind === "reasoning") {
      to++;
    }
    batch(lastMember + 1, to);
  }
  return at.sort((a, b) => a.at - b.at).map((e) => e.item);
}

/**
 * Runs of at least `minRun` calls become one group (docs/feat/tool-group.md; the
 * rule is core's `toolRunGroups`): the first row's cell turns into the `group`
 * anchor, the others into `member`s, and the span's thought batches into
 * `groupThought` cells (mobile-tool-group-live D2/D4). A sub-agent launch, a
 * block and the call an ask is for draw alone.
 */
function groupCells(
  rows: readonly Row[],
  groups: readonly ToolRunGroup[],
  cells: Map<string, StepCell>,
  liveTail: string | undefined,
  running: boolean,
): void {
  // Only the CURRENT turn can still be live: a call a dead turn left running is stale.
  const turnStart = rows.findLastIndex((r) => r.kind === "user");
  for (const g of groups) {
    const keys = g.members.map((i) => rows[i]?.key ?? "");
    const first = keys[0];
    const current = rows[g.current];
    if (first === undefined || current?.kind !== "tool") {
      continue;
    }
    const groupKey = `group:${first}`;
    // Under the header (mobile-tool-group-header D2) only the step in progress is
    // drawn: the current call's own step while one runs, else nothing (the footer
    // «Thinking» is the slot). Two live rows is the bug that task fixes.
    // A run whose call has not settled is still live (`"tool"`); a closed one is not.
    const stillLive =
      !running || (g.members[0] ?? 0) < turnStart
        ? undefined
        : g.members
            .map((i) => rows[i])
            .find((r): r is ToolRow => r?.kind === "tool" && isLiveStatus(r.status));
    const shown = g.open ? current : (stillLive ?? current);
    const phase: "tool" | "thinking" | null = !g.open
      ? stillLive === undefined
        ? null
        : "tool"
      : isLiveStatus(current.status)
        ? "tool"
        : "thinking";
    // The expanded list is one continuous thread, computed HERE (§7: not in the
    // component): the first item opens it, the last closes it.
    const items = groupItems(rows, g, keys, liveTail);
    const head = items[0];
    const lead =
      head?.kind === "thought"
        ? { ms: head.ms, thread: { up: false, down: items.length > 1 } }
        : undefined;
    items.forEach((item, i) => {
      const thread: ThreadPos = { up: i > 0, down: i < items.length - 1 };
      if (item.kind === "thought" && i === 0) {
        return; // its row stays hidden: the anchor draws it under the header
      }
      if (item.kind === "thought") {
        cells.set(item.key, { kind: "groupThought", groupKey, ms: item.ms, thread });
        return;
      }
      const step = cells.get(item.key);
      if (step?.kind !== "step") {
        return;
      }
      const own: StepNodeCell = { ...step, thread };
      cells.set(
        item.key,
        item.n === 0
          ? {
              kind: "group",
              groupKey,
              summary: groupSummary(g),
              phase,
              current: shown,
              step: own,
              ...(lead !== undefined ? { lead } : {}),
            }
          : { kind: "member", groupKey, step: own },
      );
    });
  }
}

/** What one cell of a run draws (the cell only maps it; `open` = the group's tap state). */
export interface GroupCellView {
  /**
   * `❯ Ran …` from the first call, in EVERY phase (mobile-tool-group-header D2):
   * null only for a member, which draws no header.
   */
  readonly header: { readonly text: string; readonly expanded: boolean } | null;
  /** The step in progress, under the header while collapsed (`phase: "tool"`); else null. */
  readonly live: ToolRow | null;
  /** The row's own step (today's), or null: nothing. */
  readonly step: StepNodeCell | null;
  /** The thought before the first call, drawn under the header while expanded; else null. */
  readonly lead: {
    readonly view: ReturnType<typeof thoughtRowView>;
    readonly thread: ThreadPos;
  } | null;
}

/**
 * The phone's group row (docs/feat/mobile-tool-group-header.md D2). The header
 * is there from the first call and counts live. Collapsed, ONLY the step in
 * progress sits under it: `live` while a call runs; nothing in `"thinking"`
 * (the footer IS the slot, so a «Thinking» row never stacks under a finished
 * call) and nothing once the run is closed. Tapped, the header turns `⌄` and
 * the expanded list (D4) follows, the running step its own member row.
 */
export function groupCellView(
  cell: Extract<StepCell, { kind: "group" | "member" }>,
  open: boolean,
): GroupCellView {
  if (cell.kind === "member") {
    return { header: null, live: null, step: open ? cell.step : null, lead: null };
  }
  const lead =
    open && cell.lead !== undefined
      ? { view: thoughtRowView(cell.lead), thread: cell.lead.thread }
      : null;
  return {
    header: { text: cell.summary, expanded: open },
    live: !open && cell.phase === "tool" ? cell.current : null,
    step: open ? cell.step : null,
    lead,
  };
}

/**
 * A thought of a group's expanded list (D4): the existing `Thought · 12 s` node
 * while the group is open, nothing while it is collapsed — the expanded list is
 * the only place a grouped thought shows (rule 4; the live slot owns the row).
 */
export function groupThoughtCellView(
  cell: Extract<StepCell, { kind: "groupThought" }>,
  open: boolean,
): ReturnType<typeof thoughtRowView> | null {
  return open ? thoughtRowView(cell) : null;
}

const STATUS_WORD: Readonly<Record<ToolStatus, string>> = {
  ok: "succeeded",
  error: "failed",
  denied: "denied",
  running: "running",
  queued: "queued",
};

/**
 * One VoiceOver label per step: `Bash, ls -la x, succeeded, 14 milliseconds,
 * thought first`. Parts the row does not know are left out, never invented.
 */
export function stepA11yLabel(
  row: Pick<
    ToolRow,
    "name" | "label" | "args" | "status" | "durationMs" | "diff" | "output" | "spill"
  >,
  thought: boolean,
): string {
  const name = toolName(row.name, row.label);
  const parts = [name.server === undefined ? name.tool : `${name.server} ${name.tool}`];
  const subtitle = `${rowSubtitle(row.name, row.args, row)}${rowSubtitleTail(row)}`;
  if (subtitle !== "") {
    parts.push(subtitle);
  }
  parts.push(STATUS_WORD[row.status]);
  if (row.diff !== undefined) {
    parts.push(`${row.diff.added} added, ${row.diff.removed} removed`);
  } else if (row.durationMs !== undefined) {
    parts.push(spokenDuration(row.durationMs));
  }
  if (thought) {
    parts.push("thought first");
  }
  return parts.join(", ");
}

/**
 * The open-step set with `key` toggled: a sorted array, never mutated (the
 * TUI's `toggleExpanded` shape, `packages/tui/src/tool-expand.ts`). It lives in
 * the SCREEN, so a virtualised cell that unmounts does not lose it.
 */
export function toggleOpen(ids: readonly string[], key: string): readonly string[] {
  return ids.includes(key)
    ? ids.filter((i) => i !== key)
    : [...ids, key].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function isOpen(ids: readonly string[], key: string): boolean {
  return ids.includes(key);
}

// ── What one node is told to draw (S2: `ui/StepNode.tsx` only maps these) ──

/** The node on the thread: a green/red dot, a spinner, a hollow ring. */
export type StepDot = "ok" | "error" | "running" | "queued";

const DOT: Readonly<Record<ToolTone, StepDot>> = {
  ok: "ok",
  error: "error",
  running: "running",
  pending: "queued",
};

export interface StepRowView {
  readonly name: ToolNameParts;
  /**
   * One line of secondary text after the name, dim (docs/feat/job-rows-s3.md
   * D11): a job row's INTENT (`Wait a bit`) where the name is the job's label.
   * `""` = none. Presentation only: the node truncates it.
   */
  readonly note: string;
  /** The one mono line after the name. */
  readonly subtitle: string;
  /**
   * Beside the subtitle and never cut: the lines a ranged read served
   * (docs/feat/tui-read-range.md). Absent: nothing to say.
   */
  readonly subtitleTail?: string;
  /**
   * A described `shell` call's `$ <first command line>`, drawn as a second
   * line UNDER the name (docs/feat/shell-intent-line.md §6); null: none (no
   * sentence, or the beta hides it).
   */
  readonly subline: string | null;
  /** The name shimmers (`ThinkingWord`): a described `shell` call while it runs. */
  readonly shimmer: boolean;
  readonly dot: StepDot;
  /**
   * `toolMeta`'s right-hand text: `+n −m`, `denied` or the duration — and NEVER
   * an outcome glyph (owner 22/11, decision 1). A described shell call's failure
   * is told in TEXT at the end of the `$` line (`exitSuffix`); any other failed
   * step, which has no `$` line to write it on, appends « · failed» to its
   * duration (browser-ask-switch D5).
   */
  readonly trailing: string;
  readonly trailingRed: boolean;
  /**
   * The failure, written at the END of the `$ command` line: `exit 125` (owner
   * 22/11, decision 2 — the owner is colour-blind, so a red title is not enough).
   * `null`: nothing to write there — the trailing keeps today's red instead.
   */
  readonly exitSuffix: string | null;
  /** A running step with a known start and no trailing yet: the node ticks its own clock. */
  readonly live: boolean;
  /**
   * The body, in order: the command, the result. NEVER the reasoning folded
   * into the step (owner 21/11, docs/fix/mobile-running-row.md). A described
   * `shell` step whose `$` line is drawn leaves the command OUT (owner 22/11,
   * decision 5): it is already on that line, once.
   */
  readonly command: readonly string[];
  /**
   * The result, one line per row, at the text column (no `⎿`, no indent —
   * decision 5). The TAIL of a long log: `hidden` EARLIER lines wait for "show
   * all". Drawn neutral (the failure is `exitSuffix`). Null: no result.
   */
  readonly output: {
    readonly text: string;
    readonly hidden: number;
  } | null;
  /**
   * A FILE tool's coloured content (docs/feat/mobile-file-view.md part 1), or
   * undefined for every other tool. When present it IS the body: `command` and
   * `output` are empty (the step line and this header already said the path and
   * the counts), and `ui/FileBody.tsx` draws it.
   */
  readonly file?: FileBodyView;
  /** False when the body would be empty (no command, result, diff or reply). */
  readonly tappable: boolean;
  readonly a11yLabel: string;
}

/**
 * A tool row as its step node draws it; `full` = every output line (the screen's
 * show-all set). `thought` (the reasoning folded into it) only sets the default of
 * `thoughtFirst` — VoiceOver's "thought first" — and is never drawn in the body.
 */
export function stepRowView(
  row: ToolRow,
  thought: string | null,
  full: boolean,
  thoughtFirst: boolean = thought !== null,
  compact = false,
  /**
   * The call an ask is pending for (docs/feat/mobile-tool-group-live.md D5): a
   * steady ring and «waiting for you», with no clock and no blink.
   */
  waiting = false,
): StepRowView {
  // A job's call draws from its projected view FIRST (docs/feat/job-rows-s3.md
  // D11): a folded read or a named launch has no tool-shaped body at all, and a
  // control row only re-words its subtitle.
  if (row.job?.kind === "read") {
    return readJobStepView(row, row.job, full);
  }
  if (row.job?.kind === "launch") {
    return launchJobStepView(row, row.job);
  }
  if (row.job?.kind === "agent_launch") {
    return agentLaunchStepView(row, row.job);
  }
  const meta = toolMeta(row);
  const dot = DOT[meta.tone];
  // A `shell` call the model described: the sentence is the name, the command
  // a `$` line under it, the failure WRITTEN at that line's end. No sentence
  // ⇒ `null` ⇒ the view below, unchanged.
  const shell =
    row.name === "shell" ? shellRowParts(row.args, row.status, compact || waiting) : null;
  const sublineShown = shell?.commandRow === true;
  // The exit code lives on the `$` line (decision 2): only when that line is
  // drawn, and only when the result states a code (never invented).
  const exitSuffix = sublineShown ? shellExitSuffix(row) : null;
  // The command appears ONCE (decision 5): the body drops it exactly when the
  // step's own line already shows that same text — the `$` sub-line of a
  // described shell call, or a plain row whose subtitle IS its one command. A
  // multi-line command (only its first line fits the line) is never dropped: the
  // body is then the only place it reads in full.
  const command = bodyCommand(row.name, row.args);
  const subtitle = shell === null ? rowSubtitle(row.name, row.args, row) : "";
  const tail = rowSubtitleTail(row);
  const lineShows = shell !== null && sublineShown ? firstLine(shell.command) : subtitle;
  const oneLine = command.length === 1 ? command[0] : null;
  const bodyCommandLines = oneLine !== null && oneLine === lineShows ? [] : command;
  // Decision 5 applies to an ok step too, and to the beta's compact path: a
  // described shell call's body never opens with `exit=N`. A failure's code is
  // on the `$` line (always drawn for an error or a denial), and a success's
  // `exit=0` is no information — even when the line itself is hidden.
  const cut = outputView(shell === null ? (row.output ?? "") : withoutExitLine(row.output), {
    full,
    error: row.status === "error",
  });
  const output =
    cut.lines.length === 0
      ? null
      : {
          text: cut.lines.join("\n"),
          hidden: cut.hidden,
        };
  // A file tool's content REPLACES the plain body (docs/feat/mobile-file-view.md):
  // the tool's own result line (`edited … with 2 edits (+78 -30)`, the raw
  // `[path lines 1-12 of 521]` header) is never drawn, and neither is the
  // command line — the step's own line already names the path.
  const file = fileBodyView(row, full) ?? undefined;
  // A failure with nowhere else to say it (browser-ask-switch D5): no `$` line,
  // so the trailing keeps its red duration and adds the word. A denial is
  // already the word «denied»; a live step never says it.
  const failedWords =
    !waiting && exitSuffix === null && row.status === "error"
      ? meta.trailing === ""
        ? "failed"
        : `${meta.trailing} · failed`
      : null;
  const base: StepRowView = {
    name: shell === null ? toolName(row.name, row.label) : { tool: shell.sentence },
    note: "",
    subtitle,
    ...(tail === "" ? {} : { subtitleTail: tail }),
    subline: sublineShown ? `$ ${firstLine(shell.command)}` : null,
    shimmer: !waiting && shell !== null && dot === "running",
    dot: waiting ? "queued" : dot,
    trailing: waiting ? "waiting for you" : (failedWords ?? meta.trailing),
    trailingRed:
      !waiting && exitSuffix === null && (row.status === "error" || row.status === "denied"),
    exitSuffix,
    live: !waiting && dot === "running" && row.at !== undefined && meta.trailing === "",
    ...(file === undefined ? {} : { file }),
    command: file === undefined ? bodyCommandLines : [],
    output: file === undefined ? output : null,
    tappable:
      file !== undefined ||
      bodyCommandLines.length > 0 ||
      output !== null ||
      row.diff !== undefined ||
      row.denialReply !== undefined,
    a11yLabel: `${
      shell === null
        ? stepA11yLabel(row, thoughtFirst)
        : shellA11yLabel(row, shell.sentence, thoughtFirst)
    }${waiting ? ", waiting for you" : ""}`,
  };
  // A control row (`agent_control` on a job, D10): today's shape, its subtitle
  // the projection's own words, and no command body.
  if (row.job?.kind !== "control") {
    return base;
  }
  return {
    ...base,
    subtitle: row.job.subtitle,
    note: "",
    command: [],
    tappable: base.output !== null,
  };
}

/** A command's first line, `…` when it has more. */
function firstLine(command: string): string {
  const lines = command.split(/\r?\n/);
  return `${lines[0] ?? ""}${lines.length > 1 ? "…" : ""}`;
}

/**
 * A job's READ, folded with its neighbours (docs/feat/job-rows-s3.md D11): the
 * verb (`Read output`), then the job's label in the `server · ` slot, its intent
 * as the dim note, and `×N · <state>` trailing — never a duration (a read is not
 * a unit of work, and the group's state already says what happened), never a
 * command, and `live: false` (the picture is a GROUP, not a running call).
 *
 * The body is every folded read's output, in order, one blank line between them
 * — the same `outputView` cut as any step's result.
 */
function readJobStepView(
  row: ToolRow,
  view: Extract<JobRowView, { kind: "read" }>,
  full: boolean,
): StepRowView {
  const count = view.count > 1 ? `×${view.count}` : "";
  const trailing = [count, view.state].filter((part) => part !== "").join(" · ");
  const cut = outputView(
    view.bodies
      .map((body) => body.text)
      .filter((text) => text !== "")
      .join("\n\n"),
    { full, error: false },
  );
  const output = cut.lines.length === 0 ? null : { text: cut.lines.join("\n"), hidden: cut.hidden };
  return {
    name: view.label === "" ? { tool: view.verb } : { server: view.verb, tool: view.label },
    note: view.note,
    subtitle: "",
    subline: null,
    shimmer: false,
    dot: DOT[toolMeta(row).tone],
    trailing,
    trailingRed: false,
    exitSuffix: null,
    live: false,
    command: [],
    output,
    tappable: output !== null,
    a11yLabel: [
      view.verb,
      view.label,
      view.note,
      view.count === 1 ? "read once" : `read ${view.count} times`,
      view.state,
    ]
      .filter((part) => part !== "")
      .join(", "),
  };
}

/**
 * A background job's LAUNCH (docs/feat/job-rows-s3.md D10/D11): the job's NAME
 * is the step's name, the intent its dim note, and the command its `$` line. The
 * tool's own result is never drawn — it is instructions to the model, and it
 * names the `bg-N` id the person never reads.
 */
function launchJobStepView(
  row: ToolRow,
  view: Extract<JobRowView, { kind: "launch" }>,
): StepRowView {
  const meta = toolMeta(row);
  const shell = row.name === "shell" ? shellRowParts(row.args, row.status, false) : null;
  const sublineShown = shell?.commandRow === true;
  const lines = bodyCommand(row.name, row.args);
  // The `$` line already shows the command's first line (decision 5): a
  // one-line command is not drawn twice, a longer one keeps its body.
  const shown = shell !== null && sublineShown ? firstLine(shell.command) : "";
  const command = lines.length === 1 && lines[0] === shown ? [] : lines;
  return {
    name: { tool: view.label },
    note: view.note,
    subtitle: "",
    subline: sublineShown ? `$ ${firstLine(shell.command)}` : null,
    shimmer: false,
    dot: DOT[meta.tone],
    trailing: meta.trailing,
    trailingRed: false,
    exitSuffix: null,
    live: false,
    command,
    output: null,
    tappable: command.length > 0,
    a11yLabel: [view.label, view.note, ...(command.length === 0 ? [] : ["command"])]
      .filter((part) => part !== "")
      .join(", "),
  };
}

/**
 * A background AGENT's launch (docs/fix/tui-bg-agent-row-id.md): `Agent ·
 * <label>` and the task as its note. No body: the result names `sa-N`.
 */
function agentLaunchStepView(
  row: ToolRow,
  view: Extract<JobRowView, { kind: "agent_launch" }>,
): StepRowView {
  const meta = toolMeta(row);
  return {
    name: { server: "Agent", tool: view.label },
    note: view.note,
    subtitle: "",
    subline: null,
    shimmer: false,
    dot: DOT[meta.tone],
    trailing: meta.trailing,
    trailingRed: false,
    exitSuffix: null,
    live: false,
    command: [],
    output: null,
    tappable: false,
    a11yLabel: ["Agent", view.label, view.note].filter((part) => part !== "").join(", "),
  };
}

/**
 * A failed `shell` row's `exit N`, read from its own result (the spill head
 * first), or `null` when the result states no code — never invented, and never
 * for a denial or a tool error that carries none.
 */
function shellExitSuffix(row: ToolRow): string | null {
  if (row.status !== "error") {
    return null;
  }
  const code = shellExitCode(row.spill?.head ?? row.output);
  return code === null ? null : `exit ${code}`;
}

/**
 * A described shell call's result without its leading `exit=N` line: that code
 * is on the `$` line now (drawn for a success too — decision 5 has no ok
 * exception, and it does not depend on that line being drawn: with the beta's
 * compactShell the line is hidden and `exit=0` still says nothing).
 */
function withoutExitLine(output: string | undefined): string {
  return (output ?? "").replace(/^exit=-?\d+(?:\r?\n|$)/, "");
}

/** VoiceOver for a described shell row: the sentence, then the outcome in words. */
function shellA11yLabel(row: ToolRow, sentence: string, thought: boolean): string {
  const parts = [sentence, STATUS_WORD[row.status]];
  if (row.status === "error") {
    const code = shellExitCode(row.spill?.head ?? row.output);
    if (code !== null) {
      parts.push(`exit code ${code}`);
    }
  }
  if (row.durationMs !== undefined) {
    parts.push(spokenDuration(row.durationMs));
  }
  if (thought) {
    parts.push("thought first");
  }
  return parts.join(", ");
}

/**
 * An orphan thought's line (docs/fix/thought-placeholder.md, owner decision 2):
 * `Thought · 12 s`, collapsed and NOT expandable, live and after a reload alike
 * — only the duration is ever stored, so live shows no more than a reload can.
 */
export function thoughtRowView(cell: { readonly ms: number | undefined }): {
  readonly subtitle: string;
  readonly expandable: false;
  readonly a11yLabel: string;
} {
  const ms = cell.ms;
  if (ms === undefined) {
    return { subtitle: "", expandable: false, a11yLabel: `Thought. ${NOT_KEPT}` };
  }
  const seconds = Math.floor(ms / 1000);
  return {
    subtitle: `· ${seconds < 1 ? "<1 s" : liveElapsed(ms)}`,
    expandable: false,
    a11yLabel: `Thought for ${
      seconds < 1
        ? "under a second"
        : seconds < 60
          ? `${seconds} ${seconds === 1 ? "second" : "seconds"}`
          : spokenDuration(seconds * 1000)
    }. ${NOT_KEPT}`,
  };
}

const NOT_KEPT = "The thinking itself is not kept.";

// ── A context reset / compaction step (docs/feat/mobile-reset-in-timeline.md) ──

/**
 * How many SOURCE lines of a reset prompt / compaction summary an open step
 * shows before "show all" (owner Q2-A): the tool output's own rule, in lines of
 * markdown rather than of a log, so the cut's fence rule below can hold.
 */
export const CONTEXT_BODY_LINES = 12;

export interface ContextRowView {
  /** The glyph's node: `↺` for a reset, `⤡` for a compaction. */
  readonly node: "reset" | "compact";
  readonly name: string;
  /** The reset prompt's first line (marks stripped) or the compaction's figures. */
  readonly subtitle: string;
  /** The subtitle is the prompt's own prose: drawn italic, like a thought's line. */
  readonly italic: boolean;
  /**
   * The open body: markdown source, its first `CONTEXT_BODY_LINES` lines unless
   * `full`; `hidden` = the source lines held back (0 when all are shown). Null
   * when the body says nothing: never an empty expansion
   * (`ui-empty-action-standard`).
   */
  readonly body: { readonly text: string; readonly hidden: number } | null;
  /** False when there is no body to open. */
  readonly tappable: boolean;
  readonly a11yLabel: string;
}

/**
 * A context reset or a compaction as its rail step (owner 1A/2A): ONE line —
 * the name, then the prompt's first line in italic or the figures in mono — and,
 * when opened, the body as markdown in secondary grey, capped at
 * `CONTEXT_BODY_LINES` source lines with "show all" (`full`) for the rest.
 *
 * Always ONE element, never cut inside a ``` fence: a cut that would fall in the
 * middle of a code block moves back to the fence's opening line, so an open step
 * never draws a code block with no close (or — if the fence opens on line 1 — it
 * runs on past its close instead, since there is no room to move back to).
 */
export function contextRowView(row: ContextRow, full: boolean): ContextRowView {
  const reset = row.event === "reset";
  const subtitle = reset ? firstSourceLine(row.body) : (row.figures ?? "");
  const cut = contextBody(row.body, full);
  return {
    node: reset ? "reset" : "compact",
    name: reset ? "Context reset" : "Compacted",
    subtitle,
    italic: reset && subtitle !== "",
    body: cut,
    tappable: cut !== null,
    a11yLabel: contextA11yLabel(reset, row, subtitle),
  };
}

/** The prompt's first line with its markdown marks stripped, or `""`. */
function firstSourceLine(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const text = stripMarks(line);
    if (text !== "") {
      return text;
    }
  }
  return "";
}

/**
 * The marks a prompt's opening line may carry, dropped so the step reads as
 * prose: an ATX heading's `#`s, a list's bullet, bold/italic/strike marks and
 * inline-code backticks. Only the LINE, never the body: the body is markdown and
 * is rendered as such.
 */
function stripMarks(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The body a step opens: its first `CONTEXT_BODY_LINES` source lines (never a
 * cut inside a fence), or all of it when `full`. Null for a blank body.
 */
function contextBody(
  body: string,
  full: boolean,
): { readonly text: string; readonly hidden: number } | null {
  const lines = body.replace(/\s+$/, "").split(/\r?\n/);
  if (lines.every((line) => line.trim() === "")) {
    return null;
  }
  if (full || lines.length <= CONTEXT_BODY_LINES) {
    return { text: lines.join("\n"), hidden: 0 };
  }
  const cut = safeCut(lines);
  return { text: lines.slice(0, cut).join("\n"), hidden: lines.length - cut };
}

/**
 * Where an open step's body may be cut so that no ``` fence is left open: the
 * cap (`CONTEXT_BODY_LINES`), unless that lands inside a fence — then the fence's
 * opening line; and if that opening is line 1, the fence's own close instead
 * (moving back is impossible, so it runs on rather than break the block).
 */
function safeCut(lines: readonly string[]): number {
  const open = [...lines.slice(0, CONTEXT_BODY_LINES)].map(isFence);
  const fencesBefore = open.filter(Boolean).length;
  if (fencesBefore % 2 === 0) {
    return CONTEXT_BODY_LINES;
  }
  const opening = open.lastIndexOf(true);
  if (opening > 0) {
    return opening;
  }
  for (let i = CONTEXT_BODY_LINES; i < lines.length; i++) {
    if (isFence(lines[i] ?? "")) {
      return i + 1;
    }
  }
  return lines.length;
}

/** A ``` fence line (its info string may follow on the opening one). */
function isFence(line: string): boolean {
  return line.trim().startsWith("```");
}

/**
 * VoiceOver for a context step: the name, then what it holds — the prompt's
 * first line, or the figures spoken in words (the `→` arrow is not read
 * reliably, and an estimated figure says so).
 */
function contextA11yLabel(reset: boolean, row: ContextRow, subtitle: string): string {
  if (reset) {
    return subtitle === "" ? "Context reset" : `Context reset. Restart prompt: ${subtitle}`;
  }
  const figures = row.figures;
  if (figures === undefined || figures === "") {
    return "Compacted";
  }
  return `Compacted, ${spokenFigures(figures)}`;
}

/** `ctx 182k → ~9k` as VoiceOver reads it: `context 182k to about 9k`. */
function spokenFigures(figures: string): string {
  const match = /^ctx (\d+(?:\.\d+)?k) → (~?)(\d+(?:\.\d+)?k)$/.exec(figures);
  if (match === null) {
    return figures;
  }
  const [, from, approximate, to] = match;
  return `context ${from} to ${approximate === "~" ? "about " : ""}${to}`;
}

/** The footer's VoiceOver label: `Thinking`, then `Thinking, 12 seconds`. */
export function thinkingA11yLabel(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 1) {
    return "Thinking";
  }
  return `Thinking, ${
    seconds < 60
      ? `${seconds} ${seconds === 1 ? "second" : "seconds"}`
      : spokenDuration(seconds * 1000)
  }`;
}

/**
 * The screen's `isBlock` for `stepLayout`: a tool row that `TranscriptRow` draws
 * as a block, not a step — a presented artifact (its card) or a chart call whose
 * spec re-validates (the chart takes the row's place, `chart-row.ts`). A forged
 * spec or a failed chart call keeps the generic row, so it stays a step.
 */
export function isBlockRow(row: ToolRow): boolean {
  return row.artifact !== undefined || chartRowSpec(row) !== null;
}
