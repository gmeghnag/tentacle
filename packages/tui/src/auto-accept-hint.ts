/**
 * The right slot's auto-accept indicator (the owner's rule: nothing displaces
 * it), with ONE addition — feat/desktop-auto-accept D7: when this client's
 * daemon controls the person's own desktop, the session's auto-accept now also
 * LENDS that desktop for its own turns, and the person must be told.
 *
 * feat/desktop-whole-pc D7/D9 (the owner's pick, TUI chip A): while the person's
 * whole-computer consent stands, the same slot says so, with its minutes left or
 * that it is paused, and which keys stop it. It takes no row of its own.
 *
 * PURE, and the component only paints what this returns (§7): the StatusBar has
 * one right slot, and the decision (on/off, and whether to name the desktop) is
 * worth testing on its own.
 */
import { glyphs } from "./glyphs.ts";

export interface WholePcHint {
  readonly minutes: number;
  /** Kept, but apps ask again for now (nobody at the computer, a remote turn). */
  readonly paused: boolean;
}

/**
 * The slot's words, the fullest first: the bar paints the first one that fits
 * (a slot that does not fit is not drawn at all, and the consent must never be
 * what hides the auto-accept indicator).
 */
export function autoAcceptHints(facts: {
  readonly on: boolean;
  readonly desktop?: boolean;
  readonly wholePc?: WholePcHint | null;
}): readonly [string, ...string[]] {
  if (!facts.on) {
    return ["auto-accept off (shift+tab)"];
  }
  const whole = facts.wholePc ?? null;
  if (whole !== null && whole.minutes > 0) {
    const g = glyphs();
    const chip = whole.paused ? `${g.paused} PC paused` : `${g.wholePc} PC ${whole.minutes} min`;
    const stated = `auto-accept on · ${chip}`;
    return [`${stated} · ${g.killKeys} stop`, stated, "auto-accept on"];
  }
  return [facts.desktop === true ? "auto-accept on (+desktop)" : "auto-accept on"];
}
