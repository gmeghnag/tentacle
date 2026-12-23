/**
 * The ask card's view-model (docs/fix/mobile-ask-surfaces.md D3, S4).
 */
import { describe, expect, test } from "bun:test";
import { askOrigin } from "@tentacle/client";
import {
  type PermissionRequest,
  QUESTION_REPLY_COPY,
  REMOTE_QUESTION_TOOL,
  questionChoices,
  standardOptions,
  wireOption,
} from "@tentacle/core";
import { type AskCtx, type AskSwitchCtx, askAge, askCard, guardNoteOf } from "../src/ask-card.ts";
import { createPermissionSheet } from "../src/permission-sheet.ts";

function ask(over: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    tool: "shell",
    level: "ask",
    title: "Run a shell command",
    detail: "echo hi",
    input: {},
    ...over,
  };
}

async function stateOf(req: PermissionRequest) {
  const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {} });
  void sheet.requester(req, { signal: new AbortController().signal });
  await Promise.resolve();
  return sheet.view();
}

const switches = (over: Partial<AskSwitchCtx> = {}): AskSwitchCtx => ({
  hasAutoAccept: false,
  autoAcceptShared: false,
  autoAcceptOn: false,
  ...over,
});

const ctx = (over: Partial<AskCtx> = {}): AskCtx => ({
  origin: askOrigin({}),
  cols: 40,
  ageMs: null,
  switches: switches(),
  othersExist: false,
  ...over,
});

describe("askCard: the decision guard's line (decision-guard D10, S6)", () => {
  test("a held ask carries «Guardrail: <reason>», bounded and stripped; none without", async () => {
    // Mutation: `guardNote: null` in `askCard` → no line (red).
    const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {} });
    void sheet.requester(ask(), {
      signal: new AbortController().signal,
      ask: {
        options: standardOptions(ask()).map(wireOption),
        undrawn: 0,
        guard: { reason: "the guard did not answer\u001b[31m in time" },
      },
    });
    await Promise.resolve();
    const v = askCard(sheet.view(), ctx());
    expect(v?.kind === "asking" && v.guardNote).toBe("Guardrail: the guard did not answer in time");
    const plain = askCard(await stateOf(ask()), ctx());
    expect(plain?.kind === "asking" && plain.guardNote).toBeNull();
    expect(guardNoteOf({})).toBeNull();
    expect(guardNoteOf({ reason: "x".repeat(500) })?.length).toBe("Guardrail: ".length + 120);
  });
});

describe("askCard", () => {
  test("idle has no card; a returned ask passes through", () => {
    expect(askCard({ kind: "idle" }, ctx())).toBeNull();
    const back = askCard(
      { kind: "returned", text: "no", cause: "settled" as never, notice: "n" },
      ctx(),
    );
    expect(back).toEqual({ kind: "returned", text: "no", notice: "n" });
  });

  test("a workflow_approve has menu null (no `…`)", async () => {
    const v = askCard(await stateOf(ask({ kind: "workflow_approve" })), ctx());
    expect(v?.kind === "asking" && v.menu).toBeNull();
  });

  test("Deny comes first and Allow once last; Deny is never the primary look", async () => {
    const v = askCard(await stateOf(ask()), ctx());
    expect(v?.kind === "asking" && v.actions.map((a) => a.optionId)).toEqual([
      "reject_once",
      "allow_once",
    ]);
  });

  test("Always allow only when offered; reply only with `reply`; auto-accept only with a link", async () => {
    const plain = askCard(await stateOf(ask()), ctx());
    expect(
      plain?.kind === "asking" &&
        plain.menu?.map((m) => (m.kind === "option" ? m.optionId : m.kind)),
    ).toEqual(["allow_always"]);
    const full = askCard(
      await stateOf(ask({ reply: { maxChars: 10 }, suggestion: { prefix: "git" } as never })),
      ctx({ switches: switches({ hasAutoAccept: true, autoAcceptShared: true }) }),
    );
    expect(
      full?.kind === "asking" && full.menu?.map((m) => (m.kind === "option" ? m.optionId : m.kind)),
    ).toEqual(["allow_always", "reply", "auto_accept"]);
    expect(full?.kind === "asking" && full.menu?.[0]?.label).toContain("git");
  });

  test("the asker line reads in words, and a lone main agent has none", async () => {
    const st = await stateOf(ask());
    const line = (origin: AskCtx["origin"], others: boolean) => {
      const v = askCard(st, ctx({ origin, othersExist: others }));
      return v?.kind === "asking" ? v.origin.asker : undefined;
    };
    expect(line(askOrigin({}), false)).toBeNull();
    expect(line(askOrigin({}), true)).toBe("Asked by: main agent");
    // A sub-agent is named whether or not the rows have arrived.
    expect(line(askOrigin({ agent: { type: "explore", description: "d" } }), false)).toBe(
      "Asked by: sub-agent explore",
    );
    // The KIND decides, never the name (a workflow may be called «Main agent»).
    const wf = askCard(
      st,
      ctx({ origin: askOrigin({ workflow: { name: "Main agent" } }), othersExist: false }),
    );
    expect(wf?.kind === "asking" && wf.origin.asker).toBe("Asked by: workflow Main agent");
    expect(wf?.kind === "asking" && wf.origin.lead).toBe("Main agent");
    // No icon carries meaning any more: the view-model has no glyph at all.
    expect(wf?.kind === "asking" && "glyph" in wf.origin).toBe(false);
  });

  test("origin words, age and the command preview", async () => {
    const v = askCard(
      await stateOf(ask({ detail: "a\nb\nc\nd\ne\nf" })),
      ctx({
        origin: askOrigin({
          workflow: { name: "wf", stepId: "gen", index: 1, count: 5 },
        }),
        ageMs: 125_000,
      }),
    );
    expect(v?.kind === "asking" && v.origin).toMatchObject({
      lead: "wf",
      rest: "step gen · 2 of 5",
      age: "2m",
    });
    expect(v?.kind === "asking" && v.preview?.more).toBe(2);
    const none = askCard(await stateOf(ask({ detail: undefined })), ctx());
    expect(none?.kind === "asking" && none.preview).toBeNull();
  });

  test("askAge", () => {
    expect([askAge(12_000), askAge(180_000), askAge(3_700_000), askAge(-5)]).toEqual([
      "12s",
      "3m",
      "1h",
      "0s",
    ]);
  });
});

// A remote agent's question and a proposed agent (docs/feat/a2a-client.md C10)
// on the ask card: the question's DECLARED options (docs/feat/generic-ask-questions.md)
// are «Skip» · «Answer…», never an allow capsule.
describe("askCard — a2a asks", () => {
  test("a question offers Skip then Answer… as its actions, nothing behind `…`", async () => {
    const v = askCard(
      await stateOf(
        ask({
          kind: "question",
          tool: REMOTE_QUESTION_TOOL,
          reply: { maxChars: 4000, ...QUESTION_REPLY_COPY },
          options: questionChoices(),
        }),
      ),
      ctx(),
    );
    expect(v?.kind === "asking" && v.actions.map((a) => [a.optionId, a.label])).toEqual([
      ["skip", "Skip"],
      ["answer", "Answer…"],
    ]);
    expect(v?.kind === "asking" && v.menu).toBeNull();
  });

  test("an agent_add keeps the pair, in the daemon's words", async () => {
    const v = askCard(await stateOf(ask({ kind: "agent_add", tool: "a2a_add_agent" })), ctx());
    expect(v?.kind === "asking" && v.actions.map((a) => [a.optionId, a.label])).toEqual([
      ["reject_once", "Deny"],
      ["allow_once", "Allow once"],
    ]);
  });
});
