/**
 * A remote agent's question is an ordinary ask (docs/feat/generic-ask-questions.md
 * Design 1, OD1/OD2): its own declared options, built once here, and a fixed
 * wire tool the laptop's kind table knows.
 */
import { describe, expect, test } from "bun:test";
import * as core from "../src/index.ts";

describe("a remote question as an ordinary ask", () => {
  test("questionChoices: Skip (quick deny) + Answer… (reply), no allow, valid", () => {
    expect(typeof core.questionChoices).toBe("function");
    const choices = core.questionChoices();
    expect(core.validateAskChoices(choices)).toBeNull();
    expect(choices.map((c) => [c.id, c.role, c.label])).toEqual([
      ["skip", "deny", "Skip"],
      ["answer", "reply", "Answer…"],
    ]);
    expect(choices.filter((c) => c.quick).map((c) => c.id)).toEqual(["skip"]);
    expect(choices.some((c) => c.role === "allow")).toBe(false);
    // OD2: the answer is a refusal-with-words, never an approval.
    expect(choices.every((c) => c.response.allowed === false)).toBe(true);
    expect(core.quickOf(choices.map(core.wireOption), "allow")).toBeUndefined();
  });

  test("the wire tool maps to kind question, which an external caller never answers", () => {
    expect(core.REMOTE_QUESTION_TOOL).toBe("a2a_question");
    expect(core.kindOfTool(core.REMOTE_QUESTION_TOOL)).toBe("question");
    expect(core.externalMayAnswer(core.kindOfTool(core.REMOTE_QUESTION_TOOL))).toBe(false);
  });
});
