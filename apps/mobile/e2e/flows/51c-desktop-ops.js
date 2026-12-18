/**
 * Flow 51c's daemon truth: the helper armed the window as a VIEW and nothing
 * else — no lease, no input — and ⌃⌥⎋ was followed by no new start.
 */
const response = http.get(`http://${MAESTRO_HOOKS}/desktop-ops`);
if (!response.ok) {
  throw new Error(`desktop-ops failed: ${response.status} ${response.body}`);
}
const ops = json(response.body).ops;
const starts = ops.filter((op) => op.startsWith("stream_start ")).length;
const allowed = ["arm-view ", "disarm ", "stream_start ", "stream_stop "];
const other = ops.filter((op) => !allowed.some((name) => op.startsWith(name)));
// The helper was reinstalled before «Reopen»: one start since, for that view.
if (!ops.some((op) => op.startsWith("arm-view ")) || starts !== 1 || other.length > 0) {
  throw new Error(`unexpected desktop ops: ${JSON.stringify(ops)}`);
}
