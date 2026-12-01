/**
 * Flow 51's FIRST ask: the laptop asks the model to type into the fake
 * computer's Notes window (the mock's `CALL <tool> {json}` directive) and holds
 * its own ask, so only the phone can answer. NO `HOLD` line: «Allow once» runs
 * that one action and the turn ENDS (a one-shot token dies with the op), so the
 * flow can see that no lease and no banner came of it — and then ask again.
 */
const call = `CALL desktop_type ${JSON.stringify({ window: "w-notes", text: "hello from flow 51" })}`;
const response = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${DESKTOP_ID}&prompt=${encodeURIComponent(call)}`,
);
if (!response.ok) {
  throw new Error(`laptop-prompt failed: ${response.status} ${response.body}`);
}
