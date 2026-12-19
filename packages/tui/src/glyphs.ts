/**
 * The two non-ASCII markers the UI paints, and WHICH set to paint
 * (docs/fix/windows-tui-keys B).
 *
 * The legacy Windows console (conhost — the "Windows PowerShell" window, in
 * Consolas) has no glyph for `⏵` or `❯`: they came out as tofu boxes. Windows
 * Terminal renders them, and `WT_SESSION` is the variable it sets for the
 * shells it hosts. So: on `win32`, outside Windows Terminal, paint ASCII.
 *
 * This module is the ONLY place either glyph is written (a source scan in
 * `test/glyphs.test.tsx` fails on a new literal): one class, one source, so the
 * next exotic terminal is one table row, not eight edits.
 *
 * The selection is a PURE function of a host (`glyphSet`) — the process is read
 * in exactly one place (`glyphs`), which is what makes it testable from any
 * host, and `setGlyphHost` is the test seam (an override, never a config knob).
 */

export interface GlyphSet {
  /** The status bar's auto-accept markers (`⏵⏵ auto-accept on`). */
  readonly autoAccept: string;
  /** The selected row's marker / the input box's prompt (`❯ `). */
  readonly pointer: string;
  /** A tool group opened in place (`⌄ …`); the closed row uses `pointer`. */
  readonly expanded: string;
  /**
   * The status bar's badge for the project's daemon (`⇄ daemon`, RA5): the
   * legacy console has no `⇄`, and a tofu box would name nothing.
   */
  readonly daemon: string;
  /** A risky option's marker, beside the word `RISK` (docs/feat/generic-ask-tui.md). */
  readonly danger: string;
  /** The whole-computer consent: its option row and its chip (feat/desktop-whole-pc D9). */
  readonly wholePc: string;
  /** ...while it is paused: a shape beside the word, never colour alone. */
  readonly paused: string;
  /** The keys that stop desktop control on the Mac (the helper's kill switch). */
  readonly killKeys: string;
  /** The keys that resume a paused desktop control on the Mac (feat/desktop-whole-pc P1). */
  readonly resumeKeys: string;
  /** A phone watches a window of this computer (docs/feat/desktop-live-view-phone.md). */
  readonly watching: string;
}

export const UNICODE_GLYPHS: GlyphSet = {
  autoAccept: "⏵⏵",
  pointer: "❯",
  expanded: "⌄",
  daemon: "⇄",
  danger: "⚠",
  wholePc: "▣",
  paused: "⏸",
  killKeys: "⌃⌥⎋",
  resumeKeys: "⌃⌥R",
  watching: "◉",
};

export const ASCII_GLYPHS: GlyphSet = {
  autoAccept: ">>",
  pointer: ">",
  expanded: "v",
  daemon: "<>",
  danger: "!",
  wholePc: "#",
  paused: "||",
  killKeys: "ctrl+opt+esc",
  resumeKeys: "ctrl+opt+R",
  watching: "(o)",
};

/** What the choice depends on: a platform and an environment (never a global). */
export interface GlyphHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * ASCII on win32 outside Windows Terminal; Unicode everywhere else. Other
 * Windows hosts without `WT_SESSION` (VS Code's terminal, ssh, a default-terminal
 * hand-off) get ASCII too: cosmetic, and always legible. `WT_SESSION=""` counts
 * as unset.
 */
export function glyphSet(host: GlyphHost): GlyphSet {
  return host.platform === "win32" && !host.env.WT_SESSION ? ASCII_GLYPHS : UNICODE_GLYPHS;
}

let override: GlyphHost | null = null;

/** TEST ONLY: pretend to be another host; `null` restores the process's. */
export function setGlyphHost(host: GlyphHost | null): void {
  override = host;
}

/**
 * The glyphs for THIS host. Read inside a render/view function, never at module
 * load: a constant frozen at import time could not answer for the host, and the
 * override tests would fail.
 */
export function glyphs(): GlyphSet {
  return glyphSet(override ?? { platform: process.platform, env: process.env });
}
