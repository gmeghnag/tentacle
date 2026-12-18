/**
 * Flow 51c: `serve` restarts with the fake desktop helper in `STATE` — `view` (a
 * person's view, with a real picture), `view-off` (the same, switched off in the
 * config) or `off` (no helper).
 */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-helper?state=${STATE}`);
if (!response.ok) {
  throw new Error(`desktop-helper ${STATE} failed: ${response.status} ${response.body}`);
}
