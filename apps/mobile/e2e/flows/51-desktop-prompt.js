/**
 * Flow 51: the LAPTOP asks the model to type into the fake computer's Notes
 * window (the mock's `CALL <tool> {json}` directive) and holds its own ask, so
 * only the phone can answer. `HOLD` keeps the turn open after the tool ran: a
 * lease lives only within its turn.
 */
const call = `CALL desktop_type ${JSON.stringify({ window: "w-notes", text: "hello from flow 51" })}`;
const prompt = `${call}\nHOLD`;
const response = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${DESKTOP_ID}&prompt=${encodeURIComponent(prompt)}`,
);
if (!response.ok) {
  throw new Error(`laptop-prompt failed: ${response.status} ${response.body}`);
}
