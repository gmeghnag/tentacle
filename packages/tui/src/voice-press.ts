/**
 * The voice key's press fold (docs/feat/voice-tui-conversation.md, decision 4):
 * ONE press dictates (V1, unchanged latency), a SECOND press within the window
 * UPGRADES that dictation to the hands-free conversation mode, and while the
 * mode is on ONE press turns it off.
 *
 * Pure: the raw stdin chunk is counted by `countPresses`, the verdict comes from
 * `foldPress`. The caller (App/useVoice) executes the verdict.
 */

/** A second press within this long upgrades the dictation (decision 4). */
export const DOUBLE_PRESS_MS = 400;

export interface PressState {
  /** When the last single press that STARTED a dictation landed. */
  readonly lastAtMs: number | null;
}

export const PRESS_START: PressState = { lastAtMs: null };

export type PressVerdict =
  /** The V1 behaviour: start or finish a dictation. */
  | "dictationToggle"
  /** Turn the conversation mode on (two presses in one chunk, or the direct key). */
  | "conversationToggle"
  /** A second press: cancel the dictation the first one started, turn the mode on. */
  | "upgrade"
  /** The mode is on: one press turns it off. */
  | "conversationOff"
  | "none";

export interface PressInput {
  /** How many presses the raw chunk carried (`countPresses`). */
  readonly presses: number;
  readonly atMs: number;
  /** Is a dictation running (starting / listening / transcribing)? */
  readonly dictating: boolean;
  readonly conversationOn: boolean;
}

/**
 * How many presses of `ctrl+<letter>` one raw stdin chunk carries: each control
 * byte (`0x12` for `r`), and each CSI-u spelling (`ESC [ 114 ; 5 u`, iTerm2 and
 * kitty). A coalesced `\x12\x12` is TWO presses although Ink reports one.
 */
export function countPresses(chunk: string, letter: string): number {
  if (letter.length !== 1) return 0;
  const code = letter.toLowerCase().charCodeAt(0);
  if (code < 97 || code > 122) return 0;
  const control = String.fromCharCode(code - 96);
  const csiU = `\x1b[${String(code)};5u`;
  let count = 0;
  let i = 0;
  while (i < chunk.length) {
    if (chunk.startsWith(csiU, i)) {
      count += 1;
      i += csiU.length;
    } else {
      if (chunk[i] === control) count += 1;
      i += 1;
    }
  }
  return count;
}

export function foldPress(
  state: PressState,
  input: PressInput,
): { readonly state: PressState; readonly verdict: PressVerdict } {
  if (input.presses <= 0) return { state, verdict: "none" };
  if (input.conversationOn) return { state: PRESS_START, verdict: "conversationOff" };
  if (input.presses >= 2) {
    return {
      state: PRESS_START,
      // A live dictation must be cancelled first: the mode's `listen` on the
      // same helper session id would be rejected as a protocol bug.
      verdict: input.dictating ? "upgrade" : "conversationToggle",
    };
  }
  if (
    input.dictating &&
    state.lastAtMs !== null &&
    input.atMs - state.lastAtMs <= DOUBLE_PRESS_MS
  ) {
    return { state: PRESS_START, verdict: "upgrade" };
  }
  // A first press starts a dictation and arms the window; a press with a
  // dictation already running past the window finishes it (V1).
  return {
    state: { lastAtMs: input.dictating ? null : input.atMs },
    verdict: "dictationToggle",
  };
}
