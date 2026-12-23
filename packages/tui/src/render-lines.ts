/**
 * Render the transcript into ANSI text lines for the virtualized scroll buffer.
 *
 * The TUI owns layout line-by-line (rather than delegating to Ink's flexbox) so
 * it can window, scroll, and collapse at the granularity of individual rows.
 * Each display item becomes an array of "logical" lines (pre-wrap); `wrapLines`
 * then folds them to the terminal width so row math stays exact.
 *
 * Pure and framework-free: no React, no Ink — just strings in, strings out.
 */
import {
  NOTICE_CONNECTOR,
  NOTICE_GLYPH,
  type NoticeLevel,
  type ShellRowParts,
  type ToolResultDetail,
  type ToolResultSpill,
  argsLine,
  artifactCard,
  noticeHeadline,
  readTarget,
  scheduleSubtitle,
  servedReadRange,
  shellExitCode,
  shellRowParts,
  stripReadHead,
  toolLabel,
} from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import chalk from "chalk";
import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";
import { BULLET, blinkOn, hiddenBullet } from "./blink.ts";
import { truncateCells } from "./cells.ts";
import { type ChartGlyphs, chartToolBody } from "./chart-lines.ts";
import { diagramToolBody } from "./diagram-lines.ts";
import { formatDurationMs } from "./format.ts";
import { glyphs as hostGlyphs } from "./glyphs.ts";
import { joinsPrevious } from "./harness-group.ts";
import { expandTabs } from "./input-view.ts";
import { type LinkSpan, carriesCodes, linkRows, linkableUrls, underlineRow } from "./links.ts";
import { renderMarkdown } from "./markdown.ts";
import { GUTTER, type MascotCell, headerView } from "./mascot.ts";
import { messageRows } from "./message-row.ts";
import { DENIED_LABEL, denialReplyLines } from "./permission-reply.ts";
import { highlightRead, pathOfArgs, readBodyText } from "./read-highlight.ts";
import { sceneRowLine, sceneRowView } from "./scene3d-row.ts";
import { firedRowLines, isFiredWake } from "./schedule-view.ts";
import {
  DOLLAR_HANG,
  DOLLAR_WIDTH,
  type ShellRow,
  cutCommand,
  dollarRoom,
  exitSuffix,
  exitTailWidth,
  shellRow,
  titleRoom,
} from "./shell-row.ts";
import { type SpillView, spillView } from "./spill-view.ts";
import type { NoticeItem } from "./state.ts";
import type { DisplayItem, HeaderItem, ToolItem } from "./state.ts";
import {
  subAgentEarlierRow,
  subAgentHeadRow,
  subAgentOutcomeNote,
  subAgentReport,
  subAgentRow,
  subAgentView,
} from "./subagent-view.ts";
import { dashedRule, theme, themeMode } from "./theme.ts";
import { EXPAND_HINT, fitSubtitle, isExpanded } from "./tool-expand.ts";
import type { ShownItem, ToolGroupItem } from "./tool-group-items.ts";
import { queuedRow } from "./tool-phase-view.ts";
import { type TuiInlineVisual, tuiInlineVisualOf } from "./visual-registry.ts";
import { type WordOp, changeRatio, diffWords } from "./word-diff.ts";

export interface RenderOptions {
  /** When true, tool bodies are shown in full (Ctrl+O). */
  readonly expandAll: boolean;
  /** Display width in columns, used to size full-width diff bars. */
  readonly width?: number;
  /**
   * The clock a fired wake's time is read against (`15:54` today vs
   * `17 Nov 15:54`, docs/feat/scheduled-fire-row.md). Default `Date.now()`;
   * tests pin it. Not part of the row-cache key: it only moves a date prefix
   * across midnight.
   */
  readonly now?: number;
  /** Collapse a tool body longer than this many lines (default 8). */
  readonly collapseThreshold?: number;
  /** Lines shown in a collapsed preview (default 6). */
  readonly previewLines?: number;
  /**
   * The shared blink phase (ms) of running tool calls: `blink.ts` decides the
   * glyph from it. One value for the whole transcript, so every running call
   * blinks in sync (docs/feat/tui-tool-blink.md). 0 renders the ON phase.
   */
  readonly blinkPhase?: number;
  /**
   * Draw the header's mascot sprite. Default `MASCOT_ENABLED` — OFF in the
   * shipped build (`fix/tui-mascot-hidden`); test-only, so the sprite's
   * projection and layout keep being tested while it is hidden.
   */
  readonly mascot?: boolean;
  /**
   * The daemon runs in a pod (`run`/`attach`): a spilled result's file is
   * "saved in the pod to" its path. Constant for an App's lifetime (the
   * runtime the laptop started), so it is not part of the row-cache key.
   */
  readonly spillInPod?: boolean;
  /**
   * The tool calls whose full command is shown wrapped under the header (a
   * left click on one call; docs/feat/tui-tool-expand.md). Keyed by the call's
   * stable id, sorted, so per-item cache keys stay cheap. Ctrl+O (`expandAll`)
   * shows every call's command, which subsumes this set.
   */
  readonly expandedIds?: readonly string[];
  /**
   * A chart's plot glyphs (`tui.chartGlyphs`, docs/feat/model-charts.md D5):
   * `braille` (default) or `blocks` for a font without braille. Constant for an
   * App's lifetime (a display setting, decided at launch), so it is not part of
   * the row-cache key.
   */
  readonly chartGlyphs?: ChartGlyphs;
  /**
   * The scenes this App wrote (callId → cache path; docs/feat/scene3d-tui-browser.md):
   * the row says `saved <path>` instead of the chord hint. In memory only, so a
   * resume starts idle again (the file may still exist; `^X^O` rewrites it).
   * The path IS part of the per-item cache key: the layout runs every frame.
   */
  readonly sceneSaved?: ReadonlyMap<string, string>;
}

const DEFAULT_THRESHOLD = 8;
const DEFAULT_PREVIEW = 6;
const DEFAULT_WIDTH = 80;
// Two-column prefixes under an item: a plain indent, or the corner connector
// that marks a tool's output block (Claude-Code style). Both are 2 columns so
// bodies stay aligned whichever is used.
const INDENT = "  ";
/**
 * Between a job row's label and its dim intent (docs/feat/job-rows-s3.md D10):
 * two spaces, the mockup's visual gap — the label is the name a person says, the
 * note explains it.
 */
const NOTE_SEP = "  ";
const NOTE_SEP_WIDTH = stringWidth(NOTE_SEP);
/** The `present` tool's wire name (`@tentacle/tools`' `present.ts`). */
const PRESENT_TOOL = "present";
/** Read at CALL time: a module-load capture would freeze the palette (and the mode). */
const connector = (): string => `${theme.subtle("⎿")} `;
/**
 * The `chart` tool's name (`@tentacle/tools`' `CHART_TOOL_NAME`). A literal, not
 * an import: the TUI never depends on the tools package (the same reason the
 * `toolSubtitle` case spells it out), and the name is data on the wire anyway.
 */
const CHART_TOOL = "chart";
/** The `diagram` tool's name, for the same reason (docs/feat/model-diagrams.md D4). */
const DIAGRAM_TOOL = "diagram";
// An expanded call's command, on the rows under its header (owner mockup):
// 4 display columns, so the command never wraps under the bullet.
const COMMAND_PREFIX = "  │ ";
// Below this fraction of changed characters, a removed/added line pair is shown
// with word-level highlighting; above it, the whole line is tinted instead.
const WORD_DIFF_MAX_RATIO = 0.4;

// biome-ignore lint/suspicious/noControlCharactersInRegex: matches ANSI SGR codes
const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** Strip ANSI SGR colour codes, leaving the plain display text. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

// Already wrapped to the width and padded, so `wrapLines` leaves the rows alone.
function userLines(text: string, width: number): string[] {
  return messageRows(expandTabs(text), width);
}

function assistantLines(text: string): string[] {
  if (text.trim() === "") {
    return [];
  }
  const rendered = renderMarkdown(text).replace(/\n+$/, "");
  const [first = "", ...rest] = rendered.split("\n");
  // The reply's bullet has the reply text's colour (owner 2026-11-23); continuation lines hang under it.
  return [`${BULLET} ${first}`, ...rest.map((l) => `${INDENT}${l}`)];
}

/**
 * The startup header's rows (docs/feat/tui-mascot.md D4): the mascot's cells,
 * then the three text lines beside it — or the text lines alone when the sprite
 * yields. Everything the decision needs is decided in `mascot.ts`; this is only
 * the mapping to strings.
 *
 * The mascot is shown only when the row fits by construction, so `wrapLines`
 * takes its `fitsUnchanged` path and never splits a sprite row (the scroll
 * buffer carries only `38;2` across a wrap). Each cell is closed by chalk, so no
 * SGR leaks into the text or the next row.
 */
function headerLines(item: HeaderItem, opts: RenderOptions): string[] {
  const width = Math.floor(opts.width ?? DEFAULT_WIDTH);
  const view = headerView({
    ...(item.version !== undefined ? { version: item.version } : {}),
    model: item.model,
    cwd: item.cwd,
    ...(item.home !== undefined ? { home: item.home } : {}),
    width,
    // Read at CALL time, never at import (`blink.ts`'s trap).
    colorLevel: chalk.level,
    palette: item.palette,
    ...(opts.mascot !== undefined ? { mascot: opts.mascot } : {}),
  });
  const text = view.lines.map((line) =>
    line.strong === undefined
      ? theme.subtle(line.text)
      : `${chalk.bold(line.strong)}${theme.subtle(line.text)}`,
  );
  if (view.mascot === null) {
    return text;
  }
  // Vertically centred: sprite rows 0–4, text on rows 1–3, rows 0 and 4 alone.
  const PAD_TOP = 1;
  const rows: string[] = [];
  for (let i = 0; i < view.mascot.length; i += 1) {
    const sprite = view.mascot[i] ?? [];
    const cells = sprite.map(paintCell).join("");
    const line = text[i - PAD_TOP];
    rows.push(line === undefined ? cells : `${cells}${" ".repeat(GUTTER - sprite.length)}${line}`);
  }
  return rows;
}

/** One sprite cell as chalk text: a bare space when empty (the terminal's own background). */
function paintCell(cell: MascotCell): string {
  if (cell.fg === undefined) {
    return cell.glyph;
  }
  const fg = chalk.hex(cell.fg);
  return cell.bg === undefined ? fg(cell.glyph) : fg.bgHex(cell.bg)(cell.glyph);
}

const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function isDiffMeta(line: string): boolean {
  return (
    line.startsWith("+++") ||
    line.startsWith("---") ||
    line.startsWith("Index:") ||
    line.startsWith("===")
  );
}

interface DiffRow {
  kind: "add" | "del" | "context";
  /** Line text, without the leading +/-/space marker. */
  text: string;
  /** New-file line number (null for a removed line). */
  no: number | null;
  /** When set, the paired word-level diff for this add/del line. */
  words?: readonly WordOp[];
}

/** Split a unified-diff patch into hunks of typed rows with new-line numbers. */
function parseHunks(patch: string): DiffRow[][] {
  const hunks: DiffRow[][] = [];
  let cur: DiffRow[] | null = null;
  let n = 0;
  for (const raw of patch.split("\n")) {
    const h = HUNK_RE.exec(raw);
    if (h) {
      cur = [];
      hunks.push(cur);
      n = Number(h[1]);
      continue;
    }
    if (isDiffMeta(raw) || raw.startsWith("\\") || raw === "") {
      continue;
    }
    if (cur === null) {
      cur = [];
      hunks.push(cur);
    }
    // Tabs are expanded here, once, so the word diff and the bar padding both
    // see the text exactly as it is shown.
    if (raw.startsWith("+")) {
      cur.push({ kind: "add", text: expandTabs(raw.slice(1)), no: n });
      n += 1;
    } else if (raw.startsWith("-")) {
      cur.push({ kind: "del", text: expandTabs(raw.slice(1)), no: null });
    } else {
      cur.push({
        kind: "context",
        text: expandTabs(raw.startsWith(" ") ? raw.slice(1) : raw),
        no: n,
      });
      n += 1;
    }
  }
  return hunks;
}

/** Pair adjacent del→add runs and attach a word diff when the change is small. */
function pairWordDiffs(hunk: DiffRow[]): void {
  let i = 0;
  while (i < hunk.length) {
    if (hunk[i]?.kind !== "del") {
      i += 1;
      continue;
    }
    let j = i;
    const dels: DiffRow[] = [];
    while (j < hunk.length && hunk[j]?.kind === "del") {
      dels.push(hunk[j] as DiffRow);
      j += 1;
    }
    const adds: DiffRow[] = [];
    while (j < hunk.length && hunk[j]?.kind === "add") {
      adds.push(hunk[j] as DiffRow);
      j += 1;
    }
    if (dels.length > 0 && adds.length > 0) {
      const pairs = Math.min(dels.length, adds.length);
      for (let k = 0; k < pairs; k++) {
        const del = dels[k];
        const add = adds[k];
        if (!del || !add) {
          continue;
        }
        const ops = diffWords(del.text, add.text);
        if (changeRatio(ops) <= WORD_DIFF_MAX_RATIO) {
          del.words = ops;
          add.words = ops;
        }
      }
      i = j;
      continue;
    }
    i += 1;
  }
}

/** Render one add/del row as a full-width background bar with a line gutter. */
function renderBar(row: DiffRow, gutterW: number, width: number): string {
  const isAdd = row.kind === "add";
  const bg = isAdd ? theme.diff.addBg : theme.diff.delBg;
  const fg = isAdd ? theme.diff.addFg : theme.diff.delFg;
  const gutterFg = isAdd ? theme.diff.addGutter : theme.diff.delGutter;
  const word = isAdd ? theme.diff.addWord : theme.diff.delWord;

  const numStr = (row.no !== null ? String(row.no) : "").padStart(gutterW);
  const marker = isAdd ? "+" : "-";
  const gutter = `${numStr} ${marker} `; // gutterW + space + marker + space

  let content: string;
  let plainLen: number;
  if (row.words) {
    const side: WordOp["kind"] = isAdd ? "add" : "remove";
    const shown = row.words.filter((op) => op.kind === "same" || op.kind === side);
    content = shown.map((op) => (op.kind === "same" ? fg(op.value) : word(op.value))).join("");
    plainLen = shown.reduce((sum, op) => sum + stringWidth(op.value), 0);
  } else {
    content = fg(row.text);
    plainLen = stringWidth(row.text);
  }
  const used = gutterW + 3 + plainLen;
  const pad = Math.max(0, width - used);
  return bg(gutterFg(gutter) + content + " ".repeat(pad));
}

function renderContext(row: DiffRow, gutterW: number): string {
  const numStr = (row.no !== null ? String(row.no) : "").padStart(gutterW);
  return theme.subtle(`${numStr}   ${row.text}`);
}

/**
 * `present`'s result row (docs/feat/tui-present-row.md, superseding
 * docs/feat/model-artifacts.md D8's `▣ <title> … ^X^O open` card): the header
 * already names the artifact (`● Present <title>`, `toolSubtitle`), so the ONE
 * row under it is the short fact in grey —
 * `<id> · <type> · <size>[ · vN][ · from the pod][ · no longer available]`.
 * Everything after the id is `@tentacle/core`'s `artifactCard().line2`, so the
 * phone's band row and this row can never disagree about what an artifact IS.
 * A click on the header opens it (`mouse-stream.ts` + `artifactOfCall`).
 *
 * The `pod` origin comes from the RUNTIME (`RenderOptions.spillInPod`: a
 * `run`/`attach` daemon's bytes are pod-supplied), never from the meta.
 */
export function presentResultLine(meta: ArtifactMeta, inPod: boolean): string {
  return `${meta.artifactId} · ${artifactCard(meta, inPod ? { origin: "pod" } : {}).line2}`;
}

function artifactBody(tool: ToolItem, width: number, inPod: boolean): string[] {
  const detail = tool.detail;
  if (detail?.kind !== "artifact") {
    return [];
  }
  // Cut by CELLS, so the row cannot wrap into a second one.
  return [theme.subtle(truncateCells(presentResultLine(detail.artifact, inPod), width))];
}

/**
 * Render a unified-diff patch Claude-Code style: a dashed frame, full-width
 * green/red background bars with a line-number gutter, word-level highlighting
 * of small changes, dim context, and a `⋯` between hunks. The noisy unified
 * headers (`Index:`, `---`, `+++`, `@@`) are dropped.
 */
function diffBody(detail: Extract<ToolResultDetail, { kind: "diff" }>, width: number): string[] {
  const summary = `${theme.success(`+${detail.added}`)} ${theme.error(`-${detail.removed}`)}`;
  const hunks = parseHunks(detail.patch);

  let maxNo = 0;
  for (const hunk of hunks) {
    pairWordDiffs(hunk);
    for (const row of hunk) {
      if (row.no !== null) {
        maxNo = Math.max(maxNo, row.no);
      }
    }
  }
  const gutterW = Math.max(2, String(maxNo).length);

  const out: string[] = [summary, dashedRule(width)];
  hunks.forEach((hunk, hi) => {
    if (hi > 0) {
      out.push(theme.subtle(`${"⋯".padStart(gutterW)}`));
    }
    for (const row of hunk) {
      out.push(
        row.kind === "context" ? renderContext(row, gutterW) : renderBar(row, gutterW, width),
      );
    }
  });
  out.push(dashedRule(width));
  return out;
}

/**
 * The nested progress block for a sub-agent (`agent_task`) call: the head, how
 * many earlier steps are not shown, then a ROLLING TAIL of its latest steps
 * (docs/feat/subagent-tail-view.md — eval A5, the owner's 2026-11-07 decision,
 * Opus mockup 1). `width` is the body's, so a long label is cut by CELLS here
 * rather than wrapped into an extra row. Ctrl+O (`expanded`) keeps the whole
 * kept trail.
 */
function subAgentLines(tool: ToolItem, width: number, expanded: boolean): string[] {
  const sub = tool.sub;
  if (!sub) {
    return [];
  }
  // Ctrl+O keeps the whole kept trail (the escape hatch, as before).
  const view = subAgentView(sub, expanded ? { maxRows: Number.POSITIVE_INFINITY } : {});
  const out = [theme.subtle(`${theme.accent("◆")} ${subAgentHeadRow(view.head, width)}`)];
  const earlier = subAgentEarlierRow(view.hidden, expanded);
  if (earlier !== null) {
    // The existing ellipsis grammar, pointed at the past instead of the future.
    out.push(theme.subtle(truncateCells(earlier, width)));
  }
  const closing = view.done?.closing;
  view.rows.forEach((label, i) => {
    // The last row closes the block on a CLEAN end; a non-clean one closes on
    // its own row below (review M3 / Q2).
    const last = i === view.rows.length - 1 && view.done !== null && closing === undefined;
    const prefix = `${last ? "└─" : "├─"} `;
    // A `├─ `/`└─ ` row is padded and pre-wrapped to the body's width: the
    // transcript's `wrapLines` then leaves it alone, so a wrapped label's
    // continuation stays under its own row instead of restarting at column 0
    // with a mid-word break (review N2). Same seam as `commandRows`.
    out.push(...subAgentStepRow(prefix, label, width, expanded));
  });
  if (closing !== undefined) {
    // A MOVE is not a failure: its row is subtle, like the rest of the tree
    // (docs/feat/subagent-detach.md), and says where the work went.
    const moved = view.done?.movedTo !== undefined || view.done?.stopReason === "background";
    out.push(`${theme.subtle("└─")} ${moved ? theme.subtle(closing) : theme.error(closing)}`);
  } else if (view.done === null) {
    out.push(theme.subtle("└─ …"));
  }
  return out;
}

/**
 * One step row of a sub-agent's tree. Collapsed, `subAgentRow` cuts the label by
 * CELLS on a single row (the tail is a summary, not a flood). Expanded, the label
 * is whole, so it is wrapped HERE to `width - prefix` and every continuation row
 * is indented to the LABEL's column: each row already fits the width, so the
 * transcript's `wrapLines` leaves it alone instead of re-breaking the joined row
 * at column 0 (review N2). Same seam as `commandRows`.
 */
function subAgentStepRow(
  prefix: string,
  label: string,
  width: number,
  expanded: boolean,
): readonly string[] {
  // The cut-vs-whole decision is the view-model's (`subAgentRow`); this only
  // wraps and indents it.
  const text = subAgentRow(label, width, expanded);
  if (!expanded) {
    return [theme.subtle(`${prefix}${text}`)];
  }
  const indent = " ".repeat(stringWidth(prefix));
  const room = Math.max(1, width - stringWidth(prefix));
  return wrapLines([expandTabs(text)], room).map((row, i) =>
    theme.subtle(`${i === 0 ? prefix : indent}${row}`),
  );
}

/**
 * The hook annotation under a tool call (H1), as plain text: `name` and the
 * rest of the `hook <name> blocked <Tool>` line, the reason lines (blocked
 * only), and whether it replaces the body (a block: the model-facing
 * "Blocked by a hook…" text would repeat the line). Null without a hook.
 */
export function hookLines(
  tool: ToolItem,
): { name: string; rest: string; reason: string[]; replacesBody: boolean } | null {
  const hook = tool.hook;
  if (!hook) {
    return null;
  }
  const label = toolLabel(tool.name);
  if (hook.action === "modified") {
    return { name: hook.name, rest: ` modified ${label} input`, reason: [], replacesBody: false };
  }
  const reason = hook.reason ? hook.reason.replace(/\n+$/, "").split("\n") : [];
  return { name: hook.name, rest: ` blocked ${label}`, reason, replacesBody: true };
}

function toolBody(tool: ToolItem, width: number, inPod: boolean, fit: BodyFit): string[] {
  const hook = hookLines(tool);
  if (!hook) {
    return plainToolBody(tool, width, inPod, fit);
  }
  const line = theme.subtle("hook ") + theme.accent(hook.name) + theme.subtle(hook.rest);
  const reason = hook.reason.map((l) => theme.subtle(l));
  return [line, ...reason, ...(hook.replacesBody ? [] : plainToolBody(tool, width, inPod, fit))];
}

// A spilled result's head and tail lines, memoised on the item like
// `readHlCache` (a Ctrl+O / resize reuses them). Small (the preview), so one
// slot: both views show the same parts.
const spillPartsCache = new WeakMap<ToolItem, readonly [readonly string[], readonly string[]]>();

function spillParts(
  tool: ToolItem,
  view: SpillView,
): readonly [readonly string[], readonly string[]] {
  const hit = spillPartsCache.get(tool);
  if (hit) {
    return hit;
  }
  const color = tool.status === "error" ? theme.error : theme.subtle;
  const path =
    tool.name === "fs_read" && tool.status !== "error" ? pathOfArgs(tool.args) : undefined;
  // A shell result's `exit=0` header is a written OUTCOME, not output: dropped
  // here too, so a spilled success does not contradict the row above it
  // (docs/fix/tui-shell-row-uniform.md). A non-zero code stays, first.
  const headText = tool.name === "shell" ? shellBodyText(view.head) : view.head;
  // Discontiguous parts: each is highlighted on its own; plain when it can't be.
  const part = (text: string): readonly string[] =>
    text === ""
      ? []
      : ((path !== undefined ? highlightRead(text, path) : undefined) ??
        text.split("\n").map((l) => color(l)));
  const parts = [part(headText), part(view.tail)] as const;
  spillPartsCache.set(tool, parts);
  return parts;
}

/**
 * The note, the path (expanded only), the head, the omitted line, the tail.
 * `dropNote` removes one trailing already-coloured line: a sub-agent's spilled
 * report carries `agent_task`'s `_(sub-agent …)_` note at its end, and the
 * block's closing row already says it (review N3).
 */
function spillBody(
  tool: ToolItem,
  spill: ToolResultSpill,
  expanded: boolean,
  inPod: boolean,
  dropNote?: string,
): string[] {
  const view = spillView(spill, { expanded, inPod });
  const [head, tail] = spillParts(tool, view);
  const plain = (l: string): string => stripAnsi(l).trim();
  const rest =
    dropNote !== undefined && tail.length > 0 && plain(tail[tail.length - 1] ?? "") === dropNote
      ? tail.slice(0, -1)
      : tail;
  return [
    theme.subtle(view.note),
    ...(view.where !== undefined ? [theme.subtle(view.where)] : []),
    ...head,
    ...(view.omitted !== undefined ? [theme.subtle(view.omitted)] : []),
    ...rest,
  ];
}

// A file read's syntax-coloured lines, memoised on the tool item's identity
// (like `rowCache`): a Ctrl+O / resize re-lay-out reuses them instead of
// re-highlighting. `limit` (undefined = all) is the key: a collapsed preview
// highlights only its head, the expanded view the whole file.
// One slot per limit (preview head, full), so toggling Ctrl+O highlights each
// view at most once; a cached `undefined` (plain) is remembered too.
const readHlCache = new WeakMap<ToolItem, Map<number | undefined, readonly string[] | undefined>>();

function readLines(tool: ToolItem, limit: number | undefined): readonly string[] | undefined {
  let slots = readHlCache.get(tool);
  if (!slots) {
    slots = new Map();
    readHlCache.set(tool, slots);
  }
  if (slots.has(limit)) {
    return slots.get(limit);
  }
  const path = pathOfArgs(tool.args);
  const body = path === undefined || tool.resultText === undefined ? undefined : readBodyText(tool);
  // A ranged read with nothing after its header: no body rows at all.
  const lines =
    path === undefined || body === undefined
      ? undefined
      : body === ""
        ? []
        : highlightRead(body, path, themeMode(), limit);
  slots.set(limit, lines);
  return lines;
}

function plainToolBody(tool: ToolItem, width: number, inPod: boolean, fit: BodyFit): string[] {
  if (tool.detail?.kind === "diff") {
    return diffBody(tool.detail, width);
  }
  // `present`: the card, instead of the generic tool body (D8). Its two rows are
  // what the block exists to show, so no top-collapse applies to them.
  if (tool.detail?.kind === "artifact") {
    return artifactBody(tool, width, inPod);
  }
  const expanded = fit.expanded;
  // Sub-agent (`agent_task`): the rolling tail, then its report (when done).
  // The TREE is exempt from the generic top-collapse (`toolLines`, review H1):
  // it is what the block exists to show, and a finished child's report used to
  // push its newest step, its closing row AND the report itself out of view,
  // leaving two different cut markers stacked in one block. Only the report
  // collapses, with the transcript's own marker.
  if (tool.sub) {
    const tree = subAgentLines(tool, width, expanded);
    if (tool.status === "running") {
      return tree;
    }
    // A child that MOVED to the background has no report yet, and never will
    // here: its report arrives later as its own `[background]` notice
    // (docs/feat/subagent-detach.md). The tool's result text is the moved note,
    // which the closing row already says.
    if (tool.sub.stopReason === "background") {
      return tree;
    }
    const report = tool.spill
      ? spillBody(tool, tool.spill, expanded, inPod, subAgentOutcomeNote(tool.sub.stopReason))
      : tool.resultText && tool.resultText.length > 0
        ? subAgentReport(tool.resultText, tool.sub.stopReason)
            .split("\n")
            .map((l) => theme.subtle(l))
        : [];
    // Folded to the body's width FIRST, then cut (review N1): the cut counts ROWS
    // the terminal draws, not logical lines. A prose report is paragraphs on
    // single long lines, so counting lines let 8 of them through uncut and the
    // block rendered 49/65/81 rows at 80/60/46 columns — the newest steps
    // scrolled off the top, exactly what this block exists to prevent.
    const folded = report.flatMap((l) => wrapLines([l], width));
    return [...tree, ...(folded.length > 0 ? ["", ...collapsedBody(folded, fit)] : [])];
  }
  if (tool.status === "running") {
    return [theme.subtle("running…")];
  }
  if (tool.status === "queued") {
    return [];
  }
  // A `present` with no card (a resume the daemon's list did not join, an older
  // daemon): its result text is the MODEL's receipt ("Presented … They open it
  // from the card…"), not the person's — the header already names the artifact.
  // An error still shows (below).
  if (tool.name === PRESENT_TOOL && tool.status === "ok") {
    return [];
  }
  // Spilled: the structured fact, never the model's banner (docs/feat/tui-spill-note.md).
  if (tool.spill) {
    return spillBody(tool, tool.spill, expanded, inPod);
  }
  // Refused with a reply: the same, `✗ Denied · <text>` (docs/feat/permission-reply.md).
  if (tool.denialReply !== undefined) {
    return denialReplyLines(tool.denialReply).map((line, i) =>
      i === 0
        ? `${theme.error(DENIED_LABEL)}${theme.subtle(line.slice(DENIED_LABEL.length))}`
        : theme.subtle(line),
    );
  }
  if (tool.resultText && tool.resultText.length > 0) {
    if (tool.name === "fs_read" && tool.status !== "error") {
      const coloured = readLines(tool, fit.limit);
      if (coloured) {
        return [...coloured];
      }
    }
    const color = tool.status === "error" ? theme.error : theme.subtle;
    if (tool.name === "shell") {
      const shown = shellBodyText(tool.resultText).replace(/\n+$/, "");
      // A success whose whole result was `exit=0`: nothing to show, so the row
      // keeps its header alone (never a bare `⎿`).
      return shown === "" ? [] : shown.split("\n").map((line) => color(line));
    }
    const text = tool.name === "fs_read" ? readBodyText(tool) : tool.resultText;
    // A ranged read with nothing after its header: the row keeps its header alone.
    if (text === "") {
      return [];
    }
    return text
      .replace(/\n+$/, "")
      .split("\n")
      .map((line) => color(line));
  }
  return [];
}

/**
 * A shell result's text as the BODY shows it (docs/fix/tui-shell-row-collapsed):
 * the `exit=N` first line the tool writes is a WRITTEN outcome, not output, and
 * it now always rides the `$ <command>` row (collapsed and expanded alike), so
 * it is dropped here for BOTH codes — otherwise an expanded failure would state
 * its code twice. The owner is colour-blind: the line's absence on the `$` row
 * is the success, colour only reinforces it.
 */
function shellBodyText(text: string): string {
  return text.replace(/^exit=-?\d+\n?/, "");
}

/** A status-coloured bullet that opens a tool call. */
function bullet(tool: ToolItem): string {
  if (tool.status === "running") {
    return theme.subtle(BULLET); // grey like the command it runs (owner 2026-11-23); blinks while running
  }
  if (tool.status === "queued") {
    return theme.subtle(BULLET); // unreachable: a queued row has its own header (`toolLines`)
  }
  return tool.status === "ok" ? theme.success(BULLET) : theme.error(BULLET);
}

/** A friendly action label + primary target for a tool call. */
export function toolTitle(tool: ToolItem): { label: string; subtitle: string; suffix?: string } {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(tool.args);
    if (parsed && typeof parsed === "object") {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON args fall through to the raw string below.
  }
  const str = (key: string): string | undefined =>
    typeof args[key] === "string" ? (args[key] as string) : undefined;

  const label = toolLabel(tool.name);
  // A ranged read names the file and lines the tool SERVED; the range is its own
  // part, so a narrow header cuts the path, never it (docs/feat/tui-read-range.md).
  const range = servedReadRange({ ...tool, output: tool.resultText });
  if (range) {
    return { label, subtitle: range.path, suffix: ` · ${range.label}` };
  }
  return { label, subtitle: toolSubtitle(tool, args, str) };
}

/** The primary target shown after a tool's label. */
function toolSubtitle(
  tool: ToolItem,
  args: Record<string, unknown>,
  str: (key: string) => string | undefined,
): string {
  // A job's control names its target by intent, never by id (job-rows-s2 D8).
  if (tool.job?.kind === "control") {
    return tool.job.subtitle;
  }
  switch (tool.name) {
    case "fs_read":
    case "fs_write":
    case "fs_edit":
      return str("path") ?? "";
    case "fs_multi_edit": {
      const path = str("path") ?? "";
      if (!Array.isArray(args.edits)) {
        return path;
      }
      const n = args.edits.length;
      return `${path} · ${n} ${n === 1 ? "edit" : "edits"}`;
    }
    case "shell":
      return str("command") ?? "";
    case "search": {
      // `Search <pattern> in <path>`: the query is the point of the row.
      const target = str("pattern") ?? str("glob") ?? "";
      return `${target} in ${str("path") ?? "."}`;
    }
    case "shell_output":
    case "shell_kill":
      return str("job_id") ?? "";
    case "agent_task":
      return str("description") ?? str("subagent_type") ?? "";
    case "agent_control": {
      // One tool, three actions (docs/feat/agent-status.md): the action is the
      // label's target, and the child's id follows when the call names one.
      const action = str("action") ?? "";
      const agentId = str("agent_id");
      return agentId === undefined ? action : `${action} ${agentId}`;
    }
    // The three tools `agent_control` replaced: an OLD session's log/transcript
    // still contains their calls, and they must read as well as they did.
    case "agent_kill":
    case "agent_message":
    case "agent_status":
      return str("agent_id") ?? "";
    case "skill":
      return str("name") ?? "";
    // A chart's row names the chart, not its JSON: the title is what the user
    // reads above it, and the spec itself is many hundred characters
    // (docs/feat/model-charts.md D3). The phone mirrors this case for case.
    case "chart":
    // A 3D scene's row names the scene, not its JSON (docs/feat/scene3d-core.md).
    case "scene3d":
    // A diagram's row likewise names it, not its Mermaid source
    // (docs/feat/model-diagrams.md D2).
    case "diagram":
      return str("title") ?? tool.args;
    // `Image <ref>`, plus the detail when it is the costly one
    // (docs/feat/image-view.md D10), plus ` · region` for a zoom
    // (docs/feat/image-region-png.md D7). The phone mirrors this case.
    case "image_view": {
      const ref = str("ref") ?? "";
      const high = str("detail") === "high" ? " · high" : "";
      const region = typeof args.region === "object" && args.region !== null ? " · region" : "";
      return `${ref}${high}${region}`;
    }
    // `present` names the artifact, never its JSON (the args carry the whole
    // HTML/Markdown `content`): its title, else its id, else the path
    // (docs/feat/tui-present-row.md). Never the raw args.
    case PRESENT_TOOL:
      return (
        str("title") ??
        str("id") ??
        (tool.detail?.kind === "artifact" ? tool.detail.artifact.artifactId : undefined) ??
        str("path") ??
        ""
      );
    // A schedule call reads as a sentence (docs/fix/tui-schedule-row.md); an
    // unrecognisable (streaming) call keeps its raw args.
    case "schedule_create":
    case "schedule_control":
      return scheduleSubtitle(tool.name, tool.args) ?? tool.args;
    default:
      // MCP rows stay raw on purpose; built-ins read as one flattened line.
      return tool.name.startsWith("mcp__") ? tool.args : argsLine(tool.args);
  }
}

/**
 * The full command of an expanded call, wrapped to the terminal width and
 * prefixed `  │ ` on every row (owner mockup, docs/feat/tui-tool-expand.md).
 * Each command LINE is kept (a multi-line command stays multi-line); only its
 * wrapping is width-derived. Rows are folded here, not by the transcript's
 * `wrapLines`, because the prefix must repeat on each of them.
 */
/** An expanded call's target as the first rows of its `⎿` block: wrapped, subtle, continuation at the indent. */
function targetRows(subtitle: string, cols: number): string[] {
  const room = Math.max(1, cols - stringWidth(INDENT));
  const rows: string[] = [];
  for (const line of expandTabs(subtitle).split(/\r?\n/)) {
    const trimmed = line.replace(/\s+$/, "");
    for (const row of trimmed === "" ? [""] : wrapLines([trimmed], room)) {
      rows.push((rows.length === 0 ? connector() : INDENT) + theme.subtle(row));
    }
  }
  return rows;
}

function commandRows(subtitle: string, cols: number): string[] {
  const room = Math.max(1, cols - stringWidth(COMMAND_PREFIX));
  const rows: string[] = [];
  for (const line of expandTabs(subtitle).split(/\r?\n/)) {
    const trimmed = line.replace(/\s+$/, "");
    const wrapped = trimmed === "" ? [""] : wrapLines([trimmed], room);
    for (const row of wrapped) {
      rows.push(theme.subtle(COMMAND_PREFIX) + row);
    }
  }
  return rows;
}

/**
 * The one place a long BODY is cut, shared by the generic tool body and a
 * sub-agent's report (a sub-agent's STEP TREE is exempt: review H1). Collapsed,
 * everything over `threshold` rows becomes the first `preview` plus
 * `… +N more lines · ctrl+o to expand`; expanded, the whole body.
 */
function collapsedBody(body: string[], fit: CollapseFit): string[] {
  if (fit.expanded || body.length <= fit.threshold) {
    return body;
  }
  const hidden = body.length - fit.preview;
  return [...body.slice(0, fit.preview), theme.subtle(`… +${hidden} more lines · ${EXPAND_HINT}`)];
}

/** How a body collapses: Ctrl+O shows it whole; else `threshold`/`preview` rows. */
interface CollapseFit {
  readonly expanded: boolean;
  readonly threshold: number;
  readonly preview: number;
}

/**
 * How a tool BODY is fitted: the collapse rules plus `readLines`' preview limit
 * (undefined = highlight the whole file). One value threaded down to
 * `plainToolBody`, which needs both.
 */
interface BodyFit extends CollapseFit {
  /** `readLines`' preview limit (undefined = highlight the whole file). */
  readonly limit: number | undefined;
}

/**
 * A `chart` call's rows, drawn from its own arguments — or `undefined` for every
 * other call, and for a `chart` whose arguments are not a spec this build can
 * draw (invalid JSON, a cap lowered since, another model's forgery): that one
 * falls back to the generic tool row, never a crash and never an error in the
 * transcript (docs/feat/model-charts.md C4/T4.3).
 *
 * Drawn ONCE per (item, width, expand, glyphs) by a tiny memo, like the other
 * per-item caches: the layout runs on every blink tick and every frame.
 */
const chartCache = new WeakMap<ToolItem, Map<string, readonly string[] | null>>();

function chartRow(
  tool: ToolItem,
  width: number,
  opts: RenderOptions,
): readonly string[] | undefined {
  if (tool.name !== CHART_TOOL) {
    return undefined;
  }
  // Only a settled call draws: a running chart has no args yet (the tool call is
  // complete before it starts), and the generic row's spinner is the honest row.
  if (tool.status === "running" || tool.status === "queued") {
    return undefined;
  }
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  const glyphs = opts.chartGlyphs ?? "braille";
  const key = `${width}|${expanded ? 1 : 0}|${glyphs}`;
  let slots = chartCache.get(tool);
  if (!slots) {
    slots = new Map();
    chartCache.set(tool, slots);
  } else {
    const hit = slots.get(key);
    if (hit !== undefined) {
      return hit ?? undefined;
    }
  }
  const lines = chartToolBody(tool.args, { width, expanded, glyphs });
  if (lines === undefined || lines.length === 0) {
    slots.set(key, null);
    return undefined;
  }
  const shown = [...lines];
  slots.set(key, shown);
  return shown;
}

/**
 * A `diagram` call's rows, drawn from its own arguments — or `undefined` for
 * every other call, and for a `diagram` whose arguments are not a source this
 * build can draw (invalid JSON, a cap lowered since, another model's forgery):
 * that one falls back to the generic tool row, never a crash and never an error
 * in the transcript (docs/feat/model-diagrams.md D4/T4.3). The sibling of
 * {@link chartRow}, memoised the same way (the layout runs every frame).
 */
const diagramCache = new WeakMap<ToolItem, Map<string, readonly string[] | null>>();

function diagramRow(
  tool: ToolItem,
  width: number,
  opts: RenderOptions,
): readonly string[] | undefined {
  if (tool.name !== DIAGRAM_TOOL) {
    return undefined;
  }
  // Only a settled call draws: a running diagram has no args yet, and the
  // generic row's spinner is the honest row.
  if (tool.status === "running" || tool.status === "queued") {
    return undefined;
  }
  // A FAILED call does not draw: OUR gate (below, `diagramToolBody` →
  // `parseDiagramArgs`) is only `lintDiagram`, while the daemon runs mermaid's own
  // parser (docs/feat/model-diagrams.md D4), and a denial lands here as `error`
  // too. Drawing it would show a diagram the renderer refused as if it had
  // worked, with the reason gone — the generic error row (`● Diagram …` + the
  // tool's text) is the honest row.
  if (tool.status === "error") {
    return undefined;
  }
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  const key = `${width}|${expanded ? 1 : 0}`;
  let slots = diagramCache.get(tool);
  if (!slots) {
    slots = new Map();
    diagramCache.set(tool, slots);
  } else {
    const hit = slots.get(key);
    if (hit !== undefined) {
      return hit ?? undefined;
    }
  }
  // `openHint` stays off until the artifacts chord can open a diagram (D7): a
  // hint the key cannot honour would be a lie.
  const lines = diagramToolBody(tool.args, { width, expanded });
  if (lines === undefined || lines.length === 0) {
    slots.set(key, null);
    return undefined;
  }
  const shown = [...lines];
  slots.set(key, shown);
  return shown;
}

/**
 * A `scene3d` call's ONE row (docs/feat/scene3d-tui-browser.md): `● Scene …`,
 * drawn from its own (re-validated) arguments, or `undefined` for every other
 * call and for a scene this build cannot draw — the generic row is the honest
 * fallback, never a crash. Memoised per (item, width, saved path) like
 * {@link chartRow}: the layout runs every frame.
 */
const sceneCache = new WeakMap<ToolItem, Map<string, readonly string[] | null>>();

function sceneRow(
  tool: ToolItem,
  width: number,
  opts: RenderOptions,
): readonly string[] | undefined {
  if (tool.name !== "scene3d") {
    return undefined;
  }
  const path = opts.sceneSaved?.get(tool.id);
  const key = `${width}|${path ?? ""}`;
  let slots = sceneCache.get(tool);
  if (!slots) {
    slots = new Map();
    sceneCache.set(tool, slots);
  } else {
    const hit = slots.get(key);
    if (hit !== undefined) {
      return hit ?? undefined;
    }
  }
  const view = sceneRowView(tool);
  if (view === undefined) {
    slots.set(key, null);
    return undefined;
  }
  const lines = sceneRowLine(
    view,
    width,
    path === undefined ? { kind: "idle" } : { kind: "saved", path },
  );
  const shown = lines.split("\n");
  slots.set(key, shown);
  return shown;
}

/** The options a group's CURRENT step is drawn with: collapsed, whatever the transcript's. */
function collapsedOpts(opts: RenderOptions): RenderOptions {
  return { ...opts, expandAll: false, expandedIds: [] };
}

/**
 * A tool group's rows (docs/feat/tool-group.md D4). Open + collapsed: today's
 * header (and a shell's `⎿ $ cmd` rows, from the same renderer) of the CURRENT
 * step, plus the dim `· N done` note; once that step has settled (`showBody`)
 * its whole collapsed body too, like a lone call (docs/feat/tui-group-step-preview.md). Closed: one dim row, no hint. Expanded:
 * a `⌄` header — the members follow as their own items. Dim, never red: the
 * WORD (`1 error`) carries the failure.
 */
function groupLines(group: ToolGroupItem, opts: RenderOptions): string[] {
  const cols = Math.max(1, Math.floor(opts.width ?? DEFAULT_WIDTH));
  const glyph = group.expanded ? hostGlyphs().expanded : hostGlyphs().pointer;
  if (group.open && !group.expanded) {
    const co = collapsedOpts(opts);
    // `showBody` (pure projection): the settled step draws as a lone call would.
    const all = toolLines(group.current, co);
    const rows = group.showBody ? all : all.slice(0, toggleRowsOf(group.current, co));
    const [first = "", ...rest] = rows;
    return [group.doneNote === "" ? first : `${first} ${theme.subtle(group.doneNote)}`, ...rest];
  }
  const text = group.open ? toolTitle(group.current).label : group.summary;
  return [theme.subtle(`${glyph} ${fitSubtitle(text, cols - stringWidth(glyph) - 1)}`)];
}

/**
 * The TUI's inline renderer per visual (docs/feat/visual-api.md V2): a new
 * inline visual is one entry here (the `Record` makes a missing one a type
 * error). Each returns `undefined` for a call it cannot draw ⇒ the generic row.
 */
const INLINE_RENDERERS: Readonly<
  Record<
    TuiInlineVisual,
    (tool: ToolItem, width: number, opts: RenderOptions) => readonly string[] | undefined
  >
> = { chart: chartRow, diagram: diagramRow, scene3d: sceneRow };

function toolLines(tool: ToolItem, opts: RenderOptions): string[] {
  const cols = Math.max(1, Math.floor(opts.width ?? DEFAULT_WIDTH));
  // A chart draws ITSELF in the row's place: no bullet, no `● Chart …` header, no
  // body connector — the chart is part of the reply, not a tool block (owner
  // requirement, docs/feat/model-charts.md D5). Its caption is its first row, so
  // it is also the row a click toggles (`tool-hit.ts`: a header is row 0).
  // A diagram draws itself in the row's place too, for the same reason: it is
  // part of the reply, not a tool block. Its caption (the title · type) is row
  // 0, so it is the row a click toggles. A 3D scene draws its own ONE row
  // (docs/feat/scene3d-tui-browser.md). ONE dispatch through the visuals
  // registry (docs/feat/visual-api.md V2); `undefined` ⇒ the generic row.
  const visual = tuiInlineVisualOf(tool);
  const drawn = visual === undefined ? undefined : INLINE_RENDERERS[visual](tool, cols, opts);
  if (drawn !== undefined) {
    return [...drawn];
  }
  // A background job's LAUNCH has its own shape too, and it decides the row
  // BEFORE the `shell` one (job-rows-s3 D10): the job's name titles the row, the
  // intent explains it, and the model-facing result (`shell_output({ job_id:
  // "bg-1" })`) is never drawn — it is instructions to the model that also name
  // the id.
  if (tool.job?.kind === "launch") {
    return jobLaunchLines(tool, tool.job, cols, opts);
  }
  // A background AGENT's launch likewise (docs/fix/tui-bg-agent-row-id.md D1):
  // its result names `sa-N`. A row that carries the child's tree keeps it.
  if (tool.job?.kind === "agent_launch" && tool.sub === undefined) {
    return agentLaunchLines(tool, tool.job, cols, opts);
  }
  // A `shell` call has ONE shape (docs/fix/tui-shell-row-collapsed, owner
  // variant B) whichever way it is drawn: the command with `exit=N` when N ≠ 0,
  // and its OUTPUT only under ctrl+o. With the model's sentence it is
  // `● <sentence>` + the block; without one the command rides the title
  // collapsed and moves into the block expanded. `compact` is passed as `false`:
  // the beta retired in the TUI (the phone's `shellRowParts` keeps it).
  if (tool.name === "shell") {
    const shell = shellRowParts(tool.args, tool.status, false);
    return shell !== null
      ? shellIntentLines(tool, shell, cols, opts)
      : plainShellLines(tool, cols, opts);
  }
  // A background job's read has its own one-line shape (job-rows-s2 D6).
  if (tool.job?.kind === "read") {
    return jobReadLines(tool, tool.job, cols, opts);
  }
  if (tool.status === "queued") {
    // Approved, not started: one dim row, no body, no spinner.
    return [queuedToolRow(tool, cols)];
  }
  const elapsed = tool.durationMs !== undefined ? ` ${formatDurationMs(tool.durationMs)}` : "";
  const { label, subtitle, suffix = "" } = toolTitle(tool);
  // Collapsed: the subtitle is cut to whatever the header has ROOM for on one
  // row at this terminal width (bullet + label + elapsed accounted for), not to
  // a fixed 72. Expanded (this call clicked, or Ctrl+O): the header drops the
  // subtitle and the whole command follows on `  │ ` rows under it.
  const head = `${bullet(tool)} ${chalk.bold(label)}`;
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  const budget = cols - (stringWidth(BULLET) + 1 + stringWidth(label)) - stringWidth(elapsed) - 1;
  // A suffix keeps its columns while the target has two left, else both are cut.
  const room = budget - stringWidth(suffix);
  const fitted =
    expanded || subtitle === ""
      ? ""
      : suffix !== "" && room >= 2
        ? `${fitSubtitle(subtitle, room)}${suffix}`
        : fitSubtitle(`${subtitle}${suffix}`, budget);
  // A presented artifact's title is a control (a click on the header opens it),
  // so it is underlined — exactly when there is a card to open
  // (docs/feat/tui-clickable-links.md).
  const opens = tool.name === PRESENT_TOOL && tool.detail?.kind === "artifact";
  const target = opens ? chalk.underline(fitted) : fitted;
  const header = `${head}${fitted === "" ? "" : ` ${theme.subtle(target)}`}${theme.subtle(elapsed)}`;
  // A job kill/message result names the job's id: collapsed like a read's.
  if (tool.job?.kind === "control" && !expanded) {
    return [header];
  }
  if (expanded && subtitle !== "") {
    // One shape for every expanded tool row (owner 2026-11-24), like a shell
    // row's `⎿ $ cmd`: the whole target (path, pattern, description…) opens the
    // `⎿` block, wrapped at the width; the body hangs under it at the indent.
    const target = targetRows(`${subtitle}${suffix}`, cols);
    return [header, ...target, ...toolBodyLines(tool, cols, opts).map((l) => INDENT + l)];
  }
  return [header, ...toolBodyRows(tool, cols, opts)];
}

/**
 * `● Read output · <intent> ×N · <state>` (docs/feat/job-rows-s2.md D6): no
 * duration and, collapsed, no body. Expanded: each folded read's output in
 * order, its id already removed by the projection.
 */
function jobReadLines(
  tool: ToolItem,
  view: Extract<ToolItem["job"], { kind: "read" }>,
  cols: number,
  opts: RenderOptions,
): string[] {
  const count = view.count > 1 ? ` ×${view.count}` : "";
  const trailing = `${count}${view.state === "" ? "" : ` · ${view.state}`}`;
  const budget = cols - stringWidth(`${BULLET} ${view.verb} · ${trailing}`) - 1;
  const label = view.label === "" ? "" : ` · ${fitSubtitle(view.label, budget)}`;
  // The intent follows the label, dim, in whatever room is left (D10: the
  // budget fits the label first, then the note).
  const room = budget - stringWidth(label) - NOTE_SEP_WIDTH;
  const note =
    view.note === "" || room <= 0 ? "" : `${NOTE_SEP}${theme.subtle(fitSubtitle(view.note, room))}`;
  const header = `${bullet(tool)} ${chalk.bold(view.verb)}${label}${note}${theme.subtle(trailing)}`;
  if (opts.expandAll !== true && !isExpanded(opts.expandedIds ?? [], tool.id)) {
    return [header];
  }
  const id = readTarget(tool)?.id;
  const body = view.bodies.flatMap((read, i) => {
    // Only the drawn call's own spill note is at hand: it is the last body.
    const spill =
      tool.resultText !== undefined && i === view.bodies.length - 1 ? tool.spill : undefined;
    return toolBodyLines(
      {
        ...tool,
        job: undefined,
        status: tool.status === "error" ? "error" : "ok",
        resultText: read.text,
        spill: spill && { ...spill, head: stripReadHead(spill.head, view.verb, id) },
      },
      cols,
      opts,
    );
  });
  return [header, ...bodyRows(body)];
}

/** A tool's body under its header: cut, the first line on the `⎿` connector. */
function toolBodyRows(tool: ToolItem, cols: number, opts: RenderOptions): string[] {
  return bodyRows(toolBodyLines(tool, cols, opts));
}

/**
 * A queued call's one row: approved but not started, so no body and no spinner
 * — just the dim `◌ <label><subtitle> · queued`, its subtitle cut to the room.
 */
function queuedToolRow(tool: ToolItem, cols: number): string {
  const row = queuedRow(toolTitle(tool));
  const head = `${row.glyph} ${row.label}`;
  const budget = cols - stringWidth(head) - stringWidth(row.suffix) - 2;
  const fitted = row.subtitle === "" ? "" : fitSubtitle(row.subtitle, budget);
  return theme.subtle(`${head}${fitted === "" ? "" : ` ${fitted}`} ${row.suffix}`);
}

/** Those rows' TEXT: the cut, unwrapped-into-a-prefix body of a tool call. */
function toolBodyLines(tool: ToolItem, cols: number, opts: RenderOptions): string[] {
  const width = Math.max(20, cols - INDENT.length - 1);
  const threshold = opts.collapseThreshold ?? DEFAULT_THRESHOLD;
  const preview = opts.previewLines ?? DEFAULT_PREVIEW;
  const body = toolBody(tool, width, opts.spillInPod === true, {
    expanded: opts.expandAll === true,
    limit: opts.expandAll ? undefined : Math.max(threshold, preview),
    threshold,
    preview,
  });

  // The generic cut. A sub-agent body never reaches here uncut: its tree is
  // exempt and its report is already folded by `collapsedBody` inside
  // `plainToolBody` (review H1).
  return tool.sub
    ? body
    : collapsedBody(body, { expanded: opts.expandAll === true, threshold, preview });
}

/** Body text under a tool's header: the `⎿` connector first, `  ` under it. */
function bodyRows(lines: readonly string[]): string[] {
  return lines.map((l, i) => (i === 0 ? connector() : INDENT) + l);
}

/**
 * A described `shell` call (docs/fix/tui-shell-row-collapsed, owner variant B):
 * row 0 = `● <bold sentence><elapsed>` — NO outcome glyph and no `✗ exit N`:
 * the outcome is WRITTEN, on the command's own row. Then ONE block opened by
 * `⎿ $ <command>`: collapsed it is that one row, the command cut so its
 * `exit=N` (when N ≠ 0) always fits, and NOTHING of the output — the owner reads
 * the code's absence as the success (colour only reinforces). Expanded
 * (ctrl+o, or a click): the whole command wrapped under the same opening row,
 * continuation rows indented 4, the code ending its last row, then the output at
 * col 2. While it runs, or queued: no body at all (no `running…` line) — the
 * blinking bullet says it.
 */
function shellIntentLines(
  tool: ToolItem,
  parts: ShellRowParts,
  cols: number,
  opts: RenderOptions,
): string[] {
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  const row = shellRow(tool);
  if (tool.status === "queued") {
    const queued = queuedRow({ label: parts.sentence, subtitle: "" });
    const budget = cols - stringWidth(queued.glyph) - stringWidth(queued.suffix) - 2;
    return [
      theme.subtle(`${queued.glyph} ${fitSubtitle(queued.label, budget)} ${queued.suffix}`),
      ...shellBlock(tool, row, cols, opts, expanded, true),
    ];
  }
  const elapsed = tool.durationMs !== undefined ? ` ${formatDurationMs(tool.durationMs)}` : "";
  const budget = cols - (stringWidth(BULLET) + 1) - stringWidth(elapsed);
  const header = `${bullet(tool)} ${chalk.bold(fitSubtitle(parts.sentence, budget))}${theme.subtle(elapsed)}`;
  // The sentence TITLES the row; the command and the outcome hang under it.
  return [header, ...shellBlock(tool, row, cols, opts, expanded, true)];
}

/**
 * How many rows from a tool item's start toggle it on a click (docs/fix/
 * tui-click-dollar-row): the header, plus — for a `shell` call — its `$`
 * command rows (the continuation and exit-spill rows too), where one naturally
 * clicks to see the whole command. Output/body rows stay plain text.
 */
function toggleRowsOf(tool: ToolItem, opts: RenderOptions): number {
  if (tool.name !== "shell" || tool.status === "queued") {
    return 1;
  }
  const cols = Math.max(1, Math.floor(opts.width ?? DEFAULT_WIDTH));
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  // `layoutTranscript` runs every frame: memoise on the item + width + expanded
  // (like `rowCache`) so a frame is O(1) per call, not a re-parse + re-wrap.
  const hit = toggleRowsCache.get(tool);
  if (hit && hit.width === cols && hit.expanded === expanded) {
    return hit.rows;
  }
  const rows = computeToggleRows(tool, cols, expanded);
  toggleRowsCache.set(tool, { width: cols, expanded, rows });
  return rows;
}

const toggleRowsCache = new WeakMap<
  ToolItem,
  { readonly width: number; readonly expanded: boolean; readonly rows: number }
>();

function computeToggleRows(tool: ToolItem, cols: number, expanded: boolean): number {
  // Plain (no sentence) collapsed: the `$` text rides the header already.
  if (shellRowParts(tool.args, tool.status, false) === null && !expanded) {
    return 1;
  }
  return 1 + dollarRows(shellRow(tool), cols, expanded).length;
}

/**
 * `● <label>  <intent>` + the `⎿ $ cmd` block (docs/feat/job-rows-s3.md D10):
 * the job's NAME titles the row (the intent, else the command, becomes the dim
 * note), and ctrl+o opens only the command — never the model-facing result,
 * which names the `bg-N` id and is instructions to the model.
 */
function jobLaunchLines(
  tool: ToolItem,
  view: Extract<ToolItem["job"], { kind: "launch" }>,
  cols: number,
  opts: RenderOptions,
): string[] {
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  const row = shellRow(tool);
  const elapsed = tool.durationMs !== undefined ? ` ${formatDurationMs(tool.durationMs)}` : "";
  const budget = cols - (stringWidth(BULLET) + 1) - stringWidth(elapsed) - 1;
  const label = fitSubtitle(view.label, budget);
  const room = budget - stringWidth(label) - NOTE_SEP_WIDTH;
  const note =
    view.note === "" || room <= 0 ? "" : `${NOTE_SEP}${theme.subtle(fitSubtitle(view.note, room))}`;
  const header = `${bullet(tool)} ${chalk.bold(label)}${note}${theme.subtle(elapsed)}`;
  return [header, ...dollarRows(row, cols, expanded)];
}

/**
 * `● Agent · <label>  <intent> <elapsed>` (docs/fix/tui-bg-agent-row-id.md D1),
 * one row and no body; expanded, the whole intent moves under it (D2). The
 * result is never drawn.
 */
function agentLaunchLines(
  tool: ToolItem,
  view: Extract<ToolItem["job"], { kind: "agent_launch" }>,
  cols: number,
  opts: RenderOptions,
): string[] {
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  const elapsed = tool.durationMs !== undefined ? ` ${formatDurationMs(tool.durationMs)}` : "";
  const budget = cols - stringWidth(`${BULLET} Agent · `) - stringWidth(elapsed) - 1;
  const label = fitSubtitle(view.label, budget);
  const room = budget - stringWidth(label) - NOTE_SEP_WIDTH;
  const note =
    expanded || view.note === "" || room <= 0
      ? ""
      : `${NOTE_SEP}${theme.subtle(fitSubtitle(view.note, room))}`;
  const header = `${bullet(tool)} ${chalk.bold("Agent")} · ${label}${note}${theme.subtle(elapsed)}`;
  return expanded && view.note !== "" ? [header, ...targetRows(view.note, cols)] : [header];
}

/**
 * A `shell` call with NO sentence (docs/fix/tui-shell-row-collapsed, owner
 * variant B): the command rides the title collapsed — `● Bash <cmd cut>
 * exit=N <elapsed>`, the code before the duration, no body — and moves into the
 * block when expanded (`● Bash <elapsed>` + the same block a described row
 * draws), so ctrl+o reads the same for every `shell` call.
 */
function plainShellLines(tool: ToolItem, cols: number, opts: RenderOptions): string[] {
  const expanded = opts.expandAll === true || isExpanded(opts.expandedIds ?? [], tool.id);
  if (tool.status === "queued") {
    // Approved, not started: one dim row carrying the command, as any other tool.
    return [queuedToolRow(tool, cols)];
  }
  const row = shellRow(tool);
  const { label } = toolTitle(tool);
  const elapsed = tool.durationMs !== undefined ? ` ${formatDurationMs(tool.durationMs)}` : "";
  const head = `${bullet(tool)} ${chalk.bold(label)}`;
  if (expanded) {
    return [`${head}${theme.subtle(elapsed)}`, ...shellBlock(tool, row, cols, opts, true, true)];
  }
  const cut = cutCommand(row.command, titleRoom(label, cols, row.exitCode, elapsed));
  return [
    `${head}${cut === "" ? "" : ` ${theme.subtle(cut)}`}${exitTail(row.exitCode)}${theme.subtle(elapsed)}`,
    ...shellBlock(tool, row, cols, opts, false, false),
  ];
}

/**
 * A shell row's block under its title: the `$` rows (one collapsed, the whole
 * command expanded) and, under them, the call's body at the block's indent.
 *
 * The body is what the call's own OUTCOME needed to say when it never ran (a
 * denial, its reply, a hook's reason, a spawn failure) — that is an outcome, not
 * output, so it stays visible. A settled call's OUTPUT is ctrl+o only (owner,
 * variant B): a code says what happened, the text does not belong on the row.
 * A background START is the one no-code case that is NOT an outcome: its note
 * says where the job's output will be read, i.e. it is that output's place, so
 * it waits for ctrl+o like any other (review round 1, MEDIUM).
 */
function shellBlock(
  tool: ToolItem,
  row: ShellRow,
  cols: number,
  opts: RenderOptions,
  expanded: boolean,
  showDollar: boolean,
): string[] {
  const dollar = showDollar ? dollarRows(row, cols, expanded) : [];
  const outcomeOnly =
    row.exitCode === null &&
    !row.backgroundStart &&
    tool.status !== "running" &&
    tool.status !== "queued";
  if (!expanded && !outcomeOnly) {
    return dollar;
  }
  const body = tool.status === "running" ? [] : toolBodyLines(tool, cols, opts);
  if (body.length === 0) {
    return dollar;
  }
  // The `$` rows (when drawn) take the connector, so the body hangs under them;
  // otherwise the body's own first line carries it.
  return dollar.length > 0 ? [...dollar, ...body.map((l) => INDENT + l)] : bodyRows(body);
}

/** The `exit=N` tail of a row: two spaces, the code (never cut), error-coloured. */
function exitTail(exitCode: number | null): string {
  const suffix = exitSuffix(exitCode);
  return suffix === "" ? "" : theme.error(`  ${suffix}`);
}

/**
 * The `$ <command>` rows that OPEN a shell block, on the connector cell — the
 * block's first line, not a row above it (the shape every other tool row has).
 *
 * Collapsed: ONE row, the command cut so the code always fits it, never the
 * other way round. Expanded: the WHOLE command, each line wrapped at the width,
 * the first on `⎿ $ ` and the rest hung four cells under it, with the code at
 * the END of the last command row (its own continuation row when it cannot fit
 * — never cut).
 */
function dollarRows(row: ShellRow, cols: number, expanded: boolean): string[] {
  // No command to open the block with (a resumed call whose args are gone, an
  // older daemon's log): there is no `$` row, so the BODY's own first line
  // carries the connector as for any other tool. A code the call still reports
  // is kept — the outcome is never silently dropped.
  if (row.command === "") {
    const suffix = exitSuffix(row.exitCode);
    return suffix === "" ? [] : [`${connector()}${theme.error(suffix)}`];
  }
  if (!expanded) {
    const cut = cutCommand(row.command, dollarRoom(cols, row.exitCode));
    return [`${connector()}${theme.subtle(`$ ${cut}`)}${exitTail(row.exitCode)}`];
  }
  const room = Math.max(1, cols - DOLLAR_WIDTH);
  const lines: string[] = [];
  for (const line of expandTabs(row.command).split(/\r?\n/)) {
    const trimmed = line.replace(/\s+$/, "");
    lines.push(...(trimmed === "" ? [""] : wrapLines([trimmed], room)));
  }
  if (lines.length === 0) {
    lines.push("");
  }
  const last = lines.length - 1;
  const used =
    (last === 0 ? DOLLAR_WIDTH : stringWidth(DOLLAR_HANG)) + stringWidth(lines[last] ?? "");
  const out = lines.map((line, i) =>
    i === 0 ? `${connector()}${theme.subtle(`$ ${line}`)}` : theme.subtle(DOLLAR_HANG + line),
  );
  const suffix = exitSuffix(row.exitCode);
  if (suffix === "") {
    return out;
  }
  // The code ends the LAST command row when it fits, else a continuation row.
  const tail = exitTail(row.exitCode);
  if (used + exitTailWidth(row.exitCode) <= cols) {
    out[last] = `${out[last]}${tail}`;
    return out;
  }
  out.push(theme.error(`${DOLLAR_HANG}${suffix}`));
  return out;
}

/** A full-width grey rule with `text` in it: `── text ─────…`. */
function separatorLines(text: string, width: number, body?: string, expanded = false): string[] {
  const head = `── ${text} `;
  const hasBody = body !== undefined && body !== "";
  // The collapsed `Ctrl+O` hint rides the rule's row, so its cells come OUT of
  // the rule's fill (review S3 F1): a full-width rule with the hint appended
  // wrapped onto a SECOND row on every resume/resync of a compacted session.
  // It is budgeted in the expanded state too, so Ctrl+O does not re-flow the rule.
  const hintText = ` ${EXPAND_HINT}`;
  // Budgeted only when it FITS beside at least 2 rule cells: a hint that would
  // wrap is dropped (a narrow terminal, where it could never be read whole),
  // never truncated and never pushed onto a second row.
  const hint = hasBody && width - stringWidth(head) - stringWidth(hintText) >= 2 ? hintText : "";
  const rest = Math.max(2, width - stringWidth(head) - stringWidth(hint));
  const rule = theme.subtle(`${head}${"─".repeat(rest)}`);
  // `body` (docs/feat/harness-notices.md S3.4): what the rule stands for, shown
  // only when expanded (Ctrl+O) — a resumed compaction's brief, which used to be
  // a `›` user row carrying the whole thing. Hung two spaces under the rule, the
  // same indent a harness line's continuation uses; `itemRows`' `expandMatters`
  // already keys on `body`, so both slots are cached.
  if (!hasBody) {
    return [rule];
  }
  return expanded
    ? [rule, ...body.split("\n").map((l) => `  ${theme.subtle(l)}`)]
    : [`${rule}${theme.subtle(hint)}`];
}

/**
 * One system line's rows (`NoticeItem`, docs/fix/notice-typed.md): `○` on every
 * one (the model is `●`); a warning reads `○ Warning · <what>`, the WORD telling
 * it from an info (the owner is colour-blind; amber on its glyph is only a cue).
 * The reason hangs under `⎿`, wrapped here so every continuation row starts at
 * its text column, and is never truncated.
 */
function noticeLines(item: NoticeItem, expanded: boolean, width: number): string[] {
  const level: NoticeLevel = item.level === "warn" ? "warning" : "info";
  const [first = "", ...rest] = noticeHeadline({ level, text: item.text }).split("\n");
  const glyph = level === "warning" ? theme.warn(NOTICE_GLYPH) : theme.harness(NOTICE_GLYPH);
  const lines = [`${glyph} ${theme.harness(first)}`, ...rest.map((l) => `  ${theme.harness(l)}`)];
  if (item.hint) {
    // The hint ends the last line, grey: a separate field, never cut out of the text.
    lines[lines.length - 1] += ` ${theme.subtle(item.hint)}`;
  }
  if (item.detail) {
    const lead = `  ${theme.subtle(NOTICE_CONNECTOR)} `;
    const wrapped = wrapLines(item.detail.split("\n"), Math.max(1, width - DETAIL_INDENT.length));
    lines.push(
      ...wrapped.map((row, i) => `${i === 0 ? lead : DETAIL_INDENT}${theme.harness(row)}`),
    );
  }
  if (item.body) {
    // A note's body (a finished sub-agent's report): shown when expanded (Ctrl+O),
    // else only hinted at, so a resume stays compact.
    if (expanded) {
      lines.push(...item.body.split("\n").map((l) => `  ${theme.harness(l)}`));
    } else {
      lines[lines.length - 1] += ` ${theme.subtle(EXPAND_HINT)}`;
    }
  }
  return lines;
}

/** The turn's speed line: one dim row, cut to the width rather than wrapped. */
function rateLines(text: string, width: number): string[] {
  const room = Math.max(1, width - 2);
  return [`  ${theme.subtle(text.length > room ? `${text.slice(0, room - 1)}…` : text)}`];
}

/** The cells before a detail's text: two spaces, the connector, one space. */
const DETAIL_INDENT = "    ";

/** Logical (pre-wrap) lines for a single display item. */
export function itemLines(item: ShownItem, opts: RenderOptions): string[] {
  switch (item.kind) {
    case "group":
      return groupLines(item, opts);
    case "user": {
      // A fired scheduled wake is a harness-grey timeline row, not a `>` row the
      // person typed (docs/feat/scheduled-fire-row.md) — the same rows live and
      // reloaded, decided from the message itself.
      const fired = firedRowLines(item.text, item.schedule, {
        width: opts.width ?? DEFAULT_WIDTH,
        expanded: opts.expandAll === true,
        now: opts.now ?? Date.now(),
      });
      if (fired !== null) {
        return fired.map((row) => theme.subtle(row));
      }
      // An attachment-only prompt has no text: its rows are the attachment lines
      // alone (a blank text row would collapse — Ink measures an empty <Text> 0×0, P9).
      const onlyAttachments =
        item.text === "" && ((item.images ?? []).length > 0 || (item.documents ?? []).length > 0);
      const rows = onlyAttachments
        ? []
        : userLines(item.text, Math.floor(opts.width ?? DEFAULT_WIDTH));
      const images = (item.images ?? []).map((row) => theme.subtle(row));
      // A PDF's row (docs/feat/pdf-read.md D5) is the same subtle line, after the
      // images: the user sees the file's name; the text lives with the model.
      const documents = (item.documents ?? []).map((row) => theme.subtle(row));
      return [
        ...(item.restart ? [theme.subtle("restart prompt")] : []),
        ...rows,
        ...images,
        ...documents,
      ];
    }
    case "assistant":
      return assistantLines(item.text);
    case "header":
      return headerLines(item, opts);
    case "tool":
      return toolLines(item, opts);
    case "notice":
      return item.separator
        ? separatorLines(
            item.text,
            Math.floor(opts.width ?? DEFAULT_WIDTH),
            item.body,
            opts.expandAll === true,
          )
        : noticeLines(item, opts.expandAll === true, Math.floor(opts.width ?? DEFAULT_WIDTH));
    case "command":
      // The `› /cmd` echo (docs/feat/remote-access-ra5.md OD2): a prompt row,
      // painted by the same `userLines`, and scrolled like one.
      return userLines(item.text, Math.floor(opts.width ?? DEFAULT_WIDTH));
    case "rate":
      // The turn's speed line (docs/feat/tui-tokens-per-second.md D4): ONE dim row.
      return rateLines(item.text, Math.floor(opts.width ?? DEFAULT_WIDTH));
  }
}

/**
 * Logical lines for the whole transcript: a blank row between items, EXCEPT
 * between two harness lines, which group into one block
 * (`harness-group.joinsPrevious`; docs/feat/harness-notices.md S2.5).
 */
export function transcriptLines(items: readonly ShownItem[], opts: RenderOptions): string[] {
  const out: string[] = [];
  // The last item that DREW rows: an item with none is not a neighbour (it is
  // invisible), so grouping looks past it — and this stays one O(n) pass.
  let prev: ShownItem | undefined;
  for (const item of items) {
    const lines = itemLines(item, opts);
    if (lines.length === 0) {
      continue;
    }
    if (out.length > 0 && !joinsPrevious(prev, item)) {
      out.push("");
    }
    out.push(...lines);
    prev = item;
  }
  return out;
}

/**
 * Fold logical lines to the given display width (ANSI-aware). Every transcript
 * row passes here, so it is also where a TAB byte is kept from reaching the
 * terminal (which would expand it to an 8-column stop and overflow the row).
 */
export function wrapLines(lines: readonly string[], width: number): string[] {
  const w = Math.max(1, Math.floor(width));
  const out: string[] = [];
  for (const line of lines) {
    if (line === "") {
      out.push("");
      continue;
    }
    const text = expandTabs(line);
    if (fitsUnchanged(text, w)) {
      // wrapAnsi would return `text` as is (see `fitsUnchanged`); skip its
      // per-escape regex scan, the bulk of an expanded transcript's layout cost.
      out.push(...carryColor([text]));
      continue;
    }
    const wrapped = wrapAnsi(text, w, { hard: true, trim: false, wordWrap: true });
    out.push(...carryColor(wrapped.split("\n")));
  }
  return out;
}

/**
 * True when `wrapAnsi(text, w, { hard, trim: false, wordWrap })` provably
 * returns `text` unchanged: one line (no `\n` to split, no `\r\n` to rewrite),
 * already NFC-normalised (wrap-ansi normalises first), and no wider than `w`
 * (so no break is inserted, and with no break it appends no SGR close/reopen).
 */
function fitsUnchanged(text: string, w: number): boolean {
  return !/[\r\n]/.test(text) && stringWidth(text) <= w && text.normalize() === text;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI SGR codes
const SGR_CODE = /\x1b\[([0-9;]*)m/g;

/**
 * Make each row of one wrapped line self-contained for truecolour foregrounds.
 * wrap-ansi tracks only single-number SGR codes, so a `38;2;r;g;b` colour that
 * spans a wrap point stays open at the end of its row and is missing on the
 * next. Done on the finished rows, it changes no text and no wrap point: the
 * open colour is re-emitted at the start of each following row and closed
 * (`39`) at the end of each row. Rows without such a colour pass through as is.
 */
export function carryColor(rows: readonly string[]): string[] {
  let open: string | null = null;
  return rows.map((row) => {
    const lead = open ?? "";
    for (const m of row.matchAll(SGR_CODE)) {
      const p = m[1] ?? "";
      if (p.startsWith("38;2;")) {
        open = m[0];
      } else if (p === "39" || p === "0" || p === "") {
        open = null;
      }
    }
    return lead === "" && open === null ? row : `${lead}${row}${open === null ? "" : "\x1b[39m"}`;
  });
}

// --- per-item layout cache -------------------------------------------------
// Laying out the whole transcript every frame (markdown parse + word-diff +
// ANSI wrap over every item) made per-frame cost grow with conversation
// length, so once a turn's render cost crossed the frame budget the single JS
// thread saturated — input (scroll, Ctrl+O), the spinner timer and the
// permission-dialog teardown all starved behind it.
//
// The fix keys a layout on the item's object identity. `state.ts` rebuilds the
// one changing item as a fresh object on each event (a text delta replaces the
// tail assistant item; a tool update replaces that tool) while every finished
// item keeps its identity. So a WeakMap gives a hit for every settled item and
// recomputes only the streaming tail — O(1) per frame instead of O(transcript).
// Width / expand / collapse options are part of the key: a resize or Ctrl+O
// legitimately re-lays-out everything (once), which is unavoidable.
//
// Two slots per item — collapsed and expanded — plus a third for a call whose
// command alone is expanded (a left click, docs/feat/tui-tool-expand.md): that
// view differs from BOTH (the command block is there, the body is still the
// collapsed preview). Ctrl+O (`expandAll`) wins over the per-call set and uses
// the `expanded` slot, so a call clicked before Ctrl+O comes straight back from
// `command` when Ctrl+O is turned off again. A width / threshold / preview
// change invalidates all three (a fresh entry holds only the view just built).
//
// The blink glyph is NOT part of the cache: a row is always wrapped with the ON
// glyph `●` and the OFF phase swaps in the SAME character under the SGR conceal
// attribute (`fix/tui-blink-off-width`), so a phase tick changes one equal-width
// glyph in row 0 of an already-cached layout and re-wraps nothing at all
// (docs/feat/tui-tool-blink.md, finding 1). Swapping before/inside the wrap was
// the round-1 bug: the OFF glyph was 1 column, so the row wrapped differently
// and the transcript jumped a row at 1 Hz. Counting spaces is wrong wherever a
// terminal draws the bullet narrower than `string-width` says — the same
// character is width-identical by construction, so the row cannot move in ANY
// terminal.
// The same property is what lets a CLICKED call keep blinking
// (docs/feat/tui-tool-expand.md point 7): the command block is below row 0, so
// it is untouched by the swap.
interface RowCacheEntry {
  readonly width: number;
  readonly threshold: number;
  readonly preview: number;
  /** The scene path a `scene3d` row was drawn with (`sceneSaved`), when any. */
  readonly scenePath?: string;
  collapsed?: readonly string[];
  expanded?: readonly string[];
  command?: readonly string[];
}
const rowCache = new WeakMap<ShownItem, RowCacheEntry>();

// --- links (docs/feat/tui-clickable-links.md) -------------------------------

/**
 * The link spans of a wrapped row array, keyed by that array — so they live and
 * die with the cached rows (a resize or Ctrl+O is a new array, new spans). An
 * array with no entry has no link.
 */
const linkCache = new WeakMap<readonly string[], readonly LinkSpan[]>();
const NO_LINKS: readonly LinkSpan[] = [];
const NO_URLS: ReadonlySet<string> = new Set();

/** A derived array of equal cell geometry (blink) has its source's links. */
function inheritLinks(from: readonly string[], to: readonly string[]): void {
  const links = linkCache.get(from);
  if (links) {
    linkCache.set(to, links);
  }
}

/**
 * `wrapLines(lines, width)` (which is per line already), plus each line's links:
 * recorded in `linkCache` and underlined on the finished rows, after the wrap,
 * so no wrap point can move. Rows below `skipRows` are controls: no link.
 */
function wrapLinkedLines(
  lines: readonly string[],
  width: number,
  allowed: ReadonlySet<string>,
  skipRows: number,
  ownCodes: boolean,
): readonly string[] {
  const out: string[] = [];
  const spans: LinkSpan[] = [];
  for (const line of lines) {
    const rows = wrapLines([line], width);
    const first = out.length;
    const found = linkRows(line, rows, allowed, first, skipRows, ownCodes);
    spans.push(...found);
    out.push(
      ...(found.length === 0
        ? rows
        : rows.map((row, i) =>
            underlineRow(
              row,
              found.filter((s) => s.row === first + i),
            ),
          )),
    );
  }
  if (spans.length > 0) {
    linkCache.set(out, spans);
  }
  return out;
}

/**
 * The OFF-phase variant of an already-wrapped row array, memoised on that array
 * (which is itself cached per item + width + slot). A tick therefore allocates
 * nothing after its first visit and the ON layout is never thrown away.
 */
const offPhaseCache = new WeakMap<readonly string[], readonly string[]>();

/** The same rows with the leading bullet concealed for the OFF phase. */
function offPhaseRows(rows: readonly string[]): readonly string[] {
  const hit = offPhaseCache.get(rows);
  if (hit) {
    return hit;
  }
  const [first = "", ...rest] = rows;
  // The FIRST bullet of row 0 is the call's glyph: `toolLines` opens the header
  // with it.
  // Replacing only that one keeps the SGR codes around it and the rest of the
  // row (label, subtitle, duration) byte-identical — the conceal closes at
  // `ESC[28m` immediately after the glyph, so nothing else on the row is hidden.
  const swapped = [first.replace(BULLET, hiddenBullet()), ...rest];
  inheritLinks(rows, swapped);
  offPhaseCache.set(rows, swapped);
  return swapped;
}

/** This item's final wrapped rows, memoised on its identity + layout options. */
function itemRows(item: ShownItem, opts: RenderOptions): readonly string[] {
  const width = Math.max(1, Math.floor(opts.width ?? DEFAULT_WIDTH));
  const expand = opts.expandAll;
  const threshold = opts.collapseThreshold ?? DEFAULT_THRESHOLD;
  const preview = opts.previewLines ?? DEFAULT_PREVIEW;
  // Only `tool` items collapse, so only their layout depends on
  // expand/threshold/preview/expandedIds; every other kind is a function of
  // width alone (always the `collapsed` slot) — except a notice with a BODY
  // (a sub-agent's report), whose body shows only when expanded.
  // (docs/feat/subagent-ledger-log.md) — and a fired scheduled wake, whose
  // prompt lines show only when expanded (docs/feat/scheduled-fire-row.md).
  const expandMatters =
    item.kind === "tool" ||
    (item.kind === "notice" && item.body !== undefined) ||
    (item.kind === "user" && isFiredWake(item.text, item.schedule));
  const slot: "collapsed" | "expanded" | "command" = !expandMatters
    ? "collapsed"
    : expand
      ? "expanded"
      : item.kind === "tool" && isExpanded(opts.expandedIds ?? [], item.id)
        ? "command"
        : "collapsed";
  let entry = rowCache.get(item);
  const scenePath = item.kind === "tool" ? opts.sceneSaved?.get(item.id) : undefined;
  if (
    entry &&
    entry.width === width &&
    entry.scenePath === scenePath &&
    (!(expandMatters || item.kind === "group") ||
      (entry.threshold === threshold && entry.preview === preview))
  ) {
    const hit = entry[slot];
    if (hit) {
      return withPhase(item, hit, opts);
    }
  } else {
    entry = { width, threshold, preview, ...(scenePath === undefined ? {} : { scenePath }) };
    rowCache.set(item, entry);
  }
  const lines = itemLines(item, opts);
  const allowed = item.kind === "group" ? NO_URLS : linkableUrls(item, lines);
  const rows = wrapLinkedLines(
    lines,
    width,
    allowed,
    item.kind === "tool" ? toggleRowsOf(item, opts) : 0,
    allowed.size > 0 && carriesCodes(item),
  );
  entry[slot] = rows;
  return withPhase(item, rows, opts);
}

/**
 * The cached ON layout, or its concealed OFF twin while a running call is in
 * the OFF half of the shared cycle. Only a RUNNING tool is ever affected: a
 * settled call's `toolBullet` is `●` at every phase, so its rows are returned
 * as the very same array (the cache-hit identity the tests pin).
 */
function withPhase(
  item: ShownItem,
  rows: readonly string[],
  opts: RenderOptions,
): readonly string[] {
  // A group blinks while it shows a running CURRENT step (open, collapsed).
  const blinks =
    item.kind === "tool"
      ? item.status === "running"
      : item.kind === "group" && item.open && !item.expanded && item.current.status === "running";
  if (!blinks) {
    return rows;
  }
  return blinkOn(opts.blinkPhase ?? 0) ? rows : offPhaseRows(rows);
}

/** One laid-out item: its final wrapped rows and the global index of its first row. */
export interface LaidItem {
  readonly rows: readonly string[];
  readonly start: number;
  /**
   * The `DisplayItem.id` this item was laid out for (`""` for the kinds that
   * have none). It carries the tool-call id into the hit-test, so "which call is
   * under this row" needs no second index that a cache hit could leave stale
   * (`tool-hit.ts: toolCallAt`).
   */
  readonly id: string;
  /**
   * Whether a blank separator row sits just above this item's first row. An
   * item that JOINS its predecessor (two harness lines, `harness-group.ts`) has
   * none, so `sliceLaid` must not assume `start - 1` is one.
   */
  readonly gap: boolean;
  /**
   * How many rows from `start` toggle the call on a click: 1 (the header) for
   * every tool but a `shell`, whose `$` rows count too (`tool-hit.ts`).
   */
  readonly toggleRows: number;
  /** The clickable URL cells of `rows` (`tool-hit.ts: linkAtViewport`). */
  readonly links: readonly LinkSpan[];
}

/**
 * A positional index of the whole transcript: each non-empty item's cached rows
 * plus its global start offset (with one blank separator row between items),
 * and the grand `total` row count.
 *
 * This is the cheap half of the layout: it walks every item but only does O(1)
 * cache lookups (`itemRows`) and offset arithmetic — it never materialises the
 * full row array. Callers take `total` for scroll maths and `sliceLaid` only the
 * visible window, so per-frame cost is O(items + viewport), not O(transcript).
 * The whole array is built (via `transcriptRows`) only when something genuinely
 * needs it — e.g. extracting a text selection on mouse-release.
 */
export interface TranscriptLayout {
  readonly laid: readonly LaidItem[];
  readonly total: number;
}

export function layoutTranscript(
  items: readonly ShownItem[],
  opts: RenderOptions,
): TranscriptLayout {
  const laid: LaidItem[] = [];
  let cursor = 0;
  // The last item that DREW rows — the same neighbour rule `transcriptLines`
  // uses (`harness-group.ts`), because the two must agree row for row (a parity
  // test pins it): the scroll/selection maths reads THIS layout.
  let prev: ShownItem | undefined;
  for (const item of items) {
    const rows = itemRows(item, opts);
    if (rows.length === 0) {
      continue;
    }
    const gap = laid.length > 0 && !joinsPrevious(prev, item);
    if (gap) {
      cursor += 1; // blank separator row between items (matches transcriptLines)
    }
    laid.push({
      rows,
      start: cursor,
      id: item.kind === "tool" || item.kind === "group" ? item.id : "",
      gap,
      toggleRows:
        item.kind === "tool"
          ? toggleRowsOf(item, opts)
          : item.kind === "group" && item.open && !item.expanded
            ? toggleRowsOf(item.current, collapsedOpts(opts))
            : 1,
      links: linkCache.get(rows) ?? NO_LINKS,
    });
    cursor += rows.length;
    prev = item;
  }
  return { laid, total: cursor };
}

/**
 * Materialise rows `[start, end)` of a laid-out transcript, in global order and
 * including the blank separator rows. Equivalent to
 * `transcriptRows(items, opts).slice(start, end)` but it copies only the rows
 * the window actually covers.
 */
export function sliceLaid(laid: readonly LaidItem[], start: number, end: number): string[] {
  const out: string[] = [];
  for (const { rows, start: s, gap } of laid) {
    if (gap) {
      const sep = s - 1; // the separator row sits just above this item
      if (sep >= start && sep < end) {
        out.push("");
      }
    }
    const from = Math.max(start, s);
    const to = Math.min(end, s + rows.length);
    for (let r = from; r < to; r++) {
      const row = rows[r - s];
      if (row !== undefined) {
        out.push(row);
      }
    }
  }
  return out;
}

/**
 * Warm the per-item row cache for items `[from, …)` at `opts`, processing at
 * least one item and then stopping once ~`budgetMs` has elapsed. Returns the
 * index to resume from (`=== items.length` when the whole transcript is warm).
 *
 * Pure apart from the module cache it populates. The resize path drives this off
 * the render thread (time-budgeted chunks) so the width change's O(transcript)
 * re-wrap never blocks a frame; once warm, the committing render is all hits.
 */
export function warmRowsChunk(
  items: readonly ShownItem[],
  opts: RenderOptions,
  from: number,
  budgetMs: number,
): number {
  const start = performance.now();
  let i = Math.max(0, from);
  while (i < items.length) {
    const item = items[i];
    if (item !== undefined) {
      itemRows(item, opts);
    }
    i += 1;
    if (performance.now() - start >= budgetMs) {
      break;
    }
  }
  return i;
}

/**
 * The whole transcript as final, width-wrapped rows — the layout the selection
 * reads on mouse-release. Equivalent to
 * `wrapLines(transcriptLines(items, opts), opts.width)` but memoised per item,
 * so a running turn re-lays-out only the one item that changed. The hot render
 * path uses `layoutTranscript` + `sliceLaid` instead of building this in full.
 */
export function transcriptRows(items: readonly DisplayItem[], opts: RenderOptions): string[] {
  const { laid, total } = layoutTranscript(items, opts);
  return sliceLaid(laid, 0, total);
}
