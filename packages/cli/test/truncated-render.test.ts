/**
 * The plain CLI shows the same notices as the TUI, with the SAME wording
 * (one pure describer, docs/feat/context-turn-notice.md; AGENTS §7).
 *
 * The trace goes to stderr so stdout stays clean data (the existing split):
 * a notice is not part of the answer.
 */
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@tentacle/agent";
import { describeNotice, emptyTurnNotice, noticePlainText } from "@tentacle/core";
import { AnswerSplit, render } from "../src/render.ts";

type NoticeEvent = Extract<AgentEvent, { type: "turn_notice" }>;

const LIVE: NoticeEvent = {
  type: "turn_notice",
  cause: "output_limit",
  action: "continue",
  outcome: "retrying",
};
const CUT: NoticeEvent = {
  type: "turn_notice",
  cause: "output_limit",
  action: "none",
  outcome: "failed",
};
const DROPPED: NoticeEvent = {
  type: "turn_notice",
  cause: "stream_cut",
  action: "none",
  outcome: "failed",
};
const PRUNED: NoticeEvent = {
  type: "turn_notice",
  cause: "context_full",
  action: "pruned",
  outcome: "retrying",
  before: 118_000,
  after: 92_000,
};

describe("cli render: the turn notices", () => {
  test("a cut reply says so, in the shared wording", () => {
    const out = render(LIVE);
    expect(out).not.toContain("[truncated]");
    expect(out).toContain(describeNotice(LIVE, { answered: true }).full);
    expect(out).toContain("Reply cut · asking it to continue");
  });

  test("a stream cut outright uses the other sentence", () => {
    const out = render(DROPPED);
    expect(out).toContain(describeNotice(DROPPED, { answered: true }).full);
    expect(out).toContain("Connection to the model dropped");
  });

  test("the ladder's trim has its own tag and the figures", () => {
    const out = render(PRUNED);
    expect(out).not.toContain("[context]");
    expect(out).toContain("Context trimmed · 118k → 92k tokens");
  });

  test("an empty turn says so, in the shared wording", () => {
    const out = render({ type: "empty_turn" });
    expect(out).not.toContain("[empty turn]");
    expect(out).toContain(noticePlainText(emptyTurnNotice()));
  });

  test("the loop's own nudge is still hidden — only the notice is new", () => {
    expect(
      render({ type: "context_note", text: "Continue with the task.", reason: "continue" }),
    ).toBe("");
  });
});

describe("cli AnswerSplit: the notice is once per FACT, and honest", () => {
  test("the same fact twice shows it ONCE, then a new turn may again", () => {
    const split = new AnswerSplit();
    const cut = (): string => {
      const chunk = split.push(LIVE);
      return `${chunk.out}${chunk.err}`;
    };
    expect(cut()).toContain("asking it to continue");
    // The second round of the SAME turn, same fact: quiet.
    expect(cut()).toBe("");
    const end = split.push({ type: "turn_end", reason: "end_turn" });
    expect(`${end.out}${end.err}`).toBe("");
    // A new turn says it again.
    expect(cut()).toContain("asking it to continue");
  });

  test("the owner's case: a re-ask that is ALSO cut gets its own line, and never promises another (Review MEDIUM-2)", () => {
    // The key is `(cause, action, outcome)` now: the same output-limit cause
    // with `outcome: failed` is a NEW fact, so it is not dropped.
    const split = new AnswerSplit();
    split.push({ type: "text", delta: "la vera" });
    const first = split.push(LIVE);
    expect(first.err).toContain("asking it to continue");
    const second = split.push(CUT);
    expect(second.err).toContain("Reply cut");
    expect(second.err).toContain("this answer is incomplete");
    expect(second.err).not.toContain("asking it to continue");
    // And a THIRD with the same fact as the second is a repeat again.
    expect(split.push(CUT).err).toBe("");
  });

  test("a `stream_cut` after an `output_limit` is a different fact: shown, never dropped", () => {
    const split = new AnswerSplit();
    split.push({ type: "text", delta: "la vera" });
    expect(split.push(LIVE).err).toContain("Reply cut");
    expect(split.push(DROPPED).err).toContain("Connection to the model dropped");
  });

  test("with no answer text on stdout, the line says the model returned nothing", () => {
    const split = new AnswerSplit();
    const chunk = split.push(LIVE);
    expect(chunk.err).toContain("Empty reply");
    expect(chunk.err).not.toContain("this answer is incomplete");
  });

  test("after an answer WAS written, the line says the answer is incomplete", () => {
    const split = new AnswerSplit();
    split.push({ type: "text", delta: "la vera" });
    const chunk = split.push(LIVE);
    expect(chunk.err).toContain("Reply cut");
  });
});
