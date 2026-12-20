/**
 * The router's side of docs/feat/generic-ask-wire.md (Design 4): every answer
 * the old UIs give still selects the SAME option id as before, an explicit
 * `optionId` passes through, and nothing this client cannot draw — an unknown
 * role, an unknown `requires`, or a `danger` option reached by derivation — is
 * ever sent.
 */
import { describe, expect, test } from "bun:test";
import { type PermissionRequest, type PermissionResponse, autoApproves } from "@tentacle/core";
import type { PermissionOption } from "@tentacle/protocol";
import { toPermissionRequestUpdate } from "../../daemon/src/permission-map.ts";
import {
  PermissionRouter,
  type RouterAction,
  toPermissionRequest,
} from "../src/permission-router.ts";

const base: PermissionRequest = { tool: "shell", level: "ask", title: "Run", input: {} };

/** What one answer to a daemon-built ask of `req` sends (option id, value, message). */
function answer(req: PermissionRequest, response: PermissionResponse, hostDesktop = false) {
  const router = new PermissionRouter({ hostDesktop });
  router.request("S", toPermissionRequestUpdate("r1", "c1", req));
  return router.answered("S", "r1", response);
}
const sent = (actions: readonly RouterAction[]) =>
  actions.flatMap((a) =>
    a.kind === "send"
      ? [
          {
            optionId: a.optionId,
            ...(a.message !== undefined ? { message: a.message } : {}),
            ...(a.value !== undefined ? { value: a.value } : {}),
          },
        ]
      : [],
  );
const kinds = (actions: readonly RouterAction[]) => actions.map((a) => a.kind);

describe("every legacy answer selects today's id", () => {
  test("once · session · deny · deny with words", () => {
    expect(sent(answer(base, { allowed: true, scope: "once" }))).toEqual([
      { optionId: "allow_once" },
    ]);
    expect(sent(answer(base, { allowed: true }))).toEqual([{ optionId: "allow_once" }]);
    expect(sent(answer(base, { allowed: true, optionId: "allow_always" }))).toEqual([
      { optionId: "allow_always" },
    ]);
    // A bare «session» names no option: never turned into another approval.
    expect(answer(base, { allowed: true, scope: "session" })).toEqual([
      { kind: "unoffered", sessionId: "S", requestId: "r1", optionId: "allow" },
    ]);
    expect(sent(answer(base, { allowed: false }))).toEqual([{ optionId: "reject_once" }]);
    // The words ride the reply option now (the wire break of this slice).
    expect(sent(answer(base, { allowed: false, message: " talk " }))).toEqual([
      { optionId: "reply", message: "talk" },
    ]);
  });

  test("public · sync · lease (with and without the hostDesktop bit)", () => {
    const share = { ...base, kind: "container_share" as const };
    expect(sent(answer(share, { allowed: true, scope: "once" }))).toEqual([
      { optionId: "share_link" },
    ]);
    expect(sent(answer(share, { allowed: true, optionId: "share_public" }))).toEqual([
      { optionId: "share_public" },
    ]);
    const publish = { ...base, kind: "app_publish" as const, appSync: true as const };
    expect(sent(answer(publish, { allowed: true, optionId: "app_sync" }))).toEqual([
      { optionId: "app_sync" },
    ]);
    // A bare `choice` or «session» selects nothing, on every set.
    for (const [req, choice] of [
      [share, "public"],
      [publish, "sync"],
      [base, "lease"],
    ] as const) {
      expect(kinds(answer(req, { allowed: true, choice }))).toEqual(["unoffered"]);
    }
    expect(kinds(answer(publish, { allowed: true, scope: "session" }))).toEqual(["unoffered"]);
    const grant = { ...base, kind: "desktop_action" as const, desktopLease: true as const };
    const lease: PermissionResponse = { allowed: true, optionId: "desktop_lease", value: 30 };
    expect(sent(answer(grant, lease))).toEqual([{ optionId: "desktop_lease" }]);
    expect(sent(answer(grant, lease, true))).toEqual([{ optionId: "desktop_lease", value: 30 }]);
    // Outside the field's bounds: left off (= the default), never sent and refused.
    expect(sent(answer(grant, { ...lease, value: 241 }, true))).toEqual([
      { optionId: "desktop_lease" },
    ]);
    // A hard ask offers no lease: not sent.
    expect(kinds(answer({ ...grant, desktopLease: undefined }, lease, true))).toEqual([
      "unoffered",
    ]);
    // A non-field answer never carries a value.
    expect(sent(answer(grant, { allowed: true, value: 30 }, true))).toEqual([
      { optionId: "allow_once" },
    ]);
  });
});

describe("a number is editable only on this laptop's own desktop, with a sound field", () => {
  const viewOf = (hostDesktop: boolean, field: object) => {
    const router = new PermissionRouter({ hostDesktop });
    const update = toPermissionRequestUpdate("r1", "c1", base);
    const actions = router.request("S", {
      ...update,
      options: [
        ...update.options,
        { optionId: "f", name: "For a while", role: "allow", field: field as never },
      ],
    });
    return actions[0]?.kind === "prompt" ? actions[0].ask : undefined;
  };
  const sound = { kind: "seconds", min: 5, max: 30, default: 15, unit: "sec" };

  // feat/desktop-whole-pc D9: a set to pick from. Mutation: `choices` unchecked → red.
  test("a field's choices must be a set a person can pick from", () => {
    expect(viewOf(true, { ...sound, choices: [5, 15, 30] })?.fieldEditable).toBe(true);
    for (const choices of [[], [15], [5, 30], [15, 5], [5, 15, 31], [5, 15.5, 15]]) {
      expect(viewOf(true, { ...sound, choices })?.fieldEditable).toBeUndefined();
    }
  });

  test("fieldEditable needs hostDesktop and a well-formed field", () => {
    expect(viewOf(true, sound)?.fieldEditable).toBe(true);
    expect(viewOf(false, sound)?.fieldEditable).toBeUndefined();
    for (const bad of [
      { ...sound, min: 31 },
      { ...sound, default: 4 },
      { ...sound, min: -1 },
      { ...sound, max: 10000 },
      { ...sound, max: 30.5 },
    ]) {
      expect(viewOf(true, bad)?.fieldEditable).toBeUndefined();
      // The option keeps its field: stripped, it would read as a plain one.
      expect(viewOf(true, bad)?.options.at(-1)?.field).toBeDefined();
    }
  });
});

describe("explicit ids, and what a client cannot draw", () => {
  const D9: PermissionRequest = {
    ...base,
    kind: "container_share",
    options: [
      { id: "deny", role: "deny", label: "No", quick: true, response: { allowed: false } },
      { id: "talk", role: "reply", label: "Talk", response: { allowed: false } },
      {
        id: "link-risky",
        role: "allow",
        label: "Anyway…",
        danger: { risk: "privileged" },
        response: { allowed: true, scope: "once" },
      },
    ],
  };

  test("optionId passes through as is; a plain approval never reaches a danger option", () => {
    expect(sent(answer(D9, { allowed: true, optionId: "link-risky" }))).toEqual([
      { optionId: "link-risky" },
    ]);
    // Derived: the only allow is danger → nothing is sent, the ask stays held.
    for (const response of [
      { allowed: true, scope: "once" as const },
      { allowed: true, scope: "session" as const },
    ]) {
      expect(kinds(answer(D9, response))).toEqual(["unoffered"]);
    }
    expect(sent(answer(D9, { allowed: false }))).toEqual([{ optionId: "deny" }]);
    expect(sent(answer(D9, { allowed: false, message: "why?" }))).toEqual([
      { optionId: "talk", message: "why?" },
    ]);
  });

  test("an unoffered or non-drawable id is never sent, and the ask stays held", () => {
    const update = toPermissionRequestUpdate("r1", "c1", base);
    const strange: PermissionOption[] = [
      ...update.options,
      { optionId: "escalate", name: "Escalate", role: "escalate" },
      { optionId: "future", name: "Future", role: "allow", requires: ["time-travel"] },
    ];
    for (const optionId of ["nope", "escalate", "future"]) {
      const router = new PermissionRouter();
      router.request("S", { ...update, options: strange });
      const actions = router.answerById("S", "r1", { allowed: true, optionId });
      expect([optionId, kinds(actions)]).toEqual([optionId, ["unoffered"]]);
      expect(router.heldIds("S")).toEqual(["r1"]);
    }
  });

  test("a malformed set (a pod's danger option marked quick/lasting) is still never derived", () => {
    // Core refuses this set at raise; a pod daemon is not trusted, so the
    // client re-checks. Mutation: drop the router's danger filter → red.
    const update = toPermissionRequestUpdate("r1", "c1", base);
    const forged: PermissionOption[] = [
      { optionId: "deny", name: "No", role: "deny", quick: true },
      {
        optionId: "x",
        name: "Go",
        role: "allow",
        quick: true,
        lasting: true,
        danger: { risk: "r" },
      },
    ];
    for (const response of [
      { allowed: true, scope: "once" as const },
      { allowed: true, scope: "session" as const },
    ]) {
      const router = new PermissionRouter();
      router.request("S", { ...update, options: forged });
      expect(kinds(router.answered("S", "r1", response))).toEqual(["unoffered"]);
    }
  });

  test("words with an explicit non-reply id are not sent: the person's text is never dropped", () => {
    expect(kinds(answer(D9, { allowed: false, optionId: "deny", message: "x" }))).toEqual([
      "unreplyable",
    ]);
  });
});

describe("generic-ask-phone: the prompt carries what a surface draws (OD1, OD2)", () => {
  const promptOf = (actions: readonly RouterAction[]) =>
    actions.flatMap((a) => (a.kind === "prompt" ? [a] : []))[0];

  test("drawable options only, in the daemon's order, the rest counted, the reply words", () => {
    const update = toPermissionRequestUpdate("r1", "c1", base);
    const escalate: PermissionOption = { optionId: "e", name: "E", role: "escalate" };
    const future: PermissionOption = { optionId: "f", name: "F", role: "allow", requires: ["x"] };
    const router = new PermissionRouter();
    const prompt = promptOf(
      router.request("S", { ...update, options: [escalate, ...update.options, future] }),
    );
    expect(prompt?.ask).toEqual({
      options: update.options,
      undrawn: 2,
      reply: { placeholder: "Tell it what to do instead", send: "Send reply" },
    });
  });

  test("an update with no reply words carries none", () => {
    const update = toPermissionRequestUpdate("r1", "c1", base);
    const prompt = promptOf(
      new PermissionRouter().request("S", { ...update, reply: { maxChars: 10 } }),
    );
    expect(prompt?.ask).toEqual({ options: update.options, undrawn: 0 });
  });

  // A remote agent's question is an ordinary ask (docs/feat/generic-ask-questions.md).
  const question = {
    type: "permission_request" as const,
    requestId: "q1",
    toolCallId: "c1",
    tool: "a2a_question",
    title: "A question",
    explanation: "Which one?",
    options: [
      { optionId: "skip", name: "Skip", role: "deny", quick: true },
      { optionId: "answer", name: "Answer…", role: "reply" },
    ],
    reply: { maxChars: 100, placeholder: "Your answer", send: "Send answer" },
  };

  test("a question's view: Skip (quick deny) and Answer… (reply)", () => {
    const prompt = promptOf(new PermissionRouter().request("S", question));
    expect(prompt?.ask).toEqual({
      options: [
        { optionId: "skip", name: "Skip", role: "deny", quick: true },
        { optionId: "answer", name: "Answer…", role: "reply" },
      ],
      undrawn: 0,
      reply: { placeholder: "Your answer", send: "Send answer" },
    });
  });

  test("the laptop floor reads kind question from the TOOL (OD1), never auto-answered", () => {
    // Mutation: drop the `a2a_question` entry in `KINDS` → no kind → red.
    const prompt = promptOf(new PermissionRouter().request("S", question));
    expect(prompt?.request.kind).toBe("question");
    expect(prompt?.request.human).toBe(true);
    // An auto-accept approval selects nothing: there is no quick allow.
    const router = new PermissionRouter();
    router.request("S", question);
    expect(router.answered("S", "q1", { allowed: true, scope: "once" })).toEqual([
      { kind: "unoffered", sessionId: "S", requestId: "q1", optionId: "allow" },
    ]);
  });

  test("`optionId: answer` with words is the answer, sent by resolve_permission; skip is a skip", () => {
    const run = (response: PermissionResponse) => {
      const router = new PermissionRouter();
      router.request("S", question);
      return router
        .answered("S", "q1", response)
        .flatMap((a) => (a.kind === "send" ? [[a.optionId, a.message ?? null]] : []));
    };
    expect(run({ allowed: false, optionId: "answer", message: "the blue one" })).toEqual([
      ["answer", "the blue one"],
    ]);
    expect(run({ allowed: false, optionId: "skip" })).toEqual([["skip", null]]);
    // Blank words carry nothing: the reply option alone, which the asker reads
    // as no answer (by presence, OD2) — the remote is not answered.
    expect(run({ allowed: false, optionId: "answer", message: "   " })).toEqual([["answer", null]]);
    // A refusal with words and no id (a notification's Reply) is the answer.
    expect(run({ allowed: false, message: "by words" })).toEqual([["answer", "by words"]]);
    // Words on Skip are never sent in its place.
    const router = new PermissionRouter();
    router.request("S", question);
    expect(router.answered("S", "q1", { allowed: false, optionId: "skip", message: "x" })).toEqual([
      { kind: "unreplyable", sessionId: "S", requestId: "q1" },
    ]);
  });

  test("the clamp is the ask's own bound up to the wire's 4000 (OD3)", () => {
    // Mutation: clamp to MAX_PERMISSION_REPLY_CHARS → 2000 → red.
    const run = (maxChars: number, words: string) => {
      const router = new PermissionRouter();
      router.request("S", { ...question, reply: { ...question.reply, maxChars } });
      return router
        .answered("S", "q1", { allowed: false, optionId: "answer", message: words })
        .flatMap((a) => (a.kind === "send" ? [a.message?.length ?? 0] : []));
    };
    expect(run(4000, "x".repeat(4000))).toEqual([4000]);
    expect(run(4000, "x".repeat(4001))).toEqual([4000]);
    expect(run(10 ** 9, "x".repeat(5000))).toEqual([4000]);
  });
});

describe("generic-ask-quick: `human`, and the quick allow by flag (Design 5, OD4)", () => {
  const go: PermissionOption = { optionId: "go", name: "Go", role: "allow", quick: true };
  const no: PermissionOption = { optionId: "no", name: "No", role: "deny", quick: true };
  const future = {
    type: "permission_request" as const,
    requestId: "r1",
    toolCallId: "c1",
    tool: "future_tool",
    title: "t",
    kind: "future_kind",
    options: [go, no],
  };

  test("a future kind the daemon marks `human` is never auto-accepted", () => {
    const req = toPermissionRequest({ ...future, human: true });
    expect(req.human).toBe(true);
    expect(autoApproves(req)).toBe(false);
    // Unmarked, with a quick allow: an ordinary ask (the laptop floor still applies).
    const plain = toPermissionRequest(future);
    expect(plain.human).toBeUndefined();
    expect(autoApproves(plain)).toBe(true);
  });

  test("no drawable quick allow → `human`: none, two, or only an undrawable one", () => {
    const sets: PermissionOption[][] = [
      [no, { optionId: "a", name: "A", role: "allow" }],
      [no, go, { optionId: "b", name: "B", role: "allow", quick: true }],
      [no, { ...go, requires: ["future"] }],
    ];
    for (const set of sets) {
      const req = toPermissionRequest({ ...future, options: set });
      expect(req.human).toBe(true);
      expect(autoApproves(req)).toBe(false);
    }
  });

  test("a plain approval sends THE quick allow, whatever the order", () => {
    const set: PermissionOption[] = [
      { optionId: "share_public", name: "Public", role: "allow" },
      { optionId: "share_link", name: "Link", role: "allow", quick: true },
      { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
    ];
    const router = new PermissionRouter();
    router.request("S", { ...future, options: set });
    expect(sent(router.answered("S", "r1", { allowed: true, scope: "once" }))).toEqual([
      { optionId: "share_link" },
    ]);
  });
});
