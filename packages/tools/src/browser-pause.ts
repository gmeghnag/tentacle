/**
 * The browser tools' share of the person's pause (feat/browser-person-pause D1):
 * pure rules, React-free. The pause itself is the session's ONE pause in
 * `DesktopLeases`; this module only decides WHICH browser acts are watched and
 * what the model is told when a pause held or cut one.
 */
import { type DesktopInputKind, inputPhrase } from "@tentacle/core";

/** Who let a browser act go: no ask, a rule's answer, or a person's answer. */
export type BrowserActBy = "none" | "rule" | "person";

/** The app label the pause chip and the phone banner show for a browser act. */
export const BROWSER_PAUSE_APP = "Chrome";

/**
 * Is this act watched for the person's input? Only acts that ran without a
 * person's per-action answer: a person who just approved this very op is not
 * watched (their approving keystroke's own key-up would trip it — decision 4).
 */
export function watchedAct(by: BrowserActBy): boolean {
  return by !== "person";
}

/**
 * The tool text for a pause. `done = false`: the act waited on the pause and
 * was NOT performed. `done = true`: the pause began while the act ran — it
 * completed, and its own result follows this text.
 */
export function browserPauseText(
  outcome: "resumed" | "stopped",
  input: DesktopInputKind | undefined,
  done: boolean,
): string {
  const phrase = inputPhrase(input);
  if (!done) {
    return outcome === "resumed"
      ? `not done: the person took control (${phrase}) and then chose Resume. This action was not performed. The page may have changed: browser_read or browser_shot the tab before the next step.`
      : `not done: the person stopped browser actions (${phrase}). Every browser action in this turn now asks them first.`;
  }
  return outcome === "resumed"
    ? `the person took control (${phrase}) while this action ran and then chose Resume: it completed, but the page may have changed — read it again before the next step.`
    : `the person took control (${phrase}) while this action ran and then chose Stop: it completed; every browser action in this turn now asks them first.`;
}
