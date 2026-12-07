import { describe, expect, test } from "bun:test";
import type { KnownLogEntry } from "@tentacle/protocol";
import { formatUsage, usageReport } from "../src/usage-report.ts";

// docs/feat/oneshot-session-log.md step 12: model time and tool rows.
// Each test names the mutation that turns it red (AGENTS §9).

let seq = 0;
function entry(type: string, ts: number, body: Record<string, unknown> = {}): KnownLogEntry {
  seq++;
  return { type, critical: false, seq, id: `a/${seq}`, ts, ...body } as unknown as KnownLogEntry;
}
const u = (ts: number, round = 0): KnownLogEntry =>
  entry("usage", ts, { round, promptTokens: 10, completionTokens: 1 });
const msg = (ts: number, message: Record<string, unknown>): KnownLogEntry =>
  entry("message", ts, { message });
const asst = (ts: number, calls: Array<[string, string]>): KnownLogEntry =>
  msg(ts, {
    role: "assistant",
    content: "",
    toolCalls: calls.map(([id, name]) => ({ id, name, arguments: "{}" })),
  });

describe("modelMs", () => {
  test("the first round counts from turn_start", () => {
    // Mutation: drop `turn_start` from the anchor kinds → modelMs absent.
    const r = usageReport([entry("turn_start", 1000, { turnId: "t" }), u(1300)]);
    expect(r.rows[0]?.modelMs).toBe(300);
    expect(r.totals.modelMs).toBe(300);
  });

  test("a later round counts from the tool message before it; a title entry does not move it", () => {
    // Mutation: let `title` be an anchor → the second row reads 100, not 400.
    const r = usageReport([
      entry("turn_start", 1000),
      u(1300),
      asst(1301, [["c1", "shell"]]),
      msg(1800, { role: "tool", content: "ok", toolCallId: "c1", durationMs: 450 }),
      entry("title", 2100, { title: { text: "x", source: "auto" } }),
      u(2200, 1),
    ]);
    expect(r.rows.map((x) => x.modelMs)).toEqual([300, 400]);
    expect(r.totals.modelMs).toBe(700);
  });

  test("usage anchors on usage; never below 0; absent with no anchor", () => {
    // Mutation: omit `usage` from the anchors → third row is 400; no clamp → negative.
    const r = usageReport([u(500), entry("turn_start", 1000), u(1200), u(1400, 1), u(1300, 2)]);
    expect(r.rows.map((x) => x.modelMs)).toEqual([undefined, 200, 200, 0]);
  });
});

describe("tools", () => {
  test("one row per tool message; parallel tools keep their own time", () => {
    // Mutation: take the first tool's duration for all → both read 100.
    const r = usageReport([
      asst(1, [
        ["c1", "shell"],
        ["c2", "fs_read"],
      ]),
      msg(2, { role: "tool", content: "a", toolCallId: "c1", durationMs: 100 }),
      msg(3, { role: "tool", content: "b", toolCallId: "c2", durationMs: 7 }),
    ]);
    expect(r.tools).toEqual([
      { callId: "c1", name: "shell", durationMs: 100 },
      { callId: "c2", name: "fs_read", durationMs: 7 },
    ]);
    expect(r.totals.toolMs).toBe(107);
  });

  test("a tool with no durationMs has no time (not 0)", () => {
    // Mutation: `durationMs: m.durationMs ?? 0` → the key appears.
    const r = usageReport([
      asst(1, [["c1", "shell"]]),
      msg(2, { role: "tool", content: "a", toolCallId: "c1" }),
    ]);
    expect(r.tools).toEqual([{ callId: "c1", name: "shell" }]);
    expect("durationMs" in (r.tools[0] ?? {})).toBe(false);
    expect(r.totals.toolMs).toBe(0);
  });

  test("the text table has the model-time column and a per-tool summary, sanitized", () => {
    // Mutation: print the raw tool name → the escape survives.
    const text = formatUsage(
      usageReport([
        entry("turn_start", 1000),
        asst(1100, [["c1", "sh\u001b[31mx"]]),
        msg(1200, { role: "tool", content: "a", toolCallId: "c1", durationMs: 900 }),
        u(2000),
      ]),
    );
    expect(text).toContain("model s");
    expect(text).toContain("tools: ");
    expect(text).not.toContain("\u001b");
  });
});
