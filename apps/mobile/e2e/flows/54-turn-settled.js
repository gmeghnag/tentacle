/**
 * Flow 54's durable wait (docs/fix/mobile-turn-error.md, review round 1
 * finding 2): a failing turn is over in ~3 s, so a step that watches the screen's
 * `turn-running` can miss it entirely — the flow died there on every run. This
 * waits on the DAEMON's truth instead, which does not go away: the failing prompt
 * really reached the mock model AND the session stopped running. The hook owns
 * the poll and throws on its own timeout, so a turn that never ends fails here
 * rather than hanging.
 */
const response = http.get(
  `http://${MAESTRO_HOOKS}/turn-settled?session=${ALPHA_ID}&prompt=${encodeURIComponent(FAIL_PROMPT)}`,
);
if (!response.ok) {
  throw new Error(`turn-settled failed: ${response.status} ${response.body}`);
}
output.turnWaitedMs = json(response.body).waitedMs;
