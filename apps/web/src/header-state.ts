/**
 * The header's turn state in words (docs/feat/web-chat-polish.md §6), pure.
 * The transcript's turn bracket has no start time, so the page stamps when it
 * first sees a turn key (`turnSince`); `turnWords` says what is going on.
 */

export interface TurnStamp {
  readonly key: string;
  readonly at: number;
}

/** The stamp for `turnKey`: kept while the key is the same, new on a new key, null when idle. */
export function turnSince(
  prev: TurnStamp | null,
  turnKey: string | null,
  now: number,
): TurnStamp | null {
  if (turnKey === null) return null;
  return prev !== null && prev.key === turnKey ? prev : { key: turnKey, at: now };
}

function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

/** `Working · 2 min 14 s` · `Waiting for your phone` (a turn runs and an ask waits) · `` (idle). */
/** The link's SHAPE, shown next to its word (never glyph-only): `●` up, `◌` reconnecting, `○` stopped. */
export function linkGlyph(state: "up" | "reconnecting" | "stopped"): string {
  switch (state) {
    case "up":
      return "●";
    case "reconnecting":
      return "◌";
    case "stopped":
      return "○";
  }
}

export function turnWords(input: {
  readonly running: boolean;
  readonly asks: number;
  readonly since: TurnStamp | null;
  readonly now: number;
}): string {
  if (!input.running) return "";
  if (input.asks > 0) return "Waiting for your phone";
  return input.since === null ? "Working" : `Working · ${elapsed(input.now - input.since.at)}`;
}
