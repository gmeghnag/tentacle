/**
 * Flow 55: the laptop ends the held turn and starts the next one at once. A cancel
 * returns before the turn is over (a prompt sent then is dropped), so the daemon's
 * own "settled" is awaited (polled every 200 ms) and nothing more.
 */
const cancelled = http.get(`http://${MAESTRO_HOOKS}/laptop-cancel?session=${ARC_ID}`);
if (!cancelled.ok) {
  throw new Error(`laptop-cancel failed: ${cancelled.status} ${cancelled.body}`);
}
const settled = http.get(
  `http://${MAESTRO_HOOKS}/turn-settled?session=${ARC_ID}&prompt=THINKHOLD%2055`,
);
if (!settled.ok) {
  throw new Error(`turn-settled failed: ${settled.status} ${settled.body}`);
}
const started = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${ARC_ID}&prompt=THINKHOLD%2055`,
);
if (!started.ok) {
  throw new Error(`laptop-prompt failed: ${started.status} ${started.body}`);
}
output.restarted = "true";
