/**
 * The code block's Copy button (docs/feat/web-chat-polish.md §2), pure:
 * press → (clipboard) → «Copied» for `COPIED_MS`, or «Couldn't copy» (the
 * phone's wording), then «Copy» again. The confirmation is the WORD and the
 * glyph; colour is incidental (the owner is colour-blind).
 */

export const COPIED_MS = 2000;

export type CopyState =
  | { readonly kind: "idle" }
  | { readonly kind: "busy" }
  | { readonly kind: "copied"; readonly until: number }
  | { readonly kind: "failed"; readonly until: number };

export type CopyEvent =
  | { readonly kind: "press" }
  | { readonly kind: "ok"; readonly now: number }
  | { readonly kind: "fail"; readonly now: number }
  | { readonly kind: "tick"; readonly now: number };

export const COPY_IDLE: CopyState = { kind: "idle" };

export function copyStep(state: CopyState, event: CopyEvent): CopyState {
  switch (event.kind) {
    case "press":
      return { kind: "busy" };
    case "ok":
      return { kind: "copied", until: event.now + COPIED_MS };
    case "fail":
      return { kind: "failed", until: event.now + COPIED_MS };
    case "tick":
      return (state.kind === "copied" || state.kind === "failed") && event.now >= state.until
        ? COPY_IDLE
        : state;
  }
}

export interface CopyButton {
  readonly word: "Copy" | "Copied" | "Couldn't copy";
  readonly glyph: "⧉" | "✓" | "!";
}

export function copyButton(state: CopyState, now: number): CopyButton {
  if (state.kind === "copied" && now < state.until) return { word: "Copied", glyph: "✓" };
  if (state.kind === "failed" && now < state.until) return { word: "Couldn't copy", glyph: "!" };
  return { word: "Copy", glyph: "⧉" };
}
