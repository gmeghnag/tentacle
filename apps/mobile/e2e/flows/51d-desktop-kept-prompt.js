/**
 * Flow 51d's ask: the LAPTOP asks the model to type into the fake computer's
 * Notes window and holds its own ask, so only the phone answers. `HOLD` keeps
 * the turn open: a lease lives only within its turn.
 */
const call = `CALL desktop_type ${JSON.stringify({ window: "w-notes", text: "hello from flow 51d" })}`;
const prompt = `${call}\nHOLD`;
const response = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${DESKTOPKEPT_ID}&prompt=${encodeURIComponent(prompt)}`,
);
if (!response.ok) {
  throw new Error(`laptop-prompt failed: ${response.status} ${response.body}`);
}
