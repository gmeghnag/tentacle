/**
 * Flow 51's setup: `serve` restarts with the FAKE desktop helper installed
 * (it probes its helper once, at start-up).
 */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-helper?state=on`);
if (!response.ok) {
  throw new Error(`desktop-helper on failed: ${response.status} ${response.body}`);
}
