/**
 * Flow 11b: the turn ENDS while the phone is away (the mock's `GATED` turn was
 * waiting for exactly this). The daemon records an ordinary `end_turn` — the
 * phone simply is not there to fold it.
 */
const response = http.get(`http://${MAESTRO_HOOKS}/model-release`);
if (!response.ok) {
  throw new Error(`hook model-release failed: ${response.status} ${response.body}`);
}
output.released = json(response.body).released;
