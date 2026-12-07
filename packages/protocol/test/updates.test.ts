import { describe, expect, test } from "bun:test";
import {
  ContextNoteSchema,
  PROTOCOL_VERSION,
  SessionUpdateParamsSchema,
  SessionUpdateSchema,
  UPDATE_CLASS,
  isKnownUpdateType,
} from "../src/index.ts";

describe("session/update payloads", () => {
  const variants = [
    { type: "agent_message_chunk", content: { type: "text", text: "hello" } },
    { type: "agent_thought_chunk", content: { type: "text", text: "thinking" } },
    { type: "tool_call", toolCallId: "t1", title: "read file", status: "pending" },
    {
      type: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      content: [{ type: "text", text: "done" }],
    },
    { type: "plan", entries: [{ content: "step 1", status: "in_progress" }] },
    { type: "background_exit", jobId: "j1", command: "ls", status: "exited", exitCode: 0 },
    { type: "steer", text: "also do X" },
    {
      type: "tool_progress",
      toolCallId: "t1",
      kind: "subagent_start",
      agentType: "explore",
      description: "d",
    },
    { type: "tool_progress", toolCallId: "t1", kind: "subagent_tool", label: "Read a.ts" },
    {
      type: "tool_progress",
      toolCallId: "t1",
      kind: "subagent_usage",
      promptTokens: 1,
      completionTokens: 2,
    },
    {
      type: "tool_progress",
      toolCallId: "t1",
      kind: "subagent_end",
      toolUses: 1,
      stopReason: "end_turn",
    },
    { type: "tool_progress", toolCallId: "t1", kind: "some_future_kind" },
    { type: "turn_start", turnId: "t1", prompt: "go" },
    { type: "turn_end", turnId: "t1", stopReason: "end_turn" },
    { type: "turn_end", turnId: "t1", stopReason: "error", error: { message: "boom" } },
  ];

  test("every update variant parses", () => {
    for (const v of variants) {
      expect(SessionUpdateSchema.safeParse(v).success).toBe(true);
    }
  });

  test("the discriminated union selects the right member", () => {
    const parsed = SessionUpdateSchema.parse({
      type: "tool_call",
      toolCallId: "t9",
      title: "run",
      status: "in_progress",
    });
    expect(parsed.type).toBe("tool_call");
    if (parsed.type === "tool_call") {
      expect(parsed.toolCallId).toBe("t9");
    }
  });

  test("the discriminated union selects the steer member", () => {
    const parsed = SessionUpdateSchema.parse({ type: "steer", text: "also do X" });
    expect(parsed.type).toBe("steer");
    if (parsed.type === "steer") {
      expect(parsed.text).toBe("also do X");
    }
    // The wrapped notification params carry it too.
    const wrapped = SessionUpdateParamsSchema.safeParse({
      sessionId: "s1",
      seq: 1,
      update: { type: "steer", text: "also do X" },
    });
    expect(wrapped.success).toBe(true);
  });

  test("rejects an unknown update type", () => {
    expect(SessionUpdateSchema.safeParse({ type: "mystery" }).success).toBe(false);
  });

  test("rejects an invalid tool-call status", () => {
    expect(
      SessionUpdateSchema.safeParse({
        type: "tool_call",
        toolCallId: "t",
        title: "x",
        status: "weird",
      }).success,
    ).toBe(false);
  });

  test("notification params wrap sessionId + update", () => {
    const r = SessionUpdateParamsSchema.safeParse({
      sessionId: "s1",
      seq: 1,
      update: { type: "agent_message_chunk", content: { type: "text", text: "x" } },
    });
    expect(r.success).toBe(true);
  });
});

describe("session/update frame (event classes, catch-all, required seq)", () => {
  const frame = (extra: Record<string, unknown>) => ({ sessionId: "s1", seq: 4, ...extra });

  test("an unknown display event is accepted (skipped by the client, its seq still counts)", () => {
    const r = SessionUpdateParamsSchema.safeParse(frame({ update: { type: "progress", pct: 3 } }));
    expect(r.success).toBe(true);
    expect(r.success && r.data.seq).toBe(4);
  });

  test("an unknown mandatory event is accepted with its flag (the client fails loudly)", () => {
    const r = SessionUpdateParamsSchema.safeParse(
      frame({ mandatory: true, update: { type: "future_mandatory", id: "p" } }),
    );
    expect(r.success && r.data.mandatory).toBe(true);
  });

  test("seq is required", () => {
    const r = SessionUpdateParamsSchema.safeParse({
      sessionId: "s1",
      update: { type: "steer", text: "x" },
    });
    expect(r.success).toBe(false);
  });

  test("mandatory has one encoding: true or absent, never false", () => {
    const r = SessionUpdateParamsSchema.safeParse(
      frame({ mandatory: false, update: { type: "steer", text: "x" } }),
    );
    expect(r.success).toBe(false);
  });

  test("a valid known event still parses as its member, not as the catch-all", () => {
    const r = SessionUpdateParamsSchema.safeParse(
      frame({ update: { type: "agent_message_chunk", content: { type: "text", text: "hi" } } }),
    );
    // The catch-all keeps only `type`; the member keeps `content`.
    expect(r.success && r.data.update).toEqual({
      type: "agent_message_chunk",
      content: { type: "text", text: "hi" },
    });
  });

  test("an empty type is rejected even by the catch-all", () => {
    expect(SessionUpdateParamsSchema.safeParse(frame({ update: { type: "" } })).success).toBe(
      false,
    );
  });

  test("the turn bracket, the history barrier and the close are mandatory, everything else display", () => {
    // A client that cannot act on turn_start/turn_end would hang the turn; one
    // that skips history_replaced would apply updates over a stale history; one
    // that skips session_closed would show a dead session as live; one that skips a
    // permission event would leave a suspended turn unanswerable (or a stale dialog).
    const mandatory = Object.entries(UPDATE_CLASS)
      .filter(([, c]) => c === "mandatory")
      .map(([t]) => t)
      .sort();
    expect(mandatory).toEqual([
      "history_replaced",
      "permission_resolved",
      "session_closed",
      "turn_end",
      "turn_start",
    ]);
  });

  test("turn_end carries a valid stop reason and a turnId", () => {
    const bad = [
      { type: "turn_end", stopReason: "end_turn" },
      { type: "turn_end", turnId: "", stopReason: "end_turn" },
      { type: "turn_end", turnId: "t", stopReason: "nope" },
      { type: "turn_end", turnId: "t", stopReason: "error", error: {} },
      { type: "turn_start", turnId: "t" },
    ];
    for (const u of bad) expect(SessionUpdateSchema.safeParse(u).success).toBe(false);
  });

  test("every known type has a class; only own keys count as known", () => {
    for (const type of Object.keys(UPDATE_CLASS)) expect(isKnownUpdateType(type)).toBe(true);
    for (const v of ["progress", "toString", "__proto__", "constructor", "hasOwnProperty"]) {
      expect(isKnownUpdateType(v)).toBe(false);
    }
  });
});

describe("context_note reason 'hook' (docs/feat/hooks-turn.md)", () => {
  test("is accepted, and the version is bumped (an old client's enum rejects it)", () => {
    const note = { type: "context_note", text: "[hook turn_end] again", reason: "hook" };
    expect(ContextNoteSchema.safeParse(note).success).toBe(true);
    expect(SessionUpdateSchema.safeParse(note).success).toBe(true);
    expect(ContextNoteSchema.safeParse({ ...note, reason: "other" }).success).toBe(false);
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(9);
  });
});

describe("history_replaced reason 'context_reset' (docs/feat/context-reset-barrier.md)", () => {
  test("parses, stays mandatory, and bumps the version (an older client's enum rejects it)", () => {
    const barrier = { type: "history_replaced", reason: "context_reset" };
    expect(SessionUpdateSchema.safeParse(barrier).success).toBe(true);
    expect(SessionUpdateSchema.safeParse({ ...barrier, reason: "other" }).success).toBe(false);
    expect(UPDATE_CLASS.history_replaced).toBe("mandatory");
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(12);
  });
});

describe("tool_progress (docs/feat/subagent-progress-wire.md)", () => {
  test("is a display update: an older client skips it", () => {
    expect(UPDATE_CLASS.tool_progress).toBe("display");
  });

  test("kind is a free string, unknown fields are stripped, a counter must be a non-negative int", () => {
    const ok = SessionUpdateSchema.safeParse({
      type: "tool_progress",
      toolCallId: "t1",
      kind: "from_the_future",
      extra: 1,
    });
    expect(ok.success).toBe(true);
    expect(ok.success && "extra" in ok.data).toBe(false);
    const bad = SessionUpdateSchema.safeParse({
      type: "tool_progress",
      toolCallId: "t1",
      kind: "subagent_usage",
      promptTokens: -1,
      completionTokens: 0,
    });
    expect(bad.success).toBe(false);
  });
});

describe("privacy_notice (docs/feat/mobile-sensors-tools.md D5)", () => {
  test("is a display update carrying its text: no version bump", () => {
    const event = { type: "privacy_notice", text: "Sensors can carry health data" };
    expect(SessionUpdateSchema.safeParse(event).success).toBe(true);
    expect(SessionUpdateSchema.safeParse({ type: "privacy_notice" }).success).toBe(false);
    expect(UPDATE_CLASS.privacy_notice).toBe("display");
  });
});

describe("history_repaired (docs/feat/history-validity-invariant.md, Part C)", () => {
  test("parses, is display-class, and does NOT bump the version", () => {
    const event = {
      type: "history_repaired",
      invalidArguments: 1,
      unansweredCalls: 0,
      orphanResults: 0,
    };
    expect(SessionUpdateSchema.safeParse(event).success).toBe(true);
    expect(UPDATE_CLASS.history_repaired).toBe("display");
    // Display only: an older client skips an unknown display kind (§7), so no bump
    // by this task. A FLOOR, not the exact number — that is assigned at merge
    // (docs/feat/protocol-version-at-merge.md), so this never needs editing again.
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(24);
  });

  test("rejects a negative or non-integer count", () => {
    for (const bad of [
      { type: "history_repaired", invalidArguments: -1, unansweredCalls: 0, orphanResults: 0 },
      { type: "history_repaired", invalidArguments: 0, unansweredCalls: 1.5, orphanResults: 0 },
    ]) {
      expect(SessionUpdateSchema.safeParse(bad).success).toBe(false);
    }
  });
});
