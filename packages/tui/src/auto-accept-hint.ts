/**
 * The right slot's auto-accept indicator (the owner's rule: nothing displaces
 * it), with ONE addition — feat/desktop-auto-accept D7: when this client's
 * daemon controls the person's own desktop, the session's auto-accept now also
 * LENDS that desktop for its own turns, and the person must be told.
 *
 * PURE, and the component only paints what this returns (§7): the StatusBar has
 * one right slot, and the decision (on/off, and whether to name the desktop) is
 * worth testing on its own.
 */
export function autoAcceptHint(facts: {
  readonly on: boolean;
  readonly desktop?: boolean;
}): string {
  if (!facts.on) {
    return "auto-accept off (shift+tab)";
  }
  return facts.desktop === true ? "auto-accept on (+desktop)" : "auto-accept on";
}
