/**
 * docs/feat/decision-guard.md D2: after the guard answers, the LIVE switch wins
 * — `off` asks the person, `on` is the plain quick allow, `guarded` takes the
 * verdict — and an ask that went away settles nothing. No guard → the person.
 */
import { describe, expect, test } from "bun:test";
import {
  type AutoAcceptMode,
  GUARD_UNAVAILABLE,
  type Guard,
  type GuardResult,
  askGuardQuestion,
  guardEntryOf,
  settleGuarded,
} from "../src/index.ts";

const result = (verdict: "allow" | "block"): GuardResult => ({
  verdict,
  cause: verdict === "allow" ? "model" : "low-confidence",
  reason: verdict === "allow" ? "" : "the guard was not sure this follows from your request",
  pAllow: verdict === "allow" ? 0.95 : 0.6,
  latencyMs: 12,
  endpoint: "0123456789ab",
});
const guardOf = (verdict: "allow" | "block"): Guard => ({
  endpoint: "0123456789ab",
  check: async () => result(verdict),
});
const Q = { question: "q", context: {}, choices: ["allow", "block"] };

describe("settleGuarded (D2)", () => {
  const cases: [AutoAcceptMode, "allow" | "block", string][] = [
    ["guarded", "allow", "allow"],
    ["guarded", "block", "person"],
    ["off", "allow", "person"],
    ["off", "block", "person"],
    ["on", "allow", "allow"],
    ["on", "block", "allow"],
  ];
  test.each(cases)("live %s, guard %s → %s", async (mode, verdict, outcome) => {
    // Mutation: return the verdict without reading `live` → the `off` rows go red.
    const settled = await settleGuarded({ guard: guardOf(verdict), question: Q, live: () => mode });
    expect(settled.outcome).toBe(outcome as "allow" | "person");
  });

  test("an ask gone during the await (aborted, or no longer present) settles nothing", async () => {
    const aborted = new AbortController();
    aborted.abort();
    expect(
      (
        await settleGuarded({
          guard: guardOf("allow"),
          question: Q,
          signal: aborted.signal,
          live: () => "guarded",
        })
      ).outcome,
    ).toBe("gone");
    expect(
      (
        await settleGuarded({
          guard: guardOf("allow"),
          question: Q,
          live: () => "guarded",
          present: () => false,
        })
      ).outcome,
    ).toBe("gone");
  });

  test("no guard → the person, «guardrail unavailable»; no question → a too-large block", async () => {
    expect(await settleGuarded({ guard: undefined, question: Q, live: () => "guarded" })).toEqual({
      outcome: "person",
      reason: GUARD_UNAVAILABLE,
    });
    const tooLarge = await settleGuarded({
      guard: guardOf("allow"),
      question: undefined,
      live: () => "guarded",
    });
    expect(tooLarge.outcome).toBe("person");
    expect(tooLarge.result?.cause).toBe("too-large");
  });

  test("the question carries the ask's title and detail; the entry is tied to its call", () => {
    const q = askGuardQuestion(
      {
        kind: "browser_action",
        tool: "browser_action",
        level: "ask",
        title: "Open https://x.example",
        detail: "d",
        input: {},
      },
      [{ author: "person", text: "look" }],
    );
    expect((q?.context as { action: { facts: unknown } }).action.facts).toEqual({
      title: "Open https://x.example",
      detail: "d",
    });
    expect(
      guardEntryOf({ kind: "tool", tool: "shell" }, { turnId: "t", callId: "c" }, result("block")),
    ).toEqual({
      turnId: "t",
      callId: "c",
      kind: "tool",
      tool: "shell",
      verdict: "block",
      cause: "low-confidence",
      pAllow: 0.6,
      latencyMs: 12,
      endpoint: "0123456789ab",
    });
  });
});
