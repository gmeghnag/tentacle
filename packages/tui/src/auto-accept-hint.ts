/**
 * The right slot's auto-accept indicator (the owner's rule: nothing displaces
 * it), with ONE addition — feat/desktop-auto-accept D7: when this client's
 * daemon controls the person's own desktop, the session's auto-accept now also
 * LENDS that desktop for its own turns, and the person must be told.
 *
 * feat/desktop-whole-pc D7: while the person's whole-computer consent stands,
 * the suffix says so, with its minutes left, or that it is paused.
 *
 * PURE, and the component only paints what this returns (§7): the StatusBar has
 * one right slot, and the decision (on/off, and whether to name the desktop) is
 * worth testing on its own.
 */
export interface WholePcHint {
  readonly minutes: number;
  /** Kept, but apps ask again for now (nobody at the computer, a remote turn). */
  readonly paused: boolean;
}

export function autoAcceptHint(facts: {
  readonly on: boolean;
  readonly desktop?: boolean;
  readonly wholePc?: WholePcHint | null;
}): string {
  if (!facts.on) {
    return "auto-accept off (shift+tab)";
  }
  const whole = facts.wholePc ?? null;
  if (whole !== null && whole.minutes > 0) {
    const state = whole.paused ? "paused" : `${whole.minutes} min`;
    return `auto-accept on (+whole computer · ${state})`;
  }
  return facts.desktop === true ? "auto-accept on (+desktop)" : "auto-accept on";
}
