import { describe, expect, test } from "bun:test";
import type { SessionUpdate, SessionUpdateParams } from "@tentacle/protocol";
import { SessionUpdateSchema } from "@tentacle/protocol";
import { classifyUpdate, stopReasonFromProtocol, updateToEvent } from "../src/mapping.ts";

describe("stopReasonFromProtocol", () => {
  test("keeps cancelled/max_iterations and collapses the rest to end_turn", () => {
    expect(stopReasonFromProtocol("cancelled")).toBe("cancelled");
    expect(stopReasonFromProtocol("max_iterations")).toBe("max_iterations");
    // docs/feat/subagent-token-budget.md T10: the child's token cap is kept, so
    // the TUI can say "token cap" rather than lie about a step cap.
    expect(stopReasonFromProtocol("max_token_budget")).toBe("max_token_budget");
    expect(stopReasonFromProtocol("end_turn")).toBe("end_turn");
    expect(stopReasonFromProtocol("error")).toBe("end_turn");
    expect(stopReasonFromProtocol("max_tokens")).toBe("end_turn");
  });
});

describe("updateToEvent", () => {
  const names = new Map<string, string>();

  test("agent_message_chunk → text", () => {
    expect(
      updateToEvent({ type: "agent_message_chunk", content: { type: "text", text: "hi" } }, names),
    ).toEqual({ type: "text", delta: "hi" });
  });

  test("tool_call records the name and reappears on the matching update", () => {
    const start = updateToEvent(
      {
        type: "tool_call",
        toolCallId: "c1",
        title: "shell",
        status: "in_progress",
        rawInput: { command: "ls" },
      },
      names,
    );
    expect(start).toEqual({
      type: "tool_start",
      id: "c1",
      name: "shell",
      arguments: '{"command":"ls"}',
    });
    const done = updateToEvent(
      {
        type: "tool_call_update",
        toolCallId: "c1",
        status: "completed",
        content: [{ type: "text", text: "ok" }],
      },
      names,
    );
    expect(done).toMatchObject({ type: "tool_result", id: "c1", name: "shell" });
    if (done?.type === "tool_result") {
      expect(done.result.content).toBe("ok");
      expect(done.result.isError).toBeUndefined();
    }
  });

  test("a diff resource is rebuilt with recomputed add/remove counts", () => {
    const update: SessionUpdate = {
      type: "tool_call_update",
      toolCallId: "c2",
      status: "completed",
      content: [
        { type: "text", text: "edited" },
        {
          type: "resource",
          uri: "diff://a.txt",
          mimeType: "text/x-diff",
          text: "@@ -1,2 +1,2 @@\n context\n-old\n+new\n",
        },
      ],
    };
    const event = updateToEvent(update, names);
    if (event?.type === "tool_result") {
      expect(event.result.details).toEqual({
        kind: "diff",
        path: "a.txt",
        patch: "@@ -1,2 +1,2 @@\n context\n-old\n+new\n",
        added: 1,
        removed: 1,
      });
    } else {
      throw new Error("expected a tool_result");
    }
  });

  test("a failed status surfaces isError", () => {
    const event = updateToEvent(
      {
        type: "tool_call_update",
        toolCallId: "c3",
        status: "failed",
        content: [{ type: "text", text: "boom" }],
      },
      names,
    );
    if (event?.type === "tool_result") {
      expect(event.result.isError).toBe(true);
    }
  });

  // docs/feat/model-artifacts.md D6 (T5.5): the card's meta rides the free `artifact` field.
  test("an `artifact` on tool_call_update becomes details {kind: artifact}, nested", () => {
    const artifact = {
      artifactId: "report",
      version: 2,
      sha256: "a".repeat(64),
      size: 1200,
      mimeType: "text/html",
      kind: "html",
      title: "report.html",
      callId: "c9",
      createdAt: 1,
    };
    const update = (extra: object): SessionUpdate => ({
      type: "tool_call_update",
      toolCallId: "c9",
      status: "completed",
      content: [{ type: "text", text: 'Presented "report.html"' }],
      ...extra,
    });
    const event = updateToEvent(update({ artifact }), names);
    expect(event?.type === "tool_result" ? event.result.details : undefined).toEqual({
      kind: "artifact",
      artifact,
    });
    expect(event?.type === "tool_result" ? event.result.content : undefined).toBe(
      'Presented "report.html"',
    );
    // An older daemon (no field): text only, no detail derived from it.
    const older = updateToEvent(update({}), names);
    expect(older?.type === "tool_result" ? older.result.details : "x").toBeUndefined();
  });

  // docs/feat/tui-spill-note.md: the spill comes from the update's field, never from the text.
  test("a spill on tool_call_update becomes result.spill; banner text alone never does", () => {
    // Mutation (red, verified): drop the spill spread in mapping.ts → the first assertion fails.
    const spill = {
      chars: 40800,
      path: ".tentacle/tool-output/x.txt",
      head: "h",
      tail: "t",
      omitted: 39600,
    };
    const banner =
      "[large shell output: full output (40800 chars) saved to .tentacle/tool-output/x.txt — read it selectively with fs_read (offset/limit) or grep; do NOT read it whole]\nh\n…[39600 characters omitted]…\nt";
    const update = (extra: object): SessionUpdate => ({
      type: "tool_call_update",
      toolCallId: "c4",
      status: "completed",
      content: [{ type: "text", text: banner }],
      ...extra,
    });
    const flagged = updateToEvent(update({ spill }), names);
    expect(flagged?.type === "tool_result" ? flagged.result.spill : undefined).toEqual(spill);
    expect(flagged?.type === "tool_result" ? flagged.result.content : undefined).toBe(banner);
    // An older daemon (no field): the banner stays text, nothing is derived from it.
    const older = updateToEvent(update({}), names);
    expect(older?.type === "tool_result" && "spill" in older.result).toBe(false);
  });

  // docs/fix/tool-duration.md: the daemon's duration rides beside the result, never inside it.
  test("a durationMs on tool_call_update becomes the event's durationMs; none → no key", () => {
    // Mutation (red, verified): drop the durationMs spread in mapping.ts → the first assertion fails.
    const update = (extra: object): SessionUpdate => ({
      type: "tool_call_update",
      toolCallId: "c4",
      status: "completed",
      content: [{ type: "text", text: "ok" }],
      ...extra,
    });
    const timed = updateToEvent(update({ durationMs: 0 }), names);
    expect(timed?.type === "tool_result" ? timed.durationMs : undefined).toBe(0);
    expect(timed?.type === "tool_result" && "durationMs" in timed.result).toBe(false);
    const plain = updateToEvent(update({}), names);
    expect(plain?.type === "tool_result" && "durationMs" in plain).toBe(false);
  });

  test("agent_usage → usage; plan is ignored", () => {
    expect(
      updateToEvent({ type: "agent_usage", promptTokens: 4, completionTokens: 1 }, names),
    ).toEqual({
      type: "usage",
      usage: { promptTokens: 4, completionTokens: 1 },
    });
    expect(updateToEvent({ type: "plan", entries: [] }, names)).toBeNull();
  });

  test("background_exit → background_exit event", () => {
    expect(
      updateToEvent(
        { type: "background_exit", jobId: "j1", command: "sleep 1", status: "exited", exitCode: 0 },
        names,
      ),
    ).toEqual({
      type: "background_exit",
      jobId: "j1",
      command: "sleep 1",
      status: "exited",
      exitCode: 0,
    });
  });
});

describe("classifyUpdate (event classes: unknown display is 'unsupported', fail loudly otherwise)", () => {
  const frame = (update: unknown, mandatory?: true): SessionUpdateParams =>
    ({
      sessionId: "s1",
      seq: 3,
      ...(mandatory ? { mandatory } : {}),
      update,
    }) as SessionUpdateParams;

  test("a valid known update is handled", () => {
    const update: SessionUpdate = { type: "steer", text: "x" };
    expect(classifyUpdate(frame(update))).toEqual({ kind: "update", update });
  });

  test("an unknown display update is 'unsupported' (never thrown, never silent)", () => {
    expect(classifyUpdate(frame({ type: "progress", pct: 3 }))).toEqual({
      kind: "unsupported",
      type: "progress",
    });
  });

  test("an unknown mandatory update is an error that says to update the client", () => {
    const r = classifyUpdate(frame({ type: "future_mandatory" }, true));
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.error.message).toMatch(/future_mandatory.*newer/);
  });

  test("a known type that fails its member is an error, even without the mandatory flag", () => {
    const r = classifyUpdate(frame({ type: "agent_message_chunk" }));
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.error.message).toMatch(/malformed agent_message_chunk/);
  });

  test("an Object.prototype key is unknown, not known ('unsupported', not 'malformed')", () => {
    expect(classifyUpdate(frame({ type: "toString" }))).toEqual({
      kind: "unsupported",
      type: "toString",
    });
  });

  test("the DSML re-ask notice is a KNOWN display kind here, mapped to its own event", () => {
    const update: SessionUpdate = { type: "dsml_leak", text: "use the tool mechanism" };
    expect(classifyUpdate(frame(update))).toEqual({ kind: "update", update });
    expect(updateToEvent(update, new Map())).toEqual({
      type: "dsml_leak",
      text: "use the tool mechanism",
    });
    // `context_note` did NOT grow a member for it (an older client would call
    // that `malformed context_note`, docs/fix/deepseek-dsml-leak.md MEDIUM-1).
    expect(
      SessionUpdateSchema.safeParse({ type: "context_note", text: "x", reason: "leaked_tool_call" })
        .success,
    ).toBe(false);
  });

  test("the sensors privacy notice is a KNOWN display kind here, mapped to its own event", () => {
    const update: SessionUpdate = { type: "privacy_notice", text: "Sensors carry health data" };
    expect(classifyUpdate(frame(update))).toEqual({ kind: "update", update });
    expect(updateToEvent(update, new Map())).toEqual({
      type: "privacy_notice",
      text: "Sensors carry health data",
    });
  });
});

describe("hook resource blocks (H1)", () => {
  const result = (content: unknown[]) => {
    const event = updateToEvent(
      { type: "tool_call_update", toolCallId: "h1", status: "failed", content } as SessionUpdate,
      new Map([["h1", "shell"]]),
    );
    return event?.type === "tool_result" ? event.result : undefined;
  };

  test("a hook:// block becomes result.hook; the reason comes from its text", () => {
    expect(
      result([
        { type: "text", text: "Blocked by a hook: `shell` was not run. Reason: no rm" },
        {
          type: "resource",
          uri: "hook://blocked/no-rm",
          mimeType: "application/x-tentacle-hook",
          text: "no rm",
        },
      ])?.hook,
    ).toEqual({ action: "blocked", name: "no-rm", reason: "no rm" });
  });

  test("a name containing / is split on the first / only; no text → no reason", () => {
    expect(result([{ type: "resource", uri: "hook://modified/team/fmt" }])?.hook).toEqual({
      action: "modified",
      name: "team/fmt",
    });
  });

  test("content without a hook block (an older daemon) yields no hook", () => {
    expect(result([{ type: "text", text: "ok" }])).not.toHaveProperty("hook");
  });

  test("a malformed hook uri is ignored", () => {
    expect(result([{ type: "resource", uri: "hook://exploded/x" }])).not.toHaveProperty("hook");
  });
});

describe("updateToEvent: tool_progress (docs/feat/subagent-progress-wire.md)", () => {
  const names = new Map<string, string>();
  const cases: [SessionUpdate, unknown][] = [
    [
      {
        type: "tool_progress",
        toolCallId: "c1",
        kind: "subagent_start",
        agentType: "explore",
        description: "find",
      },
      { type: "subagent_start", id: "c1", agentType: "explore", description: "find" },
    ],
    [
      { type: "tool_progress", toolCallId: "c1", kind: "subagent_tool", label: "Read a.ts" },
      { type: "subagent_tool", id: "c1", label: "Read a.ts" },
    ],
    [
      {
        type: "tool_progress",
        toolCallId: "c1",
        kind: "subagent_usage",
        promptTokens: 9,
        completionTokens: 2,
      },
      { type: "subagent_usage", id: "c1", promptTokens: 9, completionTokens: 2 },
    ],
    [
      {
        type: "tool_progress",
        toolCallId: "c1",
        kind: "subagent_end",
        toolUses: 3,
        stopReason: "end_turn",
      },
      { type: "subagent_end", id: "c1", toolUses: 3, stopReason: "end_turn" },
    ],
  ];

  test("each kind maps back to the AgentEvent the daemon started from", () => {
    for (const [update, event] of cases) {
      expect(updateToEvent(update, names)).toEqual(event as never);
    }
  });

  test("a pod's text is sanitized: control characters (terminal escapes, newlines) become spaces, length is capped", () => {
    const label = updateToEvent(
      {
        type: "tool_progress",
        toolCallId: "c1",
        kind: "subagent_tool",
        label: "a\u001b[31mred\nline",
      },
      names,
    );
    expect(label).toEqual({ type: "subagent_tool", id: "c1", label: "a [31mred line" });
    const long = updateToEvent(
      { type: "tool_progress", toolCallId: "c1", kind: "subagent_tool", label: "x".repeat(5000) },
      names,
    );
    expect(long?.type === "subagent_tool" ? long.label.length : -1).toBe(200);
  });

  test("tool_call_phase: queued / running map back to tool_phase; an unknown phase → null (T-W)", () => {
    for (const phase of ["queued", "running"] as const) {
      expect(updateToEvent({ type: "tool_call_phase", toolCallId: "c1", phase }, names)).toEqual({
        type: "tool_phase",
        id: "c1",
        phase,
      });
    }
    expect(
      updateToEvent({ type: "tool_call_phase", toolCallId: "c1", phase: "later" }, names),
    ).toBeNull();
  });

  test("an unknown kind, or a known kind missing its fields, is ignored (null), never thrown", () => {
    const bad: SessionUpdate[] = [
      { type: "tool_progress", toolCallId: "c1", kind: "from_the_future" },
      { type: "tool_progress", toolCallId: "c1", kind: "subagent_tool" },
      { type: "tool_progress", toolCallId: "c1", kind: "subagent_usage", promptTokens: 1 },
      { type: "tool_progress", toolCallId: "c1", kind: "subagent_end", toolUses: 1 },
      { type: "tool_progress", toolCallId: "c1", kind: "subagent_start", agentType: "x" },
    ];
    for (const update of bad) {
      expect(updateToEvent(update, names)).toBeNull();
    }
  });
});

describe("updateToEvent: history_repaired (docs/feat/history-validity-invariant.md)", () => {
  test("maps the update field by field", () => {
    expect(
      updateToEvent(
        { type: "history_repaired", invalidArguments: 2, unansweredCalls: 1, orphanResults: 0 },
        new Map(),
      ),
    ).toEqual({
      type: "history_repaired",
      invalidArguments: 2,
      unansweredCalls: 1,
      orphanResults: 0,
    });
  });
});

describe("attachments-mid-turn: a steer's refs reach a second client (docs/feat/attachments-mid-turn.md D3)", () => {
  const names = new Map<string, string>();
  const ref = { id: "a".repeat(64), mimeType: "image/png", size: 3, name: "shot.png" };
  const media = { kind: "image", name: "shot.png" };

  test("updateToEvent keeps the steer's attachments/media (never stripped)", () => {
    const event = updateToEvent(
      {
        type: "steer",
        text: "what is this?",
        id: "q1",
        attachments: [ref],
        media: [media],
      },
      names,
    );
    expect(event).toEqual({
      type: "steer",
      text: "what is this?",
      id: "q1",
      attachments: [ref],
      media: [media],
    });
  });

  test("a text-only steer carries neither field (an older daemon's frame)", () => {
    expect(updateToEvent({ type: "steer", text: "x" }, names)).toEqual({
      type: "steer",
      text: "x",
    });
  });
});
