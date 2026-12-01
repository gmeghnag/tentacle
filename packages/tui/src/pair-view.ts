/**
 * `/pair`'s view-model (docs/feat/remote-access-pair.md S1.3): the state machine,
 * the lines the modal block paints, and which key means what. Pure and React-free
 * (AGENTS §7) — `App.tsx` owns the run and the state, `PairView.tsx` only paints
 * what `pairLines` returned, and the `pair` key layer only maps `pairKey`'s answer
 * to data effects.
 *
 * The security decisions are NOT here: the SAS question's text is `pairPrompt`'s
 * (the CLI's, imported nowhere) and arrives in the state as `prompt`, printed
 * verbatim. This file decides only what a KEY does — and it decides that a `y`
 * typed before the question is on screen answers NOTHING (type-ahead must never
 * confirm a pairing, OD3).
 */
import type { Key } from "./keys/contract.ts";

/** The window, as `pair`'s `show` hands it over (structurally `cli/pair.ts`'s `PairShow`). */
export interface PairWindowView {
  /** The paste line, verbatim. */
  readonly payload: string;
  /** The QR's unicode text, `""` when the host asked for none. */
  readonly qr: string;
  /** The project's label (`p=`), what the phone shows. */
  readonly label: string;
  /** The project's folder. */
  readonly cwd: string;
  /** When the window closes (epoch ms). */
  readonly expiresAt: number;
  /** The offline path's relay URL, when there is no daemon yet. */
  readonly offlineRelay?: string;
}

/**
 * One `/pair` window: `opening` until `pair` has a payload, `showing` while it
 * waits for a claim, `asking` while the `[y/N]` is up, `done` for the one frame
 * before the view closes (its outcome is a transcript notice, never a row here).
 */
export type PairState =
  | { readonly kind: "opening" }
  | { readonly kind: "showing"; readonly view: PairWindowView }
  | { readonly kind: "asking"; readonly view: PairWindowView; readonly prompt: string }
  | { readonly kind: "done"; readonly code: number };

/** What one key does while a window is open (OD3). */
export type PairKeyAction = "yes" | "no" | "cancel" | "copy" | "swallow" | "pass";

/** Minutes left in the window, floored at 0 (a window that just closed reads 0). */
function minutesLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.round((expiresAt - now) / 60_000));
}

/**
 * The rows the modal block paints, in order: the QR WHOLE (or the note that
 * replaces it, OD1 — never a cropped code), the paste line, the project/window
 * line, the offline line, and the SAS question verbatim.
 *
 * `rows` is the budget the block may take above the input. When even the note
 * does not fit, the note goes: the paste line is what the person needs (and `c`
 * copies it).
 */
export function pairLines(
  state: PairState,
  columns: number,
  rows: number,
  now: number = Date.now(),
): readonly string[] {
  if (state.kind === "opening") {
    return ["[pair] opening a pairing window…"];
  }
  if (state.kind === "done") {
    return [];
  }
  const view = state.view;
  const qr = view.qr === "" ? [] : view.qr.split("\n").filter((line) => line.trim() !== "");
  const qrCols = qr.reduce((max, line) => Math.max(max, line.length), 0);
  const tail = [
    view.payload,
    `project ${view.label} (${view.cwd}) · expires in ${minutesLeft(view.expiresAt, now)} min`,
    ...(view.offlineRelay === undefined
      ? []
      : [
          `no daemon here yet: the phone reaches this project through the relay ${view.offlineRelay} once one runs`,
        ]),
    ...(state.kind === "asking" ? [state.prompt] : []),
  ];
  if (qr.length === 0) {
    // No QR was asked for (a host that cannot draw one): the line is the path in.
    return tail;
  }
  if (qrCols <= columns && qr.length + tail.length <= rows) {
    return [...qr, ...tail];
  }
  const note = `terminal too small for the QR (needs ${qrCols}×${qr.length}) — enlarge it, or press c to copy the line`;
  return tail.length + 1 <= rows ? [note, ...tail] : tail;
}

/**
 * What a key means while a window is open. Ctrl+C always PASSES: the TUI's own
 * quit (and its confirmation) must keep working (OD3). Before the question, a
 * `y` is swallowed — never answered later (type-ahead is not a confirmation).
 */
export function pairKey(state: PairState | null, char: string, key: Key): PairKeyAction {
  if (key.ctrl && char === "c") {
    return "pass";
  }
  if (state === null || state.kind === "done") {
    return "pass";
  }
  if (state.kind === "asking") {
    // `[y/N]`: Enter and Esc are the default (no), as `isYes` reads a bare line.
    if (key.return || key.escape) {
      return "no";
    }
    if (char === "y" || char === "Y") {
      return "yes";
    }
    if (char === "n" || char === "N") {
      return "no";
    }
    return "swallow";
  }
  if (state.kind === "showing") {
    if (key.escape) {
      return "cancel";
    }
    if (char === "c") {
      return "copy";
    }
    // `opening` too: there is nothing to answer yet.
    return "swallow";
  }
  return "swallow";
}

/** OD2: `/pair` where this machine is not the one that hosts the project. */
export const PAIR_NO_FEED_LINE =
  "/pair is not available here — run `tentacle pair` in the project's folder on the computer that hosts it";

/** OD4: an offline window would take the lock `ensureDaemon` needs (P5). */
export const PAIR_WAIT_LINE = "/pair waits for the move to finish — run it again then";

/** What `/pair` does when it is typed (or dispatched at startup): open, or one line. */
export type PairRequestStep =
  | { readonly kind: "open" }
  | { readonly kind: "line"; readonly text: string };

/** The typed command's decision, pure: the feed's presence and a hop in flight. */
export function pairRequestStep(facts: {
  readonly hasFeed: boolean;
  readonly hopBusy: boolean;
}): PairRequestStep {
  if (!facts.hasFeed) {
    return { kind: "line", text: PAIR_NO_FEED_LINE };
  }
  if (facts.hopBusy) {
    return { kind: "line", text: PAIR_WAIT_LINE };
  }
  return { kind: "open" };
}
