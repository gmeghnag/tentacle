/**
 * Flow 54's daemon truth (docs/fix/mobile-turn-error.md): the failing prompt
 * really reached the mock model, and the turn is over on the daemon. The
 * phone's `notice-detail` row proves what the screen DREW (plan P9: an id, not
 * text, is all XCUITest can see); this proves the failure it drew is a real
 * failed turn and not a stale row.
 */
const prompts = http.get(`http://${MAESTRO_HOOKS}/model-prompts`);
if (!prompts.ok) {
  throw new Error(`model-prompts failed: ${prompts.status} ${prompts.body}`);
}
const asked = json(prompts.body).prompts ?? [];
const reached = asked.some((prompt) =>
  String(prompt)
    .split("\n")
    .some((line) => line.trim() === FAIL_PROMPT),
);
if (!reached) {
  throw new Error(`${FAIL_PROMPT} never reached the model: ${JSON.stringify(asked)}`);
}
const response = http.get(`http://${MAESTRO_HOOKS}/session-state?session=${ALPHA_ID}`);
if (!response.ok) {
  throw new Error(`session-state failed: ${response.status} ${response.body}`);
}
const state = json(response.body).state;
if (state.running !== false) {
  throw new Error(`the failed turn is still running: ${JSON.stringify(state)}`);
}
output.modelFailPrompt = FAIL_PROMPT;
