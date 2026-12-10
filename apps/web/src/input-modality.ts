// Last input modality (pure). Chrome shows :focus-visible on a CLICK in a text field, so the neutral
// ring on textareas/inputs is gated on `html[data-input="key"]` (docs/fix/web-no-blue-focus.md).
// Only Tab switches to "key": arrows/Home/End move the caret in a text field and must not draw the ring
// (non-text widgets get :focus-visible from the browser by themselves).
export type Modality = "key" | "pointer";

export function modalityAfter(event: { type: string; key?: string }, current: Modality): Modality {
  if (event.type === "pointerdown") return "pointer";
  if (event.type === "keydown" && event.key === "Tab") return "key";
  return current;
}
