import { describe, expect, test } from "bun:test";
import {
  type PermissionRequest,
  QUESTION_REPLY_COPY,
  REMOTE_QUESTION_TOOL,
  questionChoices,
} from "@tentacle/core";
import type { Key } from "ink";
import {
  type DialogContext,
  MENU,
  type ReplyMode,
  stepPermissionKey,
} from "../src/permission-reply.ts";
import { choicesFor as buildPermissionChoices, menuFor } from "./support-ask-menu.ts";

// docs/feat/a2a-client.md C10 / a2c-5, docs/feat/generic-ask-questions.md: a
// remote agent's question is drawn by the GENERIC menu from its own declared
// options (Skip, Answer…); the answer is TEXT on a refusal, never a grant.

const key = (over: Partial<Key> = {}): Key => ({
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  ...over,
});

const question: PermissionRequest = {
  kind: "question",
  tool: REMOTE_QUESTION_TOOL,
  level: "ask",
  title: "x asks",
  detail: "Remote question (x): which env?",
  input: {},
  reply: { maxChars: 4000, ...QUESTION_REPLY_COPY },
  options: questionChoices(),
};
const addAgent: PermissionRequest = {
  kind: "agent_add",
  tool: "a2a_add_agent",
  level: "ask",
  title: "Add agent",
  input: {},
  reply: { maxChars: 2000 },
};
const ctx = (req: PermissionRequest, selected = 0): DialogContext => ({
  menu: menuFor(req),
  now: 0,
  selected,
  maxChars: 4000,
  armed: true,
  platform: "darwin",
});
const step = (state: ReplyMode, char: string, k: Partial<Key>, c: DialogContext) =>
  stepPermissionKey(state, char, key(k), c);
const type = (state: ReplyMode, text: string, c: DialogContext): ReplyMode =>
  [...text].reduce((s, ch) => step(s, ch, {}, c).state, state);

describe("question choices", () => {
  test("Skip and Answer… (opens the field), in the declared order and words", () => {
    const choices = buildPermissionChoices(question);
    expect(choices.map((c) => c.label)).toEqual(["Skip", "Answer…"]);
    expect(choices[0]?.response).toEqual({ allowed: false });
    expect(choices[1]?.reply).toBe(true);
  });
  test("nothing here approves: every choice is a refusal", () => {
    expect(buildPermissionChoices(question).every((c) => c.response.allowed === false)).toBe(true);
  });
  test("Enter on Answer… opens the field; typing + Enter sends the words on the reply option", () => {
    const c = ctx(question, 1);
    const opened = step(MENU, "", { return: true }, c);
    expect(opened.action).toEqual({ kind: "none" });
    expect(opened.state.mode).toBe("reply");
    const typed = type(opened.state, "prod", c);
    expect(step(typed, "", { return: true }, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, optionId: "answer", message: "prod" },
    });
  });
  test("a blank field is a Skip, never an empty answer", () => {
    const c = ctx(question, 1);
    const opened = step(MENU, "", { return: true }, c).state;
    expect(step(opened, "", { return: true }, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, optionId: "skip" },
    });
    const spaces = type(opened, "   ", c);
    expect(step(spaces, "", { return: true }, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, optionId: "skip" },
    });
  });
  test("Esc in the field returns to the menu with the draft", () => {
    const c = ctx(question, 1);
    const typed = type(step(MENU, "", { return: true }, c).state, "pr", c);
    const back = step(typed, "", { escape: true }, c);
    expect(back.state.mode).toBe("menu");
    expect(back.action).toEqual({ kind: "none" });
  });
  test("Skip (Enter on it, n, Esc) answers {allowed:false}", () => {
    const c = ctx(question, 0);
    expect(step(MENU, "", { return: true }, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, optionId: "skip" },
    });
    expect(step(MENU, "n", {}, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, optionId: "skip" },
    });
    expect(step(MENU, "", { escape: true }, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, optionId: "skip" },
    });
  });
  test("y never sends an empty answer: it opens the field; a does nothing", () => {
    const c = ctx(question);
    const y = step(MENU, "y", {}, c);
    expect(y.action).toEqual({ kind: "none" });
    expect(y.state.mode).toBe("reply");
    expect(step(MENU, "a", {}, c)).toEqual({ state: MENU, action: { kind: "none" } });
  });
});

describe("agent_add choices", () => {
  test("once-only: session yes / no, no «always»", () => {
    const choices = buildPermissionChoices(addAgent);
    expect(choices.map((c) => c.label)).toEqual(["Allow once", "Deny", "No, let's talk about it"]);
    expect(choices[0]?.response).toEqual({ allowed: true, scope: "once" });
    expect(choices.some((c) => c.response.scope === "session")).toBe(false);
  });
  test("a refusal reply stays a refusal (allowed:false + message)", () => {
    const c = ctx(addAgent, 2);
    const opened = step(MENU, "", { return: true }, c).state;
    const typed = type(opened, "no", c);
    expect(step(typed, "", { return: true }, c).action).toEqual({
      kind: "answer",
      response: { allowed: false, message: "no", optionId: "reply" },
    });
  });
});
