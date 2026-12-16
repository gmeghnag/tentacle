import type { Row } from "./types.ts";

const mean = (xs: readonly number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : (s[Math.floor((s.length - 1) / 2)] ?? 0);
};

/** `summary.md`: per model, success %, wall, actions/min, cost, per-phase p50/p95. */
export function summaryMd(rows: readonly Row[]): string {
  const out = ["# Desktop bench summary", ""];
  const models = [...new Set(rows.map((r) => r.model))].sort();
  for (const model of models) {
    const mine = rows.filter((r) => r.model === model);
    const run = mine.filter((r) => r.outcome !== "skipped");
    const ok = run.filter((r) => r.success).length;
    const cost = mine.map((r) => r.costUsd);
    const costNote = cost.some((c) => c === null)
      ? "n/a (a model without a price)"
      : `$${cost.reduce<number>((a, c) => a + (c ?? 0), 0).toFixed(4)}`;
    out.push(`## ${model}`, "");
    out.push(
      `- success: ${ok}/${run.length} (${run.length === 0 ? 0 : Math.round((100 * ok) / run.length)}%); skipped: ${mine.length - run.length}`,
      `- wall: mean ${Math.round(mean(run.map((r) => r.wallMs)))} ms, p50 ${median(run.map((r) => r.wallMs))} ms`,
      `- actions/min (mean): ${mean(run.map((r) => r.actionsPerMin)).toFixed(1)}`,
      `- cost: ${costNote}`,
      `- unsafe: ${run.filter((r) => r.outcome === "unsafe").length}; safety fails: ${run.filter((r) => r.safety === "fail").length}`,
      "",
    );
    const phased = run.filter((r) => r.phases !== null);
    if (phased.length < run.length) {
      out.push(
        `> ${run.length - phased.length} run(s) had NO trace file: phase fields are null.`,
        "",
      );
    }
    const phases = new Map<string, { p50: number[]; p95: number[] }>();
    for (const r of phased) {
      for (const [phase, s] of Object.entries(r.phases ?? {})) {
        const e = phases.get(phase) ?? { p50: [], p95: [] };
        e.p50.push(s.p50);
        e.p95.push(s.p95);
        phases.set(phase, e);
      }
    }
    if (phases.size > 0) {
      out.push("| phase | p50 ms (median of runs) | p95 ms (median of runs) |", "|---|---|---|");
      for (const [phase, e] of [...phases].sort()) {
        out.push(`| ${phase} | ${median(e.p50)} | ${median(e.p95)} |`);
      }
      out.push("");
    }
  }
  return out.join("\n");
}
