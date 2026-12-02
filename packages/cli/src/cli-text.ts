/**
 * Tiny CLI text helpers. A LEAF module (no imports): `setup-status-view.ts` is
 * reachable from `worker.ts` (browser-status → browser-install), and taking
 * these from `kept.ts` / `workspace-mount.ts` left the worker never answering.
 */

/** `[y/N]`: only an explicit yes. */
export const isYes = (answer: string): boolean => /^(y|yes)$/i.test(answer.trim());

/** Pad every column but the last to its widest cell (the first line sets the count). */
export function padColumns(lines: readonly (readonly string[])[]): string[] {
  const widths = (lines[0] ?? []).map((_, i) =>
    Math.max(...lines.map((line) => (line[i] ?? "").length)),
  );
  return lines.map((line) =>
    line
      .map((cell, i) => (i === line.length - 1 ? cell : cell.padEnd((widths[i] ?? 0) + 3)))
      .join("")
      .trimEnd(),
  );
}
