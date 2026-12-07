/** Flow 55: the laptop ends the held turn. */
const response = http.get(`http://${MAESTRO_HOOKS}/laptop-cancel?session=${ARC_ID}`);
if (!response.ok) {
  throw new Error(`laptop-cancel failed: ${response.status} ${response.body}`);
}
output.cancelled = "true";
