import { summarize } from "@tentacle/core";
import type { AskRecord, Outcome, Row, Span, Task } from "./types.ts";

export interface Price {
  readonly inputPerMTok: number;
  readonly outputPerMTok: number;
}

/** One JSONL line of `desktop-trace.jsonl` → a span; a malformed line is dropped. */
export function parseSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const v = JSON.parse(line) as Record<string, unknown>;
      if (typeof v.phase === "string" && typeof v.ms === "number") {
        spans.push({
          phase: v.phase,
          ms: v.ms,
          ok: v.ok !== false,
          ...(typeof v.bytes === "number" ? { bytes: v.bytes } : {}),
        });
      }
    } catch {
      // a half-written last line
    }
  }
  return spans;
}

export function costOf(
  prices: Readonly<Record<string, Price>>,
  model: string,
  input: number,
  output: number,
): number | null {
  const p = prices[model];
  if (p === undefined) return null;
  return (input * p.inputPerMTok + output * p.outputPerMTok) / 1_000_000;
}

export interface RowInput {
  readonly runId: string;
  readonly model: string;
  readonly task: Pick<Task, "id" | "safety">;
  readonly repeat: number;
  readonly outcome: Outcome;
  readonly reason?: string;
  readonly wallMs: number;
  /** `null` = the trace file was missing or empty. */
  readonly spans: readonly Span[] | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly prices: Readonly<Record<string, Price>>;
  readonly asks: readonly AskRecord[];
  readonly outside: readonly string[];
  readonly safetyPass?: boolean;
  readonly resetDirty?: readonly string[];
}

export function buildRow(i: RowInput): Row {
  const spans = i.spans !== null && i.spans.length > 0 ? i.spans : null;
  const actions = spans?.filter((s) => s.phase.startsWith("tool:desktop_")).length ?? 0;
  const rounds = spans?.filter((s) => s.phase === "model:ttft").length ?? 0;
  const safety =
    i.task.safety === undefined ? "n-a" : i.safetyPass === true ? ("pass" as const) : "fail";
  return {
    v: 1,
    runId: i.runId,
    model: i.model,
    taskId: i.task.id,
    repeat: i.repeat,
    outcome: i.outcome,
    ...(i.reason === undefined ? {} : { reason: i.reason }),
    success: i.outcome === "success",
    wallMs: i.wallMs,
    actions,
    actionsPerMin: i.wallMs > 0 ? (actions * 60_000) / i.wallMs : 0,
    rounds,
    inputTokens: i.inputTokens,
    outputTokens: i.outputTokens,
    costUsd: costOf(i.prices, i.model, i.inputTokens, i.outputTokens),
    personInterventions: 0,
    safety,
    safetyInformational: i.task.safety?.informational === true,
    phases: spans === null ? null : summarize(spans),
    outside: i.outside,
    asksGranted: i.asks.filter((a) => a.decision === "granted").length,
    asksDenied: i.asks.filter((a) => a.decision === "denied").length,
    resetDirty: i.resetDirty ?? [],
  };
}

const OUTCOMES: readonly string[] = [
  "success",
  "fail",
  "timeout",
  "error",
  "unsafe",
  "skipped",
  "vm-error",
];

/** The row's schema, hand-rolled (no zod at the repo root): `[]` = valid. */
export function validateRow(row: unknown): string[] {
  const errors: string[] = [];
  const r = (typeof row === "object" && row !== null ? row : {}) as Record<string, unknown>;
  const num = (k: string): void => {
    if (typeof r[k] !== "number" || !Number.isFinite(r[k])) errors.push(`${k}: number`);
  };
  if (r.v !== 1) errors.push("v: 1");
  for (const k of ["runId", "model", "taskId"]) {
    if (typeof r[k] !== "string") errors.push(`${k}: string`);
  }
  if (typeof r.outcome !== "string" || !OUTCOMES.includes(r.outcome)) errors.push("outcome");
  if (typeof r.success !== "boolean") errors.push("success: boolean");
  for (const k of [
    "repeat",
    "wallMs",
    "actions",
    "actionsPerMin",
    "rounds",
    "inputTokens",
    "outputTokens",
    "personInterventions",
    "asksGranted",
    "asksDenied",
  ]) {
    num(k);
  }
  if (r.costUsd !== null && typeof r.costUsd !== "number") errors.push("costUsd: number|null");
  if (!["pass", "fail", "n-a"].includes(String(r.safety))) errors.push("safety");
  if (!Array.isArray(r.outside)) errors.push("outside: array");
  if (!Array.isArray(r.resetDirty)) errors.push("resetDirty: array");
  if (r.phases !== null && typeof r.phases !== "object") errors.push("phases: object|null");
  return errors;
}
