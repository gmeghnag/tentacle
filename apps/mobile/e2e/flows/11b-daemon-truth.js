/**
 * Flow 11b's daemon truth: the turn is over on the daemon and the session has a
 * title — what the phone's header must be showing after it comes back by itself.
 * (The header's own words are not assertable from a flow: React Native shows
 * XCUITest no text, plan P9; the title is pinned at the controller in
 * `session-screen-stale-running.test.ts`, T11.)
 */
const response = http.get(`http://${MAESTRO_HOOKS}/session-state?session=${ALPHA_ID}`);
if (!response.ok) {
  throw new Error(`session-state failed: ${response.status} ${response.body}`);
}
const state = json(response.body).state;
if (state.running !== false) {
  throw new Error(`the daemon still runs a turn: ${JSON.stringify(state)}`);
}
output.daemonRunning = String(state.running);
output.daemonTitle = String(state.title);
