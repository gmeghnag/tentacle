/**
 * What the browser says about a pending ask's options (docs/feat/generic-ask-web.md):
 * READ-ONLY. The layout (labels, risk sentence, the «needs a newer tentacle»
 * note) is the phone's own pure `askLayout`, so the two cannot drift; nothing
 * here is a control, and the browser never answers (web-allowlist). Pure.
 */
import type { AskView } from "@tentacle/core";
import { askLayout } from "../../mobile/src/ask-options.ts";

export interface WebAskView {
  /** Option labels, capsules then menu, in the layout's order (plain text). */
  readonly choices: readonly string[];
  /** Danger options: only ever drawn as danger, with the daemon's risk sentence. */
  readonly danger: readonly { readonly label: string; readonly risk: string }[];
  readonly note: string | null;
  readonly nothingDrawable: boolean;
}

export function webAskView(ask: AskView | undefined): WebAskView | null {
  if (ask === undefined) return null;
  const layout = askLayout(ask, { leaseField: false });
  return {
    choices: [...layout.capsules, ...layout.menu].map((o) => o.label),
    danger: layout.danger.map((d) => ({ label: d.label, risk: d.risk })),
    note: layout.undrawnNote,
    nothingDrawable: layout.nothingDrawable,
  };
}
