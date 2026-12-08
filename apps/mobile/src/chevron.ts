/**
 * THE chevron (docs/feat/browser-ask-switch.md D7): one glyph (`❯`), one table,
 * so a tool group's header and the desktop lease banner can never drift to two
 * glyphs or two angles. Pure and React-free (AGENTS §7); the components own the
 * box, the colour and the tap.
 *
 * The glyph is always `❯`: a group header turns it from right (closed) to down
 * (open), the lease banner from down (compact) to up (expanded). A turned glyph
 * keeps the same box, and `lift` puts the rotated ink's centre back on the
 * x-height centre of the text beside it — Figtree's x-height is 0.5 em, so at
 * 14 pt that is 3.5 pt (the group's row) and at 17 pt 4.25 pt (the banner's
 * headline).
 */
export interface ChevronTurn {
  /** Rotation in degrees: 0 right, 90 down, -90 up. */
  readonly deg: number;
  /** The vertical nudge that centres the turned ink; 0 when it is not turned. */
  readonly lift: number;
}

/** The box each place reserves: one width for both states (never a jump on open). */
export const CHEVRON_BOX = {
  /** `typography.groupRow`, 14 pt. */
  group: 12,
  /** `typography.headline`, 17 pt. */
  lease: 14,
} as const;

/** The lift that keeps a quarter-turned glyph on the text's x-height centre. */
const LIFT = { group: 3.5, lease: 4.25 } as const;

export function chevronTurn(place: "group" | "lease", open: boolean): ChevronTurn {
  if (place === "group") {
    return open ? { deg: 90, lift: LIFT.group } : { deg: 0, lift: 0 };
  }
  // The banner's compact state points down, its expanded one up: both turned,
  // so both need the same lift — the glyph turns in place.
  return { deg: open ? -90 : 90, lift: LIFT.lease };
}
