/**
 * `tentacle logs --usage`'s deciding (docs/feat/token-usage-log.md): the
 * per-round `usage` entries of a session's log as rows and totals. Pure — no
 * I/O, no clock, no colour — so the arithmetic and the layout are understood
 * and tested here, not inside the command (`logs-cmd.ts` finds the file).
 *
 * An unmeasured value stays ABSENT: a row the provider reported no cache hit
 * for shows `—`, never `0` (a 0 would claim a full miss, a measurement nobody
 * made). Totals sum what exists and say so.
 */
import type { KnownLogEntry } from "@tentacle/protocol";
import { untrustedText } from "./untrusted-text.ts";

/** One model round's spend, as the session log recorded it. */
export interface UsageRow {
  /** 0-based round inside the turn; absent on the forced final report. */
  readonly round?: number;
  /** The no-tools report a spent step budget forces. */
  readonly final?: boolean;
  readonly turnId?: string;
  readonly model?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Absent: the provider did not report the cache split. */
  readonly cachedPromptTokens?: number;
  /** How many messages the request carried (the context it sent). */
  readonly messages?: number;
  /** The entry's own timestamp (display only). */
  readonly ts: number;
  /**
   * Model time: this entry's `ts` minus the nearest earlier anchor entry's (a
   * turn start, a message, a base/replace/truncate or the previous `usage`).
   * Includes the small harness work before the request, and retries. Never
   * below 0; ABSENT when no anchor precedes it.
   */
  readonly modelMs?: number;
}

/** One tool message of the log: which tool, and its own measured run time. */
export interface ToolRow {
  readonly callId: string;
  readonly name: string;
  /** Absent: the message carried no measured time (never 0). */
  readonly durationMs?: number;
}

export interface UsageTotals {
  readonly rounds: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Tokens of prompt served from cache, over the rows that reported it. */
  readonly cachedPromptTokens: number;
  /** How many rows reported a cache split (so a total of 0 is never read as "no hit"). */
  readonly cachedRows: number;
}

export interface ReportTotals extends UsageTotals {
  /** Sum of the rows' model time, over the rows that have one. */
  readonly modelMs: number;
  /** Sum of the tool messages' measured run time. */
  readonly toolMs: number;
}

export interface UsageReport {
  readonly rows: readonly UsageRow[];
  readonly tools: readonly ToolRow[];
  readonly totals: ReportTotals;
}

/** Entry kinds that end the wait for the model: the clock for the next `usage` starts there. */
const ANCHORS: ReadonlySet<string> = new Set([
  "turn_start",
  "base",
  "message",
  "media_message",
  "replace",
  "media_replace",
  "truncate",
  "usage",
]);

/** The `usage` entries of a log, in log order, as rows (everything else is ignored). */
export function usageRows(entries: readonly KnownLogEntry[]): UsageRow[] {
  const rows: UsageRow[] = [];
  let anchor: number | undefined;
  for (const entry of entries) {
    if (entry.type !== "usage") {
      if (ANCHORS.has(entry.type)) {
        anchor = entry.ts;
      }
      continue;
    }
    const modelMs = anchor === undefined ? undefined : Math.max(0, entry.ts - anchor);
    anchor = entry.ts;
    rows.push({
      ...(entry.round !== undefined ? { round: entry.round } : {}),
      ...(entry.final === true ? { final: true } : {}),
      ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
      ...(entry.model !== undefined ? { model: entry.model } : {}),
      promptTokens: entry.promptTokens,
      completionTokens: entry.completionTokens,
      ...(entry.cachedPromptTokens !== undefined
        ? { cachedPromptTokens: entry.cachedPromptTokens }
        : {}),
      ...(entry.messages !== undefined ? { messages: entry.messages } : {}),
      ts: entry.ts,
      ...(modelMs !== undefined ? { modelMs } : {}),
    });
  }
  return rows;
}

/** One row per tool message; the name comes from the assistant message that asked for it. */
export function toolRows(entries: readonly KnownLogEntry[]): ToolRow[] {
  const names = new Map<string, string>();
  const tools: ToolRow[] = [];
  for (const entry of entries) {
    if (entry.type !== "message" && entry.type !== "media_message") {
      continue;
    }
    const m = entry.message;
    if (m.role === "assistant") {
      for (const call of m.toolCalls ?? []) {
        names.set(call.id, call.name);
      }
    } else if (m.role === "tool" && m.toolCallId !== undefined) {
      tools.push({
        callId: m.toolCallId,
        name: names.get(m.toolCallId) ?? "?",
        ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
      });
    }
  }
  return tools;
}

/** The totals over `rows`: what exists is summed, what is absent is counted, never invented. */
export function usageTotals(rows: readonly UsageRow[]): UsageTotals {
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedPromptTokens = 0;
  let cachedRows = 0;
  for (const row of rows) {
    promptTokens += row.promptTokens;
    completionTokens += row.completionTokens;
    if (row.cachedPromptTokens !== undefined) {
      cachedPromptTokens += row.cachedPromptTokens;
      cachedRows += 1;
    }
  }
  return { rounds: rows.length, promptTokens, completionTokens, cachedPromptTokens, cachedRows };
}

/** The report of a log's entries. */
export function usageReport(entries: readonly KnownLogEntry[]): UsageReport {
  const rows = usageRows(entries);
  const tools = toolRows(entries);
  const modelMs = rows.reduce((n, r) => n + (r.modelMs ?? 0), 0);
  const toolMs = tools.reduce((n, t) => n + (t.durationMs ?? 0), 0);
  return { rows, tools, totals: { ...usageTotals(rows), modelMs, toolMs } };
}

/** A row's round label: `r0`, `r1`, … or `final` for the forced report. */
function roundLabel(row: UsageRow): string {
  if (row.final === true) {
    return "final";
  }
  return row.round === undefined ? "?" : `r${row.round}`;
}

/** Right-align `text` in `width` (the table's columns are numbers). */
function right(text: string, width: number): string {
  return text.length >= width ? text : `${" ".repeat(width - text.length)}${text}`;
}

/** Milliseconds as seconds, one decimal. */
function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

/** `tools: shell ×3 12.4s, fs_read ×1 0.0s` — one line, names sanitized; none → no line. */
function toolSummary(tools: readonly ToolRow[]): string[] {
  if (tools.length === 0) {
    return [];
  }
  const byName = new Map<string, { calls: number; ms: number }>();
  for (const t of tools) {
    const name = untrustedText(t.name);
    const cur = byName.get(name) ?? { calls: 0, ms: 0 };
    cur.calls += 1;
    cur.ms += t.durationMs ?? 0;
    byName.set(name, cur);
  }
  const parts = [...byName].map(([n, v]) => `${n} ×${v.calls} ${seconds(v.ms)}s`);
  return [`tools: ${parts.join(", ")}`];
}

/**
 * The plain-text table: one line per round (round, model, messages sent, the
 * three token counts) and a `total` line. No colour and no escapes, so it reads
 * the same piped (`| cat`) as on a terminal. An unmeasured cell is `—`.
 */
export function formatUsage(report: UsageReport): string {
  const { rows, totals } = report;
  if (rows.length === 0) {
    // Nothing to tabulate: the caller says so on stderr (`logs.no_usage`), stdout stays empty.
    return "";
  }
  const cells = rows.map((row) => ({
    round: roundLabel(row),
    model: row.model === undefined ? "—" : untrustedText(row.model),
    messages: row.messages === undefined ? "—" : String(row.messages),
    prompt: String(row.promptTokens),
    completion: String(row.completionTokens),
    cached: row.cachedPromptTokens === undefined ? "—" : String(row.cachedPromptTokens),
    modelS: row.modelMs === undefined ? "—" : seconds(row.modelMs),
  }));
  const header = {
    round: "round",
    model: "model",
    messages: "msgs",
    prompt: "input",
    completion: "output",
    cached: "cached",
    modelS: "model s",
  };
  const widths = {
    round: Math.max(header.round.length, ...cells.map((c) => c.round.length)),
    model: Math.max(header.model.length, ...cells.map((c) => c.model.length)),
    messages: Math.max(header.messages.length, ...cells.map((c) => c.messages.length)),
    prompt: Math.max(header.prompt.length, ...cells.map((c) => c.prompt.length)),
    completion: Math.max(header.completion.length, ...cells.map((c) => c.completion.length)),
    cached: Math.max(header.cached.length, ...cells.map((c) => c.cached.length)),
    modelS: Math.max(header.modelS.length, ...cells.map((c) => c.modelS.length)),
  };
  const line = (c: typeof header): string =>
    [
      right(c.round, widths.round),
      right(c.model, widths.model),
      right(c.messages, widths.messages),
      right(c.prompt, widths.prompt),
      right(c.completion, widths.completion),
      right(c.cached, widths.cached),
      right(c.modelS, widths.modelS),
    ].join("  ");
  const total = {
    round: "total",
    // `—` in every cell the total does not measure: an empty string would
    // collapse the column separators and misalign the row under them.
    model: "—",
    messages: "—",
    prompt: String(totals.promptTokens),
    completion: String(totals.completionTokens),
    cached: totals.cachedRows === 0 ? "—" : String(totals.cachedPromptTokens),
    modelS: rows.some((r) => r.modelMs !== undefined) ? seconds(totals.modelMs) : "—",
  };
  const out = [line(header), ...cells.map(line), line(total), ...toolSummary(report.tools)];
  // The `total` row already says the sums (OD5: no prose line under it).
  return `${out.join("\n")}\n`;
}

/** Sub-agent spend, added to a one-shot's summary when any ran. */
export interface SubagentSpend {
  readonly rounds: number;
  readonly prompt: number;
  readonly completion: number;
}

/**
 * OD5: the ONE usage summary, `k=v` with the keys scripts grep (`rounds=
 * prompt= cached= completion=`), framed by its caller (`Usage · …`). No usage
 * reported: `not reported`, with the wall time all the same.
 */
export function usageSummary(
  t: UsageTotals,
  extra: { readonly wallMs?: number; readonly subagent?: SubagentSpend } = {},
): string {
  const wall = extra.wallMs === undefined ? [] : [`wall=${(extra.wallMs / 1000).toFixed(1)}s`];
  const parts: string[] =
    t.rounds === 0
      ? ["not reported ·", ...wall]
      : [
          `rounds=${t.rounds}`,
          `prompt=${t.promptTokens}`,
          `cached=${t.cachedRows === 0 ? "—" : t.cachedPromptTokens}`,
          `completion=${t.completionTokens}`,
          ...wall,
          ...(t.cachedRows > 0 && t.cachedRows < t.rounds
            ? [`cachedRounds=${t.cachedRows}/${t.rounds}`]
            : []),
        ];
  const sub = extra.subagent;
  if (sub !== undefined && sub.rounds > 0) {
    parts.push(
      `subagentRounds=${sub.rounds}`,
      `subagentPrompt=${sub.prompt}`,
      `subagentCompletion=${sub.completion}`,
    );
  }
  return parts.join(" ").replace(/ ·$/, "");
}
