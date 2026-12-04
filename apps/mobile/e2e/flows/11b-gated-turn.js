/**
 * Flow 11b (docs/fix/mobile-stale-running.md): a LAPTOP turn that WAITS for the
 * harness (`GATED`), so it is still running when the phone's leg is cut and ends
 * exactly when the flow says — the turn end the phone must not have seen live.
 */
const response = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${ALPHA_ID}&prompt=GATED%20while%20the%20phone%20is%20away`,
);
if (!response.ok) {
  throw new Error(`laptop-prompt failed: ${response.status} ${response.body}`);
}
output.cutTurn = json(response.body).turnId;
