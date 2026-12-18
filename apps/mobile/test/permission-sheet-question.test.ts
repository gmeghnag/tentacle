/**
 * docs/feat/a2a-client.md C10 / a2c-6: the phone's native sheet for a remote
 * agent's `question` and a model-proposed `agent_add`. A question is an
 * ordinary ask with its own declared options (docs/feat/generic-ask-questions.md):
 * the sheet draws them, no per-kind set. Each test names its mutation (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import type { PermissionRequest, PermissionResponse } from "@tentacle/core";
import {
  A2A_ADD_AGENT_TOOL,
  QUESTION_REPLY_COPY,
  REMOTE_QUESTION_TOOL,
  questionChoices,
} from "@tentacle/core";
import { createPermissionSheet } from "../src/permission-sheet.ts";
import { offeredBy as sheetOptions } from "./support/ask-view.ts";

const question = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  kind: "question",
  tool: REMOTE_QUESTION_TOOL,
  level: "ask",
  title: "reviewer asks",
  detail: "Remote question (https://a.example): which branch?",
  input: {},
  reply: { maxChars: 4000, ...QUESTION_REPLY_COPY },
  options: questionChoices(),
  ...over,
});

const addAgent = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  kind: "agent_add",
  tool: A2A_ADD_AGENT_TOOL,
  level: "ask",
  title: "Add a remote agent",
  input: {},
  reply: { maxChars: 2000 },
  ...over,
});

function rig() {
  const sheet = createPermissionSheet({ now: () => 1000, armMs: 0 });
  const ask = (req: PermissionRequest, requestId?: string): Promise<PermissionResponse> =>
    sheet.requester(req, {
      signal: new AbortController().signal,
      ...(requestId === undefined ? {} : { requestId }),
    });
  /** The ask on screen, narrowed: only `asking` carries `parked`/`replyOpen`. */
  const view = () => {
    const v = sheet.view();
    if (v.kind !== "asking") {
      throw new Error("expected an ask on screen");
    }
    return v;
  };
  return { sheet, ask, view };
}

describe("question mode", () => {
  test("options: Answer… (reply) and Skip only — never an approval", () => {
    const opts = sheetOptions(question());
    expect(opts.map((o) => [o.optionId, o.label])).toEqual([
      ["skip", "Skip"],
      ["answer", "Answer…"],
    ]);
  });

  test("the request's declared options are drawn as given (no per-kind set)", () => {
    // Mutation: a per-kind question set in the sheet → the declared label is lost → red.
    const [skip, answer] = questionChoices();
    if (skip === undefined || answer === undefined) throw new Error("no choices");
    const opts = sheetOptions(question({ options: [skip, { ...answer, label: "Reply…" }] }));
    expect(opts.map((o) => [o.optionId, o.label])).toEqual([
      ["skip", "Skip"],
      ["answer", "Reply…"],
    ]);
  });

  test("an answer is the reply option's id + the words, with NO scope", async () => {
    const { sheet, ask } = rig();
    const p = ask(question());
    expect(sheet.answer("answer")).toBe("typing");
    sheet.setReplyText("main");
    expect(sheet.sendReply()).toBe("sent");
    const response = await p;
    expect(response).toMatchObject({ allowed: false, optionId: "answer" });
    expect(response.message).toBe("main");
    expect(response.scope).toBeUndefined();
  });

  test("Skip is allowed:false with no message", async () => {
    const { sheet, ask } = rig();
    const p = ask(question());
    expect(sheet.answer("skip")).toBe("sent");
    const response = await p;
    expect(response.allowed).toBe(false);
    expect(response.message).toBeUndefined();
  });

  test("a blank answer is never sent (not an empty answer, not a Skip)", () => {
    const { sheet, ask } = rig();
    void ask(question());
    sheet.answer("answer");
    sheet.setReplyText("   ");
    expect(sheet.sendReply()).toBe("ignored");
    expect(sheet.asking).toBe(true);
  });

  test("allow_once / allow_always are not offered, so a tap is ignored", () => {
    const { sheet, ask } = rig();
    void ask(question());
    expect(sheet.answer("allow_once")).toBe("ignored");
    expect(sheet.answer("allow_always")).toBe("ignored");
    expect(sheet.asking).toBe(true);
  });

  test("copy says answer, not refusal", () => {
    const sheet = createPermissionSheet({ now: () => 0, armMs: 0 });
    void sheet.requester(question(), {});
    const state = sheet.view();
    if (state.kind !== "asking") throw new Error("not asking");
    expect(state.options.reply).toEqual({ placeholder: "Your answer", send: "Send answer" });
  });
});

// docs/fix/a2a-question-workflow-label.md D5: the run screen's `Answer` opens
// the sheet's OWN field by request id, and sends nothing.
describe('answerFor(id, "reply"): a question\'s field, opened by id', () => {
  test("a PARKED question unparks and opens the field; nothing is settled", async () => {
    // Mutation: settle on "reply" (like the grant options) → the promise resolves → red.
    const { sheet, ask, view } = rig();
    const p = ask(question(), "ask-1");
    sheet.park();
    expect(view().parked).toBe(true);
    expect(sheet.answerFor("ask-1", "reply")).toBe("typing");
    expect(view().parked).toBe(false);
    expect(view().replyOpen).toBe(true);
    expect(sheet.asking).toBe(true);
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  test("the id must be the ask on screen: another ask's card reaches nothing", () => {
    // Mutation: drop the `requestId` test → another ask's field opens → red.
    const { sheet, ask, view } = rig();
    void ask(question(), "ask-1");
    expect(sheet.answerFor("other-ask", "reply")).toBe("ignored");
    expect(view().replyOpen).toBe(false);
  });

  test("a second tap on a parked ask keeps the draft already typed", () => {
    // Review round 1: «Answer» must not wipe a draft a swipe kept. Mutation:
    // commit `replyText: ""` unconditionally → the draft is gone → red.
    const { sheet, ask, view } = rig();
    void ask(question(), "ask-1");
    expect(sheet.answerFor("ask-1", "reply")).toBe("typing");
    sheet.setReplyText("a long typed answer");
    sheet.park();
    expect(sheet.answerFor("ask-1", "reply")).toBe("typing");
    expect(view().parked).toBe(false);
    expect(view().replyOpen).toBe(true);
    expect(view().replyText).toBe("a long typed answer");
  });

  test("the send is still the guarded path: a blank text sends nothing", () => {
    const { sheet, ask } = rig();
    void ask(question(), "ask-1");
    sheet.answerFor("ask-1", "reply");
    sheet.setReplyText("   ");
    expect(sheet.sendReply()).toBe("ignored");
    expect(sheet.asking).toBe(true);
  });
});

describe("agent_add", () => {
  test("once-only: the daemon's words; no always", () => {
    const opts = sheetOptions(addAgent());
    expect(opts.map((o) => [o.optionId, o.label])).toEqual([
      ["allow_once", "Allow once"],
      ["reject_once", "Deny"],
      ["reply", "No, let's talk about it"],
    ]);
  });

  test("allow_always is ignored", () => {
    const { sheet, ask } = rig();
    void ask(addAgent());
    expect(sheet.answer("allow_always")).toBe("ignored");
  });

  test("talk about it stays a refusal with words", async () => {
    const { sheet, ask } = rig();
    const p = ask(addAgent());
    sheet.answer("reply");
    sheet.setReplyText("use the other one");
    sheet.sendReply();
    expect(await p).toMatchObject({ allowed: false, message: "use the other one" });
  });
});
