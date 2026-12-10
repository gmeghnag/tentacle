// Last input modality (pure). Chrome shows :focus-visible on a CLICK in a text field, so the neutral
// ring on textareas/inputs is gated on `html[data-input="key"]` (docs/fix/web-no-blue-focus.md).
export type Modality = "key" | "pointer";

const NAV_KEYS = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export function modalityAfter(event: { type: string; key?: string }, current: Modality): Modality {
  if (event.type === "pointerdown") return "pointer";
  if (event.type === "keydown" && event.key !== undefined && NAV_KEYS.has(event.key)) return "key";
  return current;
}
