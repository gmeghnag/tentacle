/**
 * Flow 11b's FIRST step: put the phone's leg behind the harness's TCP proxy, so a
 * later cut can drop the phone while `serve` keeps its session and its turn.
 * BEFORE `_pair`: the pairing payload carries the proxy's address, not the
 * daemon's own (`apps/mobile/e2e/run.ts`, `takePhoneUrl`).
 */
const response = http.get(`http://${MAESTRO_HOOKS}/phone-proxy`);
if (!response.ok) {
  throw new Error(`hook phone-proxy failed: ${response.status} ${response.body}`);
}
output.hookStatus = `phone-proxy: ${response.status}`;
