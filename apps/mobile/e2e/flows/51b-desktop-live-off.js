/**
 * Flow 51b's teardown (`onFlowComplete`, so a red flow runs it too): the held
 * turn is cancelled and `serve` restarts WITHOUT the helper.
 */
http.get(`http://${MAESTRO_HOOKS}/laptop-cancel?session=${DESKTOPLIVE_ID}`);
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-helper?state=off`);
if (!response.ok) {
  throw new Error(`desktop-helper off failed: ${response.status} ${response.body}`);
}
