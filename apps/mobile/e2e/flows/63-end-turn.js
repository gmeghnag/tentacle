/** Flow 63: the laptop's held turn ends; the consent outlives it, within its hour. */
const response = http.get(`http://${MAESTRO_HOOKS}/laptop-cancel?session=${DESKTOP_ID}`);
if (!response.ok) {
  throw new Error(`laptop-cancel failed: ${response.status} ${response.body}`);
}
