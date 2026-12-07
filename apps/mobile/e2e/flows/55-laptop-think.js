/** Flow 55: the laptop starts a held reasoning turn on the flow's session. */
const response = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${ARC_ID}&prompt=THINKHOLD%2055`,
);
if (!response.ok) {
  throw new Error(`laptop-prompt failed: ${response.status} ${response.body}`);
}
output.thinking = "true";
