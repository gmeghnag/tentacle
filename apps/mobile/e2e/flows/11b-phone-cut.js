/**
 * Flow 11b: the PHONE's leg to the daemon is cut while the daemon keeps running
 * its turn — every live pair through the harness's proxy is dropped and new ones
 * are refused (the local relay goes down with it: a pairing carries both
 * addresses and the app races them). `serve` itself, its session and its turn are
 * untouched: that is what makes this flow 11b and not flow 11 (which kills the
 * daemon). `11b-phone-restore.js` ends the cut.
 */
const response = http.get(`http://${MAESTRO_HOOKS}/phone-cut`);
if (!response.ok) {
  throw new Error(`hook phone-cut failed: ${response.status} ${response.body}`);
}
output.droppedPairs = String(json(response.body).dropped);
