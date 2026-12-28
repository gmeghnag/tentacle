/**
 * The composer's focus flag (docs/feat/mobile-composer-pill-open.md). Pure and
 * React-free (AGENTS §7); `ui/Composer.tsx` only dispatches the events.
 */
export interface ComposerFocus {
  readonly key: number;
  readonly focused: boolean;
  readonly pressing: boolean;
  readonly blurPending: boolean;
}

export type ComposerFocusEvent = "focus" | "blur" | "pressIn" | "pressOut";

export function composerFocusInitial(key: number): ComposerFocus {
  return { key, focused: false, pressing: false, blurPending: false };
}

/**
 * `blur` while `pressing` (the model pill is under the finger) is HELD: the shape
 * stays open until the press ends, so the pill is never unmounted before its
 * `onPress`. `focus` clears both a pending blur and a press that never reported
 * its end; `pressOut` is idempotent. An event for another `fieldKey` first resets
 * the state (a send remounts the input and the old one never fires `onBlur`).
 */
export function composerFocusReduce(
  state: ComposerFocus,
  event: ComposerFocusEvent,
  fieldKey: number,
): ComposerFocus {
  const from = state.key === fieldKey ? state : composerFocusInitial(fieldKey);
  switch (event) {
    case "focus":
      return { key: fieldKey, focused: true, pressing: false, blurPending: false };
    case "blur":
      return from.pressing
        ? { ...from, blurPending: true }
        : { ...from, focused: false, blurPending: false };
    case "pressIn":
      return { ...from, pressing: true };
    case "pressOut":
      return from.blurPending
        ? { ...from, focused: false, pressing: false, blurPending: false }
        : { ...from, pressing: false };
  }
}

export function composerFocused(state: ComposerFocus, fieldKey: number): boolean {
  return state.key === fieldKey && state.focused;
}

/** The layout animation runs only when the focus the shape sees really changes. */
export function focusShouldAnimate(
  prev: ComposerFocus,
  next: ComposerFocus,
  fieldKey: number,
): boolean {
  return composerFocused(prev, fieldKey) !== composerFocused(next, fieldKey);
}
