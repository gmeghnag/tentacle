/**
 * Which inline renderer a tool row is drawn by (docs/feat/visual-api.md V2):
 * ONE pure resolution, so `render-lines.ts` dispatches through one table
 * instead of a hand-kept `if (tool.name === …)` per visual.
 *
 * Resolution is by tool NAME through the core visuals table (V1). A row it does
 * not resolve — MCP, unknown, `present`, a visual this build has no inline
 * renderer for — is the generic tool row, which already shows an attached
 * artifact's card (`artifactBody`): the fallback is never a crash and never an
 * executed byte.
 */
import { inlineVisualOf } from "@tentacle/core";

/** The visuals the TUI draws IN the row's place, from the call's own args. */
export const TUI_INLINE_VISUALS = ["chart", "diagram", "scene3d"] as const;
export type TuiInlineVisual = (typeof TUI_INLINE_VISUALS)[number];

/** The inline renderer for a row, or `undefined` ⇒ the generic tool row. */
export function tuiInlineVisualOf(tool: { readonly name: string }): TuiInlineVisual | undefined {
  return inlineVisualOf(tool.name, TUI_INLINE_VISUALS);
}
