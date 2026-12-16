/**
 * Text a container or a remote daemon wrote (an error message, a command's
 * stderr) is untrusted (AGENTS §7): before it reaches the terminal or the
 * transcript it becomes one line, with control and bidi characters removed
 * (the TUI's `oneLine`, as for skill descriptions), capped.
 */
import { oneLine } from "@tentacle/tui";

/** The most characters of one untrusted message shown. */
export const UNTRUSTED_TEXT_MAX = 1000;

export function untrustedText(text: string): string {
  const line = oneLine(text);
  return line.length > UNTRUSTED_TEXT_MAX ? `${line.slice(0, UNTRUSTED_TEXT_MAX - 1)}…` : line;
}

/**
 * Model prose streamed to an editor: verbatim except the hazard characters
 * (C0/C1 controls other than newline and tab, bidi and zero-width marks). No
 * trim, collapse or cap: a delta's own spaces and newlines are the text.
 */
export function streamText(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
      .replace(/[​-‏‪-‮⁠-⁩﻿]/g, "")
  );
}
