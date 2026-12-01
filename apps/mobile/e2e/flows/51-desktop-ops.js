/**
 * Flow 51's computer-side truth: what the FAKE helper accepted. The phone's
 * Allow typed once; +10 min re-armed the SAME token once (`arm` twice); Stop
 * disarmed it. A banner that only redrew itself passes none of these.
 */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-ops`);
if (!response.ok) {
  throw new Error(`desktop-ops failed: ${response.status} ${response.body}`);
}
const ops = json(response.body).ops;
const of = (name) => ops.filter((line) => line.split(" ")[0] === name);
const arms = of("arm");
if (of("input").length !== 1) {
  throw new Error(`expected one input, got ${JSON.stringify(ops)}`);
}
if (arms.length !== 2 || arms[0].split(" ")[1] !== arms[1].split(" ")[1]) {
  throw new Error(`expected the lease armed, then re-armed by +10 min: ${JSON.stringify(ops)}`);
}
if (of("disarm").length < 1) {
  throw new Error(`Stop never reached the helper: ${JSON.stringify(ops)}`);
}
