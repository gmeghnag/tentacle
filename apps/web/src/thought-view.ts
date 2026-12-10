/**
 * The web's line for a reasoning row (docs/fix/web-hide-reasoning.md): the
 * model's reasoning text is never shown, only «∴ Thought · 12 s» like the
 * phone. Pure; reads `ms` only, never `text`.
 */
import { thoughtRowView } from "../../mobile/src/tool-steps.ts";
import type { ReasoningRow } from "../../mobile/src/transcript-rows.ts";

export function reasoningRowView(row: ReasoningRow): {
  readonly label: string;
  readonly a11yLabel: string;
} {
  const v = thoughtRowView({ ms: row.ms });
  return {
    label: v.subtitle === "" ? "∴ Thought" : `∴ Thought ${v.subtitle}`,
    a11yLabel: v.a11yLabel,
  };
}
