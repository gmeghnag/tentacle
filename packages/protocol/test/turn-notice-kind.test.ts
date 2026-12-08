/**
 * The turn notice is a DISPLAY kind, so no `PROTOCOL_VERSION` bump
 * (docs/feat/context-turn-notice.md; AGENTS §7 "display: free to add").
 *
 * The trap this pins — the same one `dsml-leak-kind.test.ts` pins for its own
 * notice — is emitting it as a new `context_note.reason`: an older client then
 * sees a KNOWN kind whose member fails its schema and reports `malformed
 * context_note` mid-turn, an error. A new display KIND is skipped as
 * `unsupported` instead, once.
 *
 * `turn_notice` SUPERSEDES `truncated_reply` (D2): the old kind is gone, so its
 * frames no longer parse — that removal is the breaking half, carried by
 * `protocol.d/context-turn-notice.md`.
 */
import { describe, expect, test } from "bun:test";
import {
  KNOWN_UPDATE_TYPES,
  PROTOCOL_VERSION,
  SessionUpdateOrUnknownSchema,
  SessionUpdateSchema,
  UPDATE_CLASS,
  UnknownSessionUpdateSchema,
  clientSupportsUpdate,
} from "../src/index.ts";

const FRAMES = [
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

describe("the turn notice is its own display KIND", () => {
  test("this build knows it: in the union, class display", () => {
    for (const frame of FRAMES) {
      expect(SessionUpdateSchema.safeParse(frame).success).toBe(true);
    }
    expect(UPDATE_CLASS.turn_notice).toBe("display");
    expect(KNOWN_UPDATE_TYPES).toContain("turn_notice");
    // Superseded end to end (D2): the old kind is not a member any more.
    expect(KNOWN_UPDATE_TYPES).not.toContain("truncated_reply");
  });

  test("no protocol bump from this kind: display is free to add", () => {
    // Display only, so no bump by this kind (AGENTS §7). A FLOOR: the exact
    // number is assigned at merge (docs/feat/protocol-version-at-merge.md).
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(23);
  });

  test("`context_note` keeps an OLDER client's reason enum: no member was added", () => {
    for (const reason of ["continue", "background_exit", "hook"]) {
      expect(
        SessionUpdateSchema.safeParse({ type: "context_note", text: "x", reason }).success,
      ).toBe(true);
    }
    for (const reason of ["turn_notice", "truncated_reply", "empty_turn", "length", "cut"]) {
      expect(
        SessionUpdateSchema.safeParse({ type: "context_note", text: "x", reason }).success,
      ).toBe(false);
    }
  });

  test("an OLDER client skips it as `unsupported`, never fails on it", () => {
    const older = KNOWN_UPDATE_TYPES.filter((type) => type !== "turn_notice");
    for (const frame of FRAMES) {
      expect(clientSupportsUpdate(older, frame.type)).toBe(false);
      expect(UnknownSessionUpdateSchema.safeParse(frame).success).toBe(true);
      expect(SessionUpdateOrUnknownSchema.safeParse(frame).success).toBe(true);
    }
  });

  test("the removed `truncated_reply` no longer parses", () => {
    expect(
      SessionUpdateSchema.safeParse({ type: "truncated_reply", reason: "length" }).success,
    ).toBe(false);
    expect(UnknownSessionUpdateSchema.safeParse({ type: "truncated_reply" }).success).toBe(true);
  });

  test("a turn_notice needs all three facts: a missing or unknown one is malformed", () => {
    // A KNOWN tag with a bad member is `malformed` (an error) — the closed
    // enums are on purpose (D3 decision 3: growth is a noted break).
    expect(SessionUpdateSchema.safeParse({ type: "turn_notice" }).success).toBe(false);
    expect(
      SessionUpdateSchema.safeParse({
        type: "turn_notice",
        cause: "x",
        action: "none",
        outcome: "failed",
      }).success,
    ).toBe(false);
    // An incoherent-but-well-formed combo (a cause with an action it never
    // takes) PARSES: the wire validates the closed enums, and `describeNotice`
    // is total over every combination (D4). Only a value OUTSIDE them is bad.
    expect(
      SessionUpdateSchema.safeParse({
        type: "turn_notice",
        cause: "stream_cut",
        action: "pruned",
        outcome: "failed",
      }).success,
    ).toBe(true);
    expect(
      SessionUpdateSchema.safeParse({
        type: "turn_notice",
        cause: "stream_cut",
        action: "none",
        outcome: "maybe",
      }).success,
    ).toBe(false);
    expect(
      SessionUpdateSchema.safeParse({
        type: "turn_notice",
        cause: "context_full",
        action: "pruned",
        outcome: "retrying",
        before: -1,
      }).success,
    ).toBe(false);
  });

  test("`before`/`after` are OPTIONAL: a frame without figures still parses", () => {
    expect(
      SessionUpdateSchema.safeParse({
        type: "turn_notice",
        cause: "context_full",
        action: "pruned",
        outcome: "retrying",
      }).success,
    ).toBe(true);
  });

  test("an extra field is stripped, never refused (strip schema, AGENTS §7)", () => {
    const parsed = SessionUpdateSchema.safeParse({
      type: "turn_notice",
      cause: "stream_cut",
      action: "none",
      outcome: "failed",
      fromTheFuture: "x",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data).toEqual({
      type: "turn_notice",
      cause: "stream_cut",
      action: "none",
      outcome: "failed",
    });
  });
});
