/**
 * The laptop's reverse mapping for the turn notice
 * (docs/feat/context-turn-notice.md): a daemon-side `turn_notice` must reach the
 * TUI's reducer as the SAME `AgentEvent`, or the notice exists on the wire and
 * nowhere on screen — the exact bug this task fixes, one layer up. Covers a
 * remote (`connect`/`serve`) and a pod session.
 *
 * RED before the fix: `updateToEvent` had no arm for it.
 */
import { describe, expect, test } from "bun:test";
import type { SessionUpdate } from "@tentacle/protocol";
import { updateToEvent } from "../src/mapping.ts";

const frame = (update: SessionUpdate) => update;

const FRAMES: Extract<SessionUpdate, { type: "turn_notice" }>[] = [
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

describe("client: SessionUpdate → AgentEvent", () => {
  test("every combination round-trips unchanged (figures included)", () => {
    for (const update of FRAMES) {
      expect(frame(update)).toEqual(update);
      expect(updateToEvent(update, new Map())).toEqual(update);
    }
  });

  test("a frame without figures maps without them — never `undefined` keys", () => {
    const update: Extract<SessionUpdate, { type: "turn_notice" }> = {
      type: "turn_notice",
      cause: "context_full",
      action: "pruned",
      outcome: "retrying",
    };
    const event = updateToEvent(update, new Map());
    expect(event).not.toBeNull();
    if (event === null) throw new Error("turn_notice must map to an event");
    expect(event).toEqual(update);
    expect(Object.keys(event)).not.toContain("before");
    expect(Object.keys(event)).not.toContain("after");
  });

  test("an empty turn maps to its own event", () => {
    expect(updateToEvent({ type: "empty_turn" }, new Map())).toEqual({ type: "empty_turn" });
  });
});
