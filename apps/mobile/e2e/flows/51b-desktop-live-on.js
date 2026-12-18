/**
 * Flow 51b's setup: `serve` restarts with the FAKE desktop helper installed in
 * its `live` mode (it advertises `stream` and never answers `stream_start`).
 */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-helper?state=live`);
if (!response.ok) {
  throw new Error(`desktop-helper live failed: ${response.status} ${response.body}`);
}
