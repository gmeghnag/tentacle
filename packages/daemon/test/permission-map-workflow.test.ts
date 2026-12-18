/**
 * docs/fix/mobile-ask-surfaces.md S1b (`permission-map.ts`, D1): the requester's
 * structured `workflow` reaches the wire — field by field, never by trust — and
 * an ask with none carries none. Each test names the mutation that turns it red.
 */
import { describe, expect, test } from "bun:test";
import {
  type PermissionRequest,
  QUESTION_REPLY_COPY,
  REMOTE_QUESTION_TOOL,
  questionChoices,
} from "@tentacle/core";
import { PermissionRequestUpdateSchema } from "@tentacle/protocol";
import { toPermissionRequestUpdate } from "../src/permission-map.ts";

const req: PermissionRequest = { tool: "shell", level: "ask", title: "Run", input: {} };
const wf = { name: "rassegna", runId: "wf-1", stepId: "generate", index: 1, count: 5 };

describe("toPermissionRequestUpdate carries the workflow origin", () => {
  test("the five fields travel as given", () => {
    // Mutation: drop the new argument at a call site → absent here.
    const update = toPermissionRequestUpdate("r1", "c1", req, undefined, wf);
    expect(update.workflow).toEqual(wf);
    expect(PermissionRequestUpdateSchema.safeParse(update).success).toBe(true);
  });

  test("a name alone is a whole origin (a schedule approval has no run)", () => {
    const update = toPermissionRequestUpdate("r1", "c1", req, undefined, { name: "task" });
    expect(update.workflow).toEqual({ name: "task" });
    // Absent keys stay ABSENT: a `runId: undefined` would be a fabricated null.
    expect(Object.keys(update.workflow ?? {})).toEqual(["name"]);
  });

  test("absent stays absent: an ordinary ask is unchanged", () => {
    // Mutation: unconditional `workflow: {...}` → the key appears on every ask.
    const update = toPermissionRequestUpdate("r1", "c1", req);
    expect("workflow" in update).toBe(false);
  });

  test("built field by field: nothing a requester put beside the five keys reaches the wire", () => {
    // Mutation: `workflow: {...workflow}` → the extra key survives.
    const forged = { ...wf, trusted: true, kind: "main" } as unknown as typeof wf;
    const update = toPermissionRequestUpdate("r1", "c1", req, undefined, forged);
    expect(update.workflow).toEqual(wf);
    expect(Object.keys(update.workflow ?? {}).sort()).toEqual([
      "count",
      "index",
      "name",
      "runId",
      "stepId",
    ]);
  });

  test("a workflow whose name is not a string is dropped, never put on the blocking update", () => {
    // A pod-supplied payload: the schema would refuse it, and this update is
    // blocking (AGENTS §7) — so it is dropped here, and the ask still parses.
    const bad = { name: 42 } as unknown as typeof wf;
    const update = toPermissionRequestUpdate("r1", "c1", req, undefined, bad);
    expect("workflow" in update).toBe(false);
    expect(PermissionRequestUpdateSchema.safeParse(update).success).toBe(true);
  });

  test("hostile numbers and an over-long name still parse (display only, no bounds added here)", () => {
    // P1: the client bounds it. A `.max()`/`.int()` here would make a blocking
    // update unparseable — the ask would vanish, not truncate.
    const update = toPermissionRequestUpdate("r1", "c1", req, undefined, {
      ...wf,
      name: "x".repeat(10_000),
      index: 1.5,
      count: Number.MAX_SAFE_INTEGER,
    });
    expect(PermissionRequestUpdateSchema.safeParse(update).success).toBe(true);
  });
});

// docs/fix/a2a-question-workflow-label.md: a remote agent's QUESTION carries the
// same origin — it is an ordinary ask now (docs/feat/generic-ask-questions.md),
// built by the same field-by-field builder.
const question: PermissionRequest = {
  kind: "question",
  tool: REMOTE_QUESTION_TOOL,
  level: "ask",
  title: "acme asks",
  detail: "Remote question: which branch?",
  input: {},
  reply: { maxChars: 4000, ...QUESTION_REPLY_COPY },
  options: questionChoices(),
};

describe("a remote question is an ordinary ask, with its origin and its own bound", () => {
  test("permission_request with Skip/Answer…, the workflow, and reply 4000 in the question's words", () => {
    // Mutation: advertise MAX_PERMISSION_REPLY_CHARS for every ask → 2000 → red.
    const update = toPermissionRequestUpdate("r1", "c1", question, undefined, wf);
    expect(update.type).toBe("permission_request");
    expect(update.workflow).toEqual(wf);
    expect(update.options.map((o) => o.optionId)).toEqual(["skip", "answer"]);
    expect(update.reply).toEqual({
      maxChars: 4000,
      placeholder: "Your answer",
      send: "Send answer",
    });
    expect(PermissionRequestUpdateSchema.safeParse(update).success).toBe(true);
  });

  test("a requester's bound never passes the wire's ceiling; a refusal keeps 2000", () => {
    // Mutation: drop the `MAX_ASK_REPLY_CHARS` clamp → 100000 → red.
    const huge = toPermissionRequestUpdate("r1", "c1", {
      ...question,
      reply: { maxChars: 100_000 },
    });
    expect(huge.reply?.maxChars).toBe(4000);
    const plain = toPermissionRequestUpdate("r2", "c1", req);
    expect(plain.reply).toEqual({
      maxChars: 2000,
      placeholder: "Tell it what to do instead",
      send: "Send reply",
    });
  });
});
