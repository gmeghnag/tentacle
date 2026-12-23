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
 * P4 c: where the person's `desktop.autoAllowApps` lets every ordinary app through, the
 * slot says so at every width; a stop takes the words away with the option.
 *
 * PURE, and the component only paints what this returns (§7): the StatusBar has
 * one right slot, and the decision (on/off, and whether to name the desktop) is
 * worth testing on its own.
 */
import { WHOLE_PC_PAUSED_WHY } from "@tentacle/core";
import { glyphs } from "./glyphs.ts";
import { type GuardAvailability, autoAcceptWords } from "./guard-note.ts";

export interface WholePcHint {
  readonly minutes: number;
  /** Kept, but apps ask again for now, and why. */
  readonly paused?: keyof typeof WHOLE_PC_PAUSED_WHY | undefined;
}

/**
 * The slot's words, the fullest first: the bar paints the first one that fits.
 * More than one = a consent stands, which no width may hide: the last is the
 * least it says (`statusLayoutKeeping`). A consent stands only with auto-accept
 * on, so those words go before any of its own (the slot keeps its `⏵⏵`); then the
 * minutes, then the keys. Paused, why it is paused outlives the keys.
 */
export function autoAcceptHints(facts: {
  readonly on: boolean;
  /** The mode is `guarded`, and how its guard stands (decision-guard D10). */
  readonly guarded?: GuardAvailability | undefined;
  readonly desktop?: boolean;
  readonly wholePc?: WholePcHint | null;
  readonly noAppQuestions?: boolean;
}): readonly [string, ...string[]] {
  if (!facts.on) {
    return ["auto-accept off (shift+tab)"];
  }
  const hints = onHints(facts);
  const guarded = facts.guarded;
  if (guarded === undefined) return hints;
  // `guarded` (decision-guard D10): the same slot, its own words in place of «auto-accept on».
  const base = autoAcceptWords("guarded", guarded);
  return hints.map((words) =>
    words.startsWith(ON) ? `${base}${words.slice(ON.length)}` : words,
  ) as unknown as readonly [string, ...string[]];
}

const ON = "auto-accept on";

function onHints(facts: {
  readonly desktop?: boolean;
  readonly wholePc?: WholePcHint | null;
  readonly noAppQuestions?: boolean;
}): readonly [string, ...string[]] {
  // Wider than a consent, which needs the person at the computer: it is said instead.
  if (facts.noAppQuestions === true) {
    const least = "no app questions";
    return [
      ...(facts.desktop === true ? ([`auto-accept on (+desktop, ${least})`] as const) : []),
      `auto-accept on (${least})`,
      least,
    ] as [string, ...string[]];
  }
  const whole = facts.wholePc ?? null;
  if (whole !== null && whole.minutes > 0) {
    const g = glyphs();
    const stop = `${g.killKeys} stop`;
    if (whole.paused !== undefined) {
      const least = `${g.paused} PC`;
      const why = `${least} paused · ${WHOLE_PC_PAUSED_WHY[whole.paused]}`;
      return [
        `auto-accept on · ${why} · ${stop}`,
        `${why} · ${stop}`,
        why,
        `${least} paused`,
        least,
      ];
    }
    const least = `${g.wholePc} PC`;
    const full = `${least} ${whole.minutes} min · ${stop}`;
    return [`auto-accept on · ${full}`, full, `${least} · ${stop}`, least];
  }
  return [facts.desktop === true ? "auto-accept on (+desktop)" : "auto-accept on"];
}
