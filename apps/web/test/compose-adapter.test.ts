/**
 * docs/feat/web-app-chat.md §8: `session/reclaim` is NOT on the web allowlist,
 * so the page gives MY returned rows back into the field ONCE and never
 * reclaims; another device's returned rows are read-only (no Take).
 */
import { describe, expect, test } from "bun:test";
import type { QueueState } from "@tentacle/protocol";
import {
  acked,
  composeView,
  initialCompose,
  onQueueState,
  queued,
  rejected,
  unqueued,
} from "../src/compose-adapter.ts";

const ctx = { link: true, turn: true, sendNow: true, unqueue: true };

describe("compose adapter", () => {
  test("a queued row shows as my pending bubble with Edit / Send now / Cancel", () => {
    const s = queued(initialCompose, "next please", "m1");
    const view = composeView(s, ctx);
    expect(view.pending).toEqual([
      {
        id: "m1",
        text: "next please",
        mine: true,
        phase: "pending",
        actions: ["edit", "send-now", "cancel"],
      },
    ]);
  });

  test("another device's waiting row is shown, never actionable", () => {
    const s = onQueueState(
      initialCompose,
      { entries: [{ id: "x", text: "theirs" }], returned: [] },
      false,
    ).state;
    expect(composeView(s, ctx).pending).toEqual([
      { id: "x", text: "theirs", mine: false, phase: "pending", actions: [] },
    ]);
  });

  test("my returned rows come back into the field ONCE across repeated queued states", () => {
    let s = acked(queued(initialCompose, "mine", "m1"), "m1");
    const state: QueueState = {
      entries: [],
      returned: [{ id: "m1", text: "daemon words", cause: "cancelled" }],
    };
    const first = onQueueState(s, state, true);
    expect(first.giveText).toBe("mine"); // MY text, never the daemon's
    expect(first.notice).toBe("Queued message is back in the input");
    s = first.state;
    for (let i = 0; i < 3; i++) {
      const again = onQueueState(s, state, true);
      expect(again.giveText).toBe("");
      expect(again.notice).toBe("");
      s = again.state;
    }
  });

  test("no reclaim is ever emitted (the step has no reclaim list)", () => {
    const s = acked(queued(initialCompose, "mine", "m1"), "m1");
    const step = onQueueState(
      s,
      {
        entries: [],
        returned: [
          { id: "m1", text: "mine", cause: "failed" },
          { id: "o", text: "other", cause: "failed" },
        ],
      },
      false,
    );
    expect(Object.keys(step).sort()).toEqual(["giveText", "notice", "state"]);
  });

  test("another device's returned rows are listed read-only (no Take)", () => {
    const step = onQueueState(
      initialCompose,
      { entries: [], returned: [{ id: "o", text: "other", cause: "ended" }] },
      false,
    );
    expect(step.giveText).toBe("");
    expect(composeView(step.state, ctx).others).toEqual([
      { id: "o", text: "other", cause: "ended" },
    ]);
  });

  test("a refused enqueue gives the text back and drops the row; unqueue removes it", () => {
    const s = queued(initialCompose, "oops", "m1");
    const r = rejected(s, "m1");
    expect(r.text).toBe("oops");
    expect(composeView(r.state, ctx).pending).toEqual([]);
    expect(composeView(unqueued(s, ["m1"]), ctx).pending).toEqual([]);
  });
});
