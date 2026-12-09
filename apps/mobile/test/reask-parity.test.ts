/**
 * The cut-reply line's life (D13), the discarded reply (D9) and the hidden
 * history repair (D1), folded by BOTH frontends from the same events
 * (docs/feat/notices-wording.md).
 */
import { describe, expect, test } from "bun:test";
import type { SessionEvent } from "@tentacle/client";
import {
  type DisplayState,
  applyEvent,
  failTurn,
  initialState,
  startTurn,
} from "../../../packages/tui/src/state.ts";
import { type State, apply, initialState as phoneInitial } from "../src/transcript.ts";

type Ending = "end_turn" | "cancelled" | "failed";

const CUT: SessionEvent = {
  type: "turn_notice",
  cause: "output_limit",
  action: "continue",
  outcome: "retrying",
};
const CUT_AGAIN: SessionEvent = {
  type: "turn_notice",
  cause: "output_limit",
  action: "none",
  outcome: "failed",
};
const DROPPED: SessionEvent = {
  type: "turn_notice",
  cause: "stream_cut",
  action: "none",
  outcome: "failed",
};
const text = (delta: string): SessionEvent => ({ type: "text", delta });
const CALL = {
  type: "tool_start",
  id: "c1",
  name: "shell",
  arguments: "{}",
} as unknown as SessionEvent;

interface Line {
  readonly kind: string;
  readonly text?: string;
  readonly level?: string;
  readonly detail?: string;
}

const line = (row: Line): Line => ({
  kind: row.kind,
  ...(row.kind === "notice" || row.kind === "assistant" ? { text: row.text } : {}),
  ...(row.level === undefined ? {} : { level: row.level }),
  ...(row.detail === undefined ? {} : { detail: row.detail }),
});

function tui(events: readonly SessionEvent[], ending?: Ending): Line[] {
  let s: DisplayState = startTurn(initialState, "q", 1);
  for (const event of events) {
    s = applyEvent(s, event as never, 1);
  }
  if (ending === "failed") {
    s = failTurn(s, "boom", 1);
  } else if (ending !== undefined) {
    s = applyEvent(s, { type: "turn_end", reason: ending }, 1);
  }
  return s.items.slice(1).map((item) => line(item as Line));
}

function phone(events: readonly SessionEvent[], ending?: Ending): Line[] {
  let s: State = apply(phoneInitial, { type: "turn_started", turnId: "t1", own: true });
  s = apply(s, { type: "own_prompt", text: "q" } as never);
  for (const event of events) {
    s = apply(s, event as never);
  }
  if (ending !== undefined) {
    s = apply(s, {
      type: "turn_ended",
      turnId: "t1",
      outcome: ending === "end_turn" ? "ended" : ending,
      ...(ending === "failed" ? { error: "boom" } : {}),
    } as never);
  }
  return s.rows
    .filter((row) => row.kind !== "user" && row.kind !== "reasoning")
    .map((row) => line(row as Line));
}

const LIVE: Line = { kind: "notice", text: "Reply cut · asking it to continue" };
const LEFT: Line = {
  kind: "notice",
  text: "Reply cut at the output limit",
  level: "warn",
  detail: "this answer is incomplete — ask it to continue",
};

for (const [surface, fold] of [
  ["terminal", tui],
  ["phone", phone],
] as const) {
  describe(`the cut reply on the ${surface}`, () => {
    test("while the retry runs it is one info line", () => {
      expect(fold([text("partial"), CUT]).filter((l) => l.kind === "notice")).toEqual([LIVE]);
    });

    test("the completed answer removes it, wherever it is", () => {
      const out = fold([text("partial"), CUT, text(" rest"), CALL, text("done")], "end_turn");
      expect(out.filter((l) => l.kind === "notice")).toEqual([]);
    });

    test("cut again: one warning, in the same place", () => {
      const out = fold([text("partial"), CUT, text(" more"), CUT_AGAIN], "end_turn");
      expect(out.map((l) => l.kind)).toEqual(["assistant", "notice", "assistant"]);
      expect(out[1]).toEqual({
        kind: "notice",
        text: "Reply cut twice at the output limit",
        level: "warn",
        detail: "this answer is incomplete",
      });
    });

    test("a cancelled turn turns the line into the warning", () => {
      expect(fold([text("partial"), CUT], "cancelled").filter((l) => l.kind === "notice")).toEqual([
        LEFT,
      ]);
    });

    test("a failed turn turns it into the warning too", () => {
      expect(fold([text("partial"), CUT], "failed").filter((l) => l.kind === "notice")[0]).toEqual(
        LEFT,
      );
    });

    test("a cut later in the turn is appended, not merged", () => {
      const out = fold([text("partial"), CUT, text(" rest"), CALL, text("x"), CUT_AGAIN]);
      expect(out.filter((l) => l.kind === "notice")).toEqual([LIVE, LEFT]);
    });

    test("a dropped connection and the failed turn are ONE line", () => {
      expect(fold([text("partial"), DROPPED], "failed").filter((l) => l.kind === "notice")).toEqual(
        [
          {
            kind: "notice",
            text: "Connection to the model dropped",
            level: "warn",
            detail: "answer incomplete",
          },
        ],
      );
    });

    test("a discarded reply's text goes, and nothing is said (D9)", () => {
      const out = fold([
        text("earlier"),
        CALL,
        text("LEAKED"),
        { type: "dsml_leak", text: "note for the model" },
      ]);
      expect(out.map((l) => l.kind)).toEqual(["assistant", "tool"]);
      expect(out[0]?.text).toBe("earlier");
    });

    test("a discarded reply that streamed nothing is a no-op", () => {
      expect(fold([{ type: "dsml_leak", text: "note for the model" }])).toEqual([]);
    });

    test("a repaired history is not shown (D1)", () => {
      expect(
        fold([
          { type: "history_repaired", invalidArguments: 1, unansweredCalls: 0, orphanResults: 0 },
        ]),
      ).toEqual([]);
    });

    test("a prune that made room is ONE info row, figures included", () => {
      const out = fold([
        {
          type: "turn_notice",
          cause: "context_full",
          action: "pruned",
          outcome: "retrying",
          before: 118_000,
          after: 92_000,
        },
      ]);
      expect(out).toEqual([{ kind: "notice", text: "Context trimmed · 118k → 92k tokens" }]);
    });

    test("a compaction adds NO row: the barrier separator draws it", () => {
      const out = fold([
        {
          type: "turn_notice",
          cause: "context_full",
          action: "compacted",
          outcome: "retrying",
          before: 126_000,
          after: 14_000,
        },
      ]);
      expect(out).toEqual([]);
    });
  });
}
