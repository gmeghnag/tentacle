/**
 * `/remote-control`'s WORDS (docs/feat/remote-access-ra5.md OD1/OD6): the four
 * outcome lines, the step notices that name the command, and which side a spec
 * puts the session on. Pure and React-free (AGENTS §7): the owner fixed the
 * wording, so it is a table here — `useHop` executes, this file decides.
 *
 * The lines carry no glyph: they are harness notices and the `○` ring is painted
 * from `NoticeItem.mark` (`state.ts`/`render-lines.ts`), the same way a `◇` is.
 * Nothing here names `/pair`: this build has no such command, and a hint at a
 * command that does not exist is a bug (OD1). `NO_PHONE_YET` is the ONE constant
 * RA5b edits when `/pair` lands.
 */
import { oneLine } from "./commands.ts";
import type { HopSpec } from "./hop-command.ts";

/** The two commands that ride the hop's machine; only their words differ. */
export type HopCommandKind = "move" | "remote-control";

/** The one word RA5b changes to `(no phone yet: /pair)` (OD1). */
export const NO_PHONE_YET = "(no phone yet)";

/** Which side a settled spec put the session on, or `null` for a plain `/move`. */
export function remoteSide(spec: HopSpec): "on" | "off" | null {
  if (spec.target === "daemon") {
    return "on";
  }
  return spec.target === "local" && spec.remoteOff === true ? "off" : null;
}

/**
 * The four ways `/remote-control` ends. `note` is the hop's own suffix (the old
 * session did not close, a leave notice): appended as one line, never dropped.
 */
export type RemoteLine =
  | { readonly kind: "on"; readonly note?: string }
  | { readonly kind: "off"; readonly note?: string }
  | { readonly kind: "queued" }
  | { readonly kind: "cancelled" };

/**
 * The line, WITHOUT the glyph. `phones` is the laptop's own count
 * (`HopFeed.pairedPhones`): a positive count is what lets the line say "live on
 * your phone"; `0` says no phone yet; absent/`null` (the registry is unreadable)
 * says neither, because the TUI cannot know (OD7).
 */
export function remoteLine(line: RemoteLine, phones?: number | null): string {
  switch (line.kind) {
    case "on": {
      const where =
        phones === undefined || phones === null
          ? ""
          : phones > 0
            ? " · live on your phone"
            : ` · ${NO_PHONE_YET}`;
      return `remote control on${where}${noteSuffix(line.note)}`;
    }
    case "off":
      return `remote control off · local again${noteSuffix(line.note)}`;
    case "queued":
      return "remote control queued · runs when this turn ends (/remote-control cancel)";
    case "cancelled":
      return "remote control cancelled · nothing changed";
  }
}

/** ` — <note>`, one line and escaped; empty when there is nothing to say. */
function noteSuffix(note: string | undefined): string {
  if (note === undefined || note.trim() === "") {
    return "";
  }
  return ` — ${oneLine(note)}`;
}

/**
 * The turn-boundary refusals, worded for THIS command (OD6). `hopStep` returns
 * the `/move` wording (`a move is already running`), so a `/remote-control` would
 * otherwise name the wrong command; anything else (the parser's usage line) is
 * passed through unchanged.
 */
export function remoteStepText(step: string): string {
  switch (step) {
    case "not available here":
      return "remote control isn't available here";
    case "a move is already running":
      return "a remote control change is already running";
    case "a move is already queued":
      return "a remote control change is already queued";
    case "no move is running":
      return "nothing to cancel";
    default:
      return step;
  }
}
