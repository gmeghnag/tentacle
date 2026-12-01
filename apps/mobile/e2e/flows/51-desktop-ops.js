/**
 * Flow 51's computer-side truth: what the FAKE helper accepted. Turn 1's
 * «Allow once» typed on its OWN one-shot token (never a lease, so the next
 * action asked again); turn 2's «Allow 10 min» armed a DIFFERENT token — the
 * lease — that typed once and was then re-armed by +10 min; Stop disarmed it. A
 * banner that only redrew itself passes none of these.
 */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-ops`);
if (!response.ok) {
  throw new Error(`desktop-ops failed: ${response.status} ${response.body}`);
}
const ops = json(response.body).ops;
const of = (name) => ops.filter((line) => line.split(" ")[0] === name);
const tokenOf = (line) => line.split(" ")[1];
const inputs = of("input");
// One input per ask answered: the one-shot's, then the lease's.
if (inputs.length !== 2) {
  throw new Error(`expected two inputs (the one-shot, then the lease): ${JSON.stringify(ops)}`);
}
// One arm for the one-shot, then the lease armed — and +10 min re-arming it.
const arms = of("arm");
if (arms.length !== 3) {
  throw new Error(`expected arm, arm, arm (+10 min): ${JSON.stringify(ops)}`);
}
if (tokenOf(arms[1]) !== tokenOf(arms[2])) {
  throw new Error(`+10 min must re-arm the SAME lease token: ${JSON.stringify(ops)}`);
}
// «Allow once» lent nothing: the window ran on a token of its own, and each
// input carried the token of its own arm ("arm" precedes "input").
if (tokenOf(arms[0]) === tokenOf(arms[1])) {
  throw new Error(`the one-shot must not be the lease's token: ${JSON.stringify(ops)}`);
}
if (tokenOf(inputs[0]) !== tokenOf(arms[0]) || tokenOf(inputs[1]) !== tokenOf(arms[1])) {
  throw new Error(`each action ran on the token it armed: ${JSON.stringify(ops)}`);
}
// Stop reached the helper — and the one-shot's own end did too.
if (of("disarm").length < 2) {
  throw new Error(`Stop never reached the helper: ${JSON.stringify(ops)}`);
}
