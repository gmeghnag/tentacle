/**
 * Flow 11b: the phone's leg answers again (the local relay is back on its own
 * port). Nothing tells the app to reconnect — it redials from its own backoff and
 * re-attaches by itself, which is exactly what this flow then asserts on.
 */
const response = http.get(`http://${MAESTRO_HOOKS}/phone-restore`);
if (!response.ok) {
  throw new Error(`hook phone-restore failed: ${response.status} ${response.body}`);
}
output.hookStatus = `phone-restore: ${response.status}`;
