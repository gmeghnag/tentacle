/**
 * docs/fix/guard-unavailable-notice.md: the one place the laptop builds its guard
 * also tells a `GuardReport` how each check went — and can never change a verdict.
 */
import { describe, expect, test } from "bun:test";
import { GUARD_CHOICES } from "@tentacle/core";
import type { GuardFailure, GuardReport } from "../src/guard-failure.ts";
import { laptopGuard } from "../src/laptop-guard.ts";

const Q = { question: "q?", context: {}, choices: [...GUARD_CHOICES] };
const CONFIG = {
  decision: { url: "http://decide.test/d", timeoutMs: 200, allowAt: 0.9, maxConcurrent: 4 },
};

const recorder = () => {
  const failed: GuardFailure[] = [];
  let oks = 0;
  const report: GuardReport = {
    failed: (f) => failed.push(f),
    ok: () => {
      oks += 1;
    },
  };
  return { failed, report, oks: () => oks };
};

const answering = (status: number, body?: unknown): typeof fetch =>
  (async () =>
    status === 200
      ? Response.json(body)
      : new Response("no", { status })) as unknown as typeof fetch;

describe("laptopGuard reports", () => {
  test("a 404 is reported once per check, with its status; the verdict is still block", async () => {
    const { failed, report } = recorder();
    const guard = laptopGuard(CONFIG, answering(404), report).guard();
    const result = await guard?.check(Q);
    expect(result).toMatchObject({ verdict: "block", cause: "unavailable" });
    expect(failed).toEqual([{ cause: "unavailable", status: 404 }]);
  });

  test("a working endpoint resets; a block by the model is not a failure", async () => {
    const { failed, report, oks } = recorder();
    const probs = { allow: 0.01, block: 0.99 };
    const guard = laptopGuard(
      CONFIG,
      answering(200, { answers: { guard: { probabilities: probs } } }),
      report,
    ).guard();
    const result = await guard?.check(Q);
    expect(result).toMatchObject({ verdict: "block", cause: "model" });
    expect(failed).toEqual([]);
    expect(oks()).toBe(1);
  });

  test("a report that throws never changes the verdict (fail-closed)", async () => {
    const boom = () => {
      throw new Error("sink");
    };
    const guard = laptopGuard(CONFIG, answering(500), { failed: boom, ok: boom }).guard();
    expect(await guard?.check(Q)).toMatchObject({ verdict: "block", cause: "unavailable" });
  });

  test("no report: as before", async () => {
    const guard = laptopGuard(CONFIG, answering(404)).guard();
    expect(await guard?.check(Q)).toMatchObject({ verdict: "block" });
  });
});
