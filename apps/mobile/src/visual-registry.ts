/**
 * Which inline view a phone (and web) tool row is drawn by
 * (docs/feat/visual-api.md V2): ONE pure resolution over the core visuals
 * table (V1), so `TranscriptRow` maps a kind to its component instead of a
 * hand-kept `if (row.name === …)` per visual.
 *
 * `undefined` — MCP, unknown, `present`, a visual this build has no inline view
 * for — is the generic tool row, which already shows an attached artifact's
 * card: the fallback is never a crash and never an executed byte. A row the
 * resolved view cannot draw (an error, a spec it cannot re-validate) falls back
 * inside that view, as before.
 */
import { inlineVisualOf } from "@tentacle/core";

/** The visuals the phone draws in the row's place. */
export const PHONE_INLINE_VISUALS = ["chart", "diagram", "scene3d"] as const;
export type PhoneInlineVisual = (typeof PHONE_INLINE_VISUALS)[number];

/** The inline view for a tool row, or `undefined` ⇒ the generic tool row. */
export function phoneInlineVisualOf(row: { readonly name: string }): PhoneInlineVisual | undefined {
  return inlineVisualOf(row.name, PHONE_INLINE_VISUALS);
}
