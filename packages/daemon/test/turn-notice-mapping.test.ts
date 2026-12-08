/**
 * Both ends of the turn notice, round-tripped through the wire
 * (docs/feat/context-turn-notice.md; AGENTS §7: a new `session/update` variant
 * needs a union member AND its reverse mapping).
 *
 * RED before the fix: the event and the update did not exist, so both
 * directions had no arm at all.
 */
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@tentacle/agent";
import { KNOWN_UPDATE_TYPES, SessionUpdateSchema, UPDATE_CLASS } from "@tentacle/protocol";
import { eventToUpdate, toUpdateParams } from "../src/mapping.ts";

const EVENTS: Extract<AgentEvent, { type: "turn_notice" }>[] = [
  { type: "turn_notice", cause: "stream_cut", action: "none", outcome: "failed" },
  { type: "turn_notice", cause: "output_limit", action: "none", outcome: "failed" },
  { type: "turn_notice", cause: "output_limit", action: "continue", outcome: "retrying" },
  {
    type: "turn_notice",
    cause: "context_full",
    action: "pruned",
    outcome: "retrying",
    before: 118_000,
    after: 92_000,
  },
  {
    type: "turn_notice",
    cause: "context_full",
    action: "compacted",
    outcome: "retrying",
    before: 126_000,
    after: 14_000,
  },
];

describe("daemon: AgentEvent → SessionUpdate", () => {
  test("every combination is its own display kind, figures carried", () => {
    for (const event of EVENTS) {
      expect(eventToUpdate(event)).toEqual(event);
    }
    expect(UPDATE_CLASS.turn_notice).toBe("display");
  });

  test("a failed ladder emits no notice — so no arm invents one", () => {
    // `ContextFullError` is the failure line (D3); the mapping has nothing to
    // add for it. This pins the wire side of that decision.
    expect(UPDATE_CLASS.turn_notice).toBe("display");
    expect(KNOWN_UPDATE_TYPES).not.toContain("truncated_reply");
  });

  test("an empty turn is its own display kind", () => {
    expect(eventToUpdate({ type: "empty_turn" })).toEqual({ type: "empty_turn" });
    expect(UPDATE_CLASS.empty_turn).toBe("display");
  });

  test("every frame passes the wire schema, and nothing waits on it", () => {
    for (const event of EVENTS) {
      const update = eventToUpdate(event);
      expect(update).not.toBeNull();
      if (update === null) throw new Error("turn_notice must map to an update");
      expect(SessionUpdateSchema.safeParse(update).success).toBe(true);
      expect(KNOWN_UPDATE_TYPES).toContain(update.type);
      const params = toUpdateParams("s1", 3, update);
      expect(params.update).toEqual(update);
      // Nothing waits on a notice.
      expect(params.mandatory).toBeUndefined();
    }
  });
});
