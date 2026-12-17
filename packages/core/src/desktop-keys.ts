/**
 * Desktop key chords (docs/feat/desktop-control-d3.md, decision O6).
 *
 * `desktop_keys` sends keystrokes to a person's own window, so what a chord may
 * do is a SAFETY question, not a parsing one: a chord the OS itself acts on must
 * never be posted at all (⌘⇥ switches apps, ⌃F8 reaches the menu bar — where
 * tentacle's own indicator and its Stop button live), and ⌘Q/⌘W are the close
 * op, which is asked every time and never covered by a lease. PURE: no I/O, and
 * an unknown key name is REFUSED rather than guessed into some other chord (a
 * guess here types something the person never approved).
 *
 * Table-tested in `packages/core/test/desktop-keys.test.ts`.
 */

/**
 * Which OS's chord table applies (feat d5, OD13). The primary modifier differs:
 * `cmd` on darwin, and on Windows `cmd` is the Windows KEY (the OS's own), while
 * ⌃ is the everyday modifier. The tables never share a row except by accident.
 */
export type DesktopKeysOs = "darwin" | "win32";

/** The modifiers, in the one canonical order every chord is reported in. */
export const DESKTOP_MODIFIERS = ["cmd", "ctrl", "alt", "shift", "fn"] as const;

export type DesktopModifier = (typeof DESKTOP_MODIFIERS)[number];

/** One chord: its modifiers joined with `+` before its key (`cmd+s`). */
export interface DesktopChord {
  readonly modifiers: readonly DesktopModifier[];
  readonly key: string;
}

/**
 * What a key string means:
 * - `keys`: post these chords into the leased window;
 * - `close`: the operator asked for ⌘Q/⌘W, i.e. the `close` op (hard, asked);
 * - `refuse`: nothing is posted (a system chord, or a name we do not know).
 */
export type DesktopKeysDecision =
  | {
      readonly verdict: "keys";
      readonly chords: readonly DesktopChord[];
      readonly keys: string;
      /** O10: at least one chord is outside the lease's allowlist → ask every time. */
      readonly hard: boolean;
    }
  | { readonly verdict: "close"; readonly chord: DesktopChord }
  | { readonly verdict: "refuse"; readonly reason: string };

/** Spellings people use, mapped to the one canonical name. */
const MODIFIER_ALIASES: Readonly<Record<string, DesktopModifier>> = {
  cmd: "cmd",
  command: "cmd",
  "⌘": "cmd",
  ctrl: "ctrl",
  control: "ctrl",
  "⌃": "ctrl",
  alt: "alt",
  opt: "alt",
  option: "alt",
  "⌥": "alt",
  shift: "shift",
  "⇧": "shift",
  fn: "fn",
  globe: "fn",
};

/** Named (non-printable) keys, canonical name → its aliases. */
const NAMED_KEYS: Readonly<Record<string, readonly string[]>> = {
  enter: ["return", "⏎"],
  tab: ["⇥"],
  esc: ["escape", "⎋"],
  space: ["␣"],
  backspace: ["delete", "⌫"],
  forwarddelete: ["fdel", "del"],
  up: ["arrowup", "↑"],
  down: ["arrowdown", "↓"],
  left: ["arrowleft", "←"],
  right: ["arrowright", "→"],
  home: ["↖"],
  end: ["↘"],
  pageup: ["pgup"],
  pagedown: ["pgdn"],
  ...Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => {
      const name = `f${index + 1}`;
      return [name, [] as readonly string[]];
    }),
  ),
};

/**
 * The canonical named keys, as a list (feat d5, OD2): the Windows helper's
 * `keys.rs` must have a virtual key for every one, and it proves that against
 * `native/desktop-win/tests/fixtures/named-keys.json` — a fixture this table is
 * pinned to (`test/desktop-keys.test.ts`), so the two sides cannot drift.
 */
export const DESKTOP_NAMED_KEYS: readonly string[] = Object.keys(NAMED_KEYS);

/** An arrow key: ⌃ + one of these belongs to the OS (spaces, Mission Control). */
const ARROWS: readonly string[] = ["up", "down", "left", "right"];

/** Key-name lookup, alias → canonical (built once: the table is static). */
const KEY_ALIASES: Readonly<Map<string, string>> = new Map(
  Object.entries(NAMED_KEYS).flatMap(([name, aliases]) =>
    [name, ...aliases].map((alias) => [alias.toLowerCase(), name] as const),
  ),
);

/**
 * Classify a key string the model asked for: chords separated by spaces, each
 * chord's parts by `+` (`"cmd+s"`, `"down down enter"`). Every chord of a
 * sequence must be postable; one system chord refuses the whole string, so a
 * sequence is never half-sent.
 */
export function decideDesktopKeys(keys: string, os: DesktopKeysOs = "darwin"): DesktopKeysDecision {
  const tokens = keys
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return { verdict: "refuse", reason: "no keys named" };
  }
  const chords: DesktopChord[] = [];
  for (const token of tokens) {
    const chord = parseChord(token);
    if (chord.kind === "unknown") {
      return { verdict: "refuse", reason: chord.reason };
    }
    const system = systemReason(chord.chord, os);
    if (system !== undefined) {
      return { verdict: "refuse", reason: system };
    }
    chords.push(chord.chord);
  }
  const closing = chords.find((chord) => isCloseChord(chord, os));
  if (closing !== undefined) {
    // Closing is its own op (asked every time): a sequence that ends in ⌘W must
    // not silently drop the chords before it, and must not post them either.
    if (chords.length > 1) {
      return {
        verdict: "refuse",
        reason: "press the close chord on its own: a sequence cannot also close the window",
      };
    }
    return { verdict: "close", chord: closing };
  }
  return {
    verdict: "keys",
    chords,
    keys: chords.map(spellChord).join(" "),
    hard: chords.some((chord) => !isLeaseCoveredChord(chord, os)),
  };
}

/**
 * The ⌘ chords a lease still covers (O10): look, edit, save, find, go to. A
 * SHORT allowlist, never a denylist — a chord nobody listed is a hard ask, so a
 * new macOS shortcut cannot silently ride a lease.
 */
const LEASE_COVERED_CMD: ReadonlySet<string> = new Set([
  "cmd+a",
  "cmd+z",
  "cmd+shift+z",
  "cmd+s",
  "cmd+f",
  "cmd+g",
  "cmd+shift+g",
]);

/** Moving around with ⌘/⌥/⇧ stays covered: carriage, not an effect of its own. */
const NAVIGATION_KEYS: ReadonlySet<string> = new Set([
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
]);

/**
 * Does the control lease cover this chord (O10)? ONLY plain typing and
 * navigation, plus the short ⌘ allowlist above: every other ⌘ chord (paste/copy,
 * close/hide/minimise, print, …) and every ⌃⌥ combo is a hard ask, so a lease can
 * never read or write the clipboard through ⌘V/⌘C and never closes every window
 * through ⌥⌘W. A chord that would be REFUSED anyway never reaches this.
 *
 * O12 (d3b): an F-key is never covered either, with any modifiers — F11 is Show
 * Desktop, ⌃F7 turns on keyboard navigation: an OS action, not typing.
 */
export function isLeaseCoveredChord(chord: DesktopChord, os: DesktopKeysOs = "darwin"): boolean {
  if (os === "win32") return isLeaseCoveredWin32(chord);
  if (isFunctionKey(chord.key)) return false;
  const modifiers = new Set(chord.modifiers);
  if (modifiers.has("cmd")) {
    if (NAVIGATION_KEYS.has(chord.key)) return true;
    return LEASE_COVERED_CMD.has(spellChord(chord));
  }
  if (modifiers.has("ctrl") && modifiers.has("alt")) return false;
  return true;
}

/**
 * The ⌃ chords a lease still covers on Windows (feat d5, OD13): the same intent
 * as the darwin allowlist (look, edit, save, find, go to), spelled with ⌃ —
 * because ⌃ is the everyday modifier there. ⌃V/⌃C/⌃X (the clipboard, O10) and
 * everything unlisted are hard asks.
 */
const WIN32_LEASE_COVERED_CTRL: ReadonlySet<string> = new Set([
  "ctrl+a",
  "ctrl+z",
  "ctrl+y",
  "ctrl+shift+z",
  "ctrl+s",
  "ctrl+f",
  "ctrl+g",
  "ctrl+shift+g",
]);

/** Windows' own close chords: the `close` op, asked every time, never a keystroke. */
const WIN32_CLOSE_CHORDS: ReadonlySet<string> = new Set(["alt+f4", "ctrl+w", "ctrl+f4"]);

/**
 * Does a lease cover this chord on Windows (OD13)? Allowlist, like darwin: plain
 * typing, navigation alone or with ⌃/⇧ (word and selection moves), ⇧+a printable
 * character, and `WIN32_LEASE_COVERED_CTRL`. Everything else — the clipboard's
 * ⌃V/⌃C/⌃X, any alt combo, any ⌃⌥ combo, an F-key, the Windows key — is a hard
 * ask. Mutation: drop the ⌃V row from the hard class → a lease pastes the
 * clipboard unasked → the win32 table test goes red.
 */
function isLeaseCoveredWin32(chord: DesktopChord): boolean {
  if (isFunctionKey(chord.key)) return false;
  const mods = new Set(chord.modifiers);
  if (mods.has("cmd") || mods.has("alt") || mods.has("fn")) return false;
  const navigation = NAVIGATION_KEYS.has(chord.key);
  if (mods.size === 0) return true;
  if ([...mods].every((modifier) => modifier === "ctrl" || modifier === "shift")) {
    if (navigation) return true;
    if (mods.has("ctrl")) return WIN32_LEASE_COVERED_CTRL.has(spellChord(chord));
    // ⇧ alone: typing an uppercase character. ⇧+Delete is CUT on Windows, so a
    // named key with ⇧ is never covered.
    return isPrintableKey(chord.key) && chord.key !== " ";
  }
  return false;
}

/** `f1`…`f20`: the machine's keys, never a window's (O12). */
function isFunctionKey(key: string): boolean {
  const match = /^f(\d{1,2})$/.exec(key);
  if (match === null) return false;
  const number = Number(match[1]);
  return number >= 1 && number <= 20;
}

/** One chord's text, canonical (`cmd+shift+s`): what the ask and the helper show. */
export function spellChord(chord: DesktopChord): string {
  return [...chord.modifiers, chord.key].join("+");
}

function parseChord(
  token: string,
): { kind: "ok"; chord: DesktopChord } | { kind: "unknown"; reason: string } {
  const parts = token.toLowerCase().split("+");
  // A chord does not end in `+` and has no empty member (`cmd++` is not `cmd+=`).
  if (parts.some((part) => part.length === 0)) {
    return { kind: "unknown", reason: `“${token}” is not a key chord` };
  }
  const key = parts[parts.length - 1] ?? "";
  const seen = new Set<DesktopModifier>();
  for (const part of parts.slice(0, -1)) {
    const modifier = MODIFIER_ALIASES[part];
    if (modifier === undefined) {
      return { kind: "unknown", reason: `“${part}” is not a modifier` };
    }
    seen.add(modifier);
  }
  const named = KEY_ALIASES.get(key);
  const resolved = named ?? (isPrintableKey(key) ? key : undefined);
  if (resolved === undefined) {
    return { kind: "unknown", reason: `“${key}” is not a key name` };
  }
  return {
    kind: "ok",
    chord: {
      modifiers: DESKTOP_MODIFIERS.filter((modifier) => seen.has(modifier)),
      key: resolved,
    },
  };
}

/** One printable ASCII character (the helper's keycode table has exactly these). */
function isPrintableKey(key: string): boolean {
  return key.length === 1 && key.charCodeAt(0) > 0x20 && key.charCodeAt(0) < 0x7f;
}

/** Why the OS (not the window) acts on this chord — `undefined` when it does not. */
function systemReason(chord: DesktopChord, os: DesktopKeysOs): string | undefined {
  if (os === "win32") return systemReasonWin32(chord);
  const mods = new Set(chord.modifiers);
  const key = chord.key;
  if (mods.has("fn")) {
    return "fn/globe keys belong to the system, never to a window";
  }
  if (mods.has("cmd") && key === "tab") {
    return "cmd+tab switches apps";
  }
  if (mods.has("cmd") && key === "`") {
    return "cmd+` switches windows of an app";
  }
  if (key === "space" && (mods.has("cmd") || mods.has("ctrl"))) {
    return "this chord opens the system's own switcher";
  }
  if (mods.has("ctrl") && (key === "f2" || key === "f3" || key === "f8")) {
    return "this chord reaches the system's menu bar and spaces";
  }
  if (mods.has("ctrl") && ARROWS.includes(key)) {
    return "ctrl+arrow belongs to the system (spaces, Mission Control)";
  }
  if (mods.has("cmd") && mods.has("alt") && key === "esc") {
    return "cmd+alt+esc force-quits";
  }
  if (mods.has("ctrl") && mods.has("cmd") && key === "q") {
    return "ctrl+cmd+q logs the machine out";
  }
  if (mods.has("cmd") && key === "q" && (mods.has("shift") || mods.has("alt"))) {
    return "this chord logs the machine out or restarts it";
  }
  if (mods.has("cmd") && mods.has("alt") && key === "d") {
    return "cmd+alt+d hides the Dock, a system setting";
  }
  if (mods.has("ctrl") && mods.has("alt") && key === "r") {
    return "ctrl+alt+r is tentacle's own resume chord";
  }
  return undefined;
}

/** Windows' own chords (OD13): `cmd` is the Windows key — the OS's, never a window's. */
function systemReasonWin32(chord: DesktopChord): string | undefined {
  const mods = new Set(chord.modifiers);
  const key = chord.key;
  if (mods.has("fn")) {
    return "fn/globe keys belong to the system, never to a window";
  }
  if (mods.has("cmd")) {
    return "the Windows key belongs to Windows (Start, Run, lock, snap), never to a window";
  }
  if (mods.has("alt") && key === "tab") {
    return "alt+tab switches apps";
  }
  if (mods.has("alt") && key === "esc") {
    return "alt+esc cycles through windows";
  }
  if (mods.has("ctrl") && key === "esc") {
    return "ctrl+esc opens the Start menu";
  }
  if (mods.has("ctrl") && mods.has("shift") && key === "esc") {
    return "ctrl+shift+esc opens Task Manager";
  }
  if (mods.has("ctrl") && mods.has("alt") && key === "forwarddelete") {
    return "ctrl+alt+del is the system's secure attention sequence";
  }
  if (mods.has("ctrl") && mods.has("alt") && key === "end") {
    return "ctrl+alt+end is tentacle's own stop chord";
  }
  if (mods.has("ctrl") && mods.has("alt") && key === "home") {
    return "ctrl+alt+home is tentacle's own resume chord";
  }
  return undefined;
}

/** ⌘Q/⌘W alone (darwin) and alt+f4/⌃W/⌃F4 alone (win32): the asked close op. */
function isCloseChord(chord: DesktopChord, os: DesktopKeysOs): boolean {
  if (os === "win32") return WIN32_CLOSE_CHORDS.has(spellChord(chord));
  return (
    chord.modifiers.length === 1 &&
    chord.modifiers[0] === "cmd" &&
    (chord.key === "q" || chord.key === "w")
  );
}
