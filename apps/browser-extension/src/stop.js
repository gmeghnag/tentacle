// «Ferma» (docs/feat/browser-asks-simplify.md R2-1, R3-5, R4-4): the person stops
// tentacle's turn from Chrome — the same turn stop as Esc / ■ in the terminal.
// The worker sends `{event:"stop"}` to the host and waits for the hub's
// `stop_result`; a press is never silently lost: no answer in 2 s says so.
// Pure (timers injected), unit-tested; background.js only wires it.

/** How long the extension waits for the hub's `stop_result`. */
export const STOP_WAIT_MS = 2000;

const NOT_DELIVERED = "Not delivered: update tentacle, or press Esc in the terminal";

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

/** The words (popup, badge title) and the badge for a `stop_result` (`undefined`: none came). */
export function stopWords(result) {
  if (result === undefined || result === null) return { badge: "!", text: NOT_DELIVERED };
  const daemons = count(result.daemons);
  const reported = count(result.reported);
  // An older daemon dropped the event: someone may still be running.
  if (reported < daemons) return { badge: "!", text: NOT_DELIVERED };
  const cancelled = count(result.cancelled);
  if (cancelled > 0) {
    return { badge: "■", text: `Stopped (${cancelled} turn${cancelled === 1 ? "" : "s"})` };
  }
  return { badge: "–", text: "Nothing was running in Chrome" };
}

/**
 * One «Ferma» at a time: `press()` sends the event and resolves with the words;
 * `onMessage(m)` takes the host's `stop_result` (true = it was the answer).
 * `send` returns false when there is no link to the host.
 */
export function createStopper({
  send,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  waitMs = STOP_WAIT_MS,
}) {
  let waiting = null;
  return {
    press() {
      waiting?.finish(undefined);
      return new Promise((resolve) => {
        if (!send({ event: "stop" })) {
          resolve(stopWords(undefined));
          return;
        }
        const mine = {
          finish: (result) => {
            if (waiting !== mine) return;
            waiting = null;
            clearTimer(timer);
            resolve(stopWords(result));
          },
        };
        waiting = mine;
        const timer = setTimer(() => mine.finish(undefined), waitMs);
      });
    },
    onMessage(msg) {
      if (msg?.event !== "stop_result" || waiting === null) return false;
      waiting.finish(msg);
      return true;
    },
  };
}
