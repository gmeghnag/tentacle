/** Flow 51c: the person does `EVENT` at the computer (`DESKTOP_EVENTS`). */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-event?name=${EVENT}`);
if (!response.ok) {
  throw new Error(`desktop-event ${EVENT} failed: ${response.status} ${response.body}`);
}
