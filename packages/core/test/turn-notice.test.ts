/**
 * ONE typed fact for every "the reply was cut / the context was trimmed" notice
 * (docs/eval/context-exhaustion.md slice 5, docs/feat/context-turn-notice.md).
 *
 * The describer is TOTAL: every cause × action × outcome has words, so no
 * frontend can fall through to `undefined` or print `NaN → NaN` (the failure
 * mode the closed enums can still reach with a missing figure).
 *
 * RED before the fix: `turn_notice` and `describeNotice` did not exist; the
 * skeleton that did only knew the cut causes, so every `context_full` row was
 * blank of its figures.
 */
import { describe, expect, test } from "bun:test";
import { type Notice, formatTokens, info, truncationNotice, warning } from "../src/index.ts";
import {
  type NoticeAction,
  type NoticeCause,
  type NoticeOutcome,
  type TurnNotice,
  describeNotice,
  noticeRow,
} from "../src/turn-notice.ts";

const CAUSES: readonly NoticeCause[] = ["output_limit", "stream_cut", "context_full"];
const ACTIONS: readonly NoticeAction[] = ["continue", "pruned", "compacted", "none"];
const OUTCOMES: readonly NoticeOutcome[] = ["retrying", "failed"];

const all = (): TurnNotice[] => {
  const out: TurnNotice[] = [];
  for (const cause of CAUSES) {
    for (const action of ACTIONS) {
      for (const outcome of OUTCOMES) {
        out.push({ cause, action, outcome });
      }
    }
  }
  return out;
};

const combos = (): string[] =>
  all().flatMap((n) => [
    `${n.cause}/${n.action}/${n.outcome} answered`,
    `${n.cause}/${n.action}/${n.outcome} empty`,
    `${n.cause}/${n.action}/${n.outcome} again`,
  ]);

const textOf = (n: Notice | null): string =>
  n === null ? "" : `${n.level} ${n.text} ${n.detail ?? ""}`;

describe("describeNotice is TOTAL over the closed enums", () => {
  test("every combo, answered/empty/again: non-empty short AND full, no undefined/NaN", () => {
    for (const n of all()) {
      for (const ctx of [
        { answered: true },
        { answered: false },
        { answered: true, again: true },
        { answered: false, again: true },
      ]) {
        const { short, full } = describeNotice(n, ctx);
        expect(short.text.trim().length).toBeGreaterThan(0);
        expect(full.trim().length).toBeGreaterThan(0);
        expect(textOf(short)).not.toContain("undefined");
        expect(textOf(short)).not.toContain("NaN");
        expect(full).not.toContain("undefined");
        expect(full).not.toContain("NaN");
      }
    }
  });

  test("the combo list covers 3 × 4 × 2 × 3", () => {
    expect(combos()).toHaveLength(3 * 4 * 2 * 3);
  });
});

describe("the cut causes keep today's wording EXACTLY (the parity table)", () => {
  const cases: readonly TurnNotice[] = [
    { cause: "output_limit", action: "continue", outcome: "retrying" },
    { cause: "output_limit", action: "none", outcome: "failed" },
    { cause: "output_limit", action: "continue", outcome: "failed" },
    { cause: "stream_cut", action: "none", outcome: "failed" },
    { cause: "stream_cut", action: "continue", outcome: "retrying" },
  ];
  for (const n of cases) {
    for (const ctx of [
      { answered: true },
      { answered: false },
      { answered: true, again: true },
      { answered: false, again: true },
    ]) {
      const reason = n.cause === "stream_cut" ? "cut" : "length";
      expect(describeNotice(n, ctx).short).toEqual(
        truncationNotice(reason, {
          answered: ctx.answered,
          retrying: n.outcome === "retrying",
          ...(ctx.again === true ? { again: true } : {}),
        }),
      );
    }
  }

  test("an incoherent cut action still falls back to its cause's sentence", () => {
    const trimmed: TurnNotice = { cause: "output_limit", action: "pruned", outcome: "retrying" };
    expect(describeNotice(trimmed, { answered: true }).short).toEqual(
      truncationNotice("length", { answered: true, retrying: true }),
    );
  });
});

describe("the context_full rows", () => {
  test("pruned·retrying: info, with both figures", () => {
    expect(
      describeNotice(
        {
          cause: "context_full",
          action: "pruned",
          outcome: "retrying",
          before: 118_000,
          after: 92_000,
        },
        { answered: true },
      ).short,
    ).toEqual(info("Context trimmed · 118k → 92k tokens"));
  });

  test("compacted·retrying: info, with both figures", () => {
    expect(
      describeNotice(
        {
          cause: "context_full",
          action: "compacted",
          outcome: "retrying",
          before: 126_000,
          after: 14_000,
        },
        { answered: true },
      ).short,
    ).toEqual(info("Context compacted · 126k → 14k tokens"));
  });

  test("a missing figure: the headline WITHOUT figures, never 0 → 0", () => {
    for (const partial of [
      { cause: "context_full", action: "pruned", outcome: "retrying" } as const,
      { cause: "context_full", action: "pruned", outcome: "retrying", before: 118_000 } as const,
      { cause: "context_full", action: "compacted", outcome: "retrying", after: 14_000 } as const,
    ]) {
      const { short } = describeNotice(partial, { answered: true });
      expect(short.text).toBe(
        partial.action === "pruned" ? "Context trimmed" : "Context compacted",
      );
      expect(textOf(short)).not.toContain("→");
      expect(textOf(short)).not.toContain("0");
    }
  });

  test("fail (not emitted, described for totality): a warning", () => {
    for (const action of ["none", "pruned", "compacted", "continue"] as const) {
      expect(
        describeNotice({ cause: "context_full", action, outcome: "failed" }, { answered: true })
          .short,
      ).toEqual(warning("Context full", "couldn't make room"));
    }
  });

  test("full is the plain sentence for a sink that draws no rows (the CLI log)", () => {
    expect(
      describeNotice(
        { cause: "context_full", action: "pruned", outcome: "retrying", before: 1000, after: 500 },
        { answered: true },
      ).full,
    ).toBe("Context trimmed · 1k → 500 tokens");
  });
});

describe("noticeRow: the compaction barrier already draws its own separator", () => {
  test("null ONLY for context_full·compacted·retrying", () => {
    for (const n of all()) {
      const row = noticeRow(n, { answered: true });
      const suppressed =
        n.cause === "context_full" && n.action === "compacted" && n.outcome === "retrying";
      if (suppressed) {
        expect(row).toBeNull();
      } else {
        expect(row).toEqual(describeNotice(n, { answered: true }).short);
      }
    }
  });

  test("the other ladder row is still drawn", () => {
    expect(
      noticeRow(
        {
          cause: "context_full",
          action: "pruned",
          outcome: "retrying",
          before: 118_000,
          after: 92_000,
        },
        { answered: true },
      ),
    ).toEqual(info(`Context trimmed · ${formatTokens(118_000)} → ${formatTokens(92_000)} tokens`));
  });
});
