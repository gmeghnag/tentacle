/**
 * docs/fix/guard-unavailable-notice.md: why the guard cannot be used, once, in
 * plain words, with what to fix and what happens meanwhile. Pure.
 */
import { describe, expect, test } from "bun:test";
import type { GuardCause, GuardResult, Notice } from "@tentacle/core";
import {
  type GuardFailure,
  createFailureNotifier,
  describeGuardFailure,
  failureOf,
  readGuardFailure,
} from "../src/guard-failure.ts";

const CFG = { modelSet: false, timeoutMs: 2000 };
const text = (n: Notice): string => `${n.text} ${n.detail ?? ""}`;
const result = (cause: GuardCause, detail?: GuardResult["detail"]): GuardResult => ({
  verdict: "block",
  cause,
  reason: "r",
  latencyMs: 1,
  ...(detail !== undefined ? { detail } : {}),
});

describe("failureOf: only the guard's unavailability is a failure", () => {
  test("unavailable, timeout, malformed are; verdicts, a cancel and too-large are not", () => {
    expect(failureOf(result("unavailable", { status: 404 }))).toEqual({
      cause: "unavailable",
      status: 404,
    });
    expect(failureOf(result("timeout", { queued: true }))).toEqual({
      cause: "timeout",
      queued: true,
    });
    expect(failureOf(result("malformed"))).toEqual({ cause: "malformed" });
    for (const cause of ["model", "low-confidence", "aborted", "too-large"] as const) {
      expect(failureOf(result(cause))).toBeUndefined();
    }
  });
});

describe("describeGuardFailure: the words", () => {
  const say = (f: GuardFailure, cfg = CFG): string => text(describeGuardFailure(f, cfg));

  test("404 with decision.model unset names it, and what the adapter sent", () => {
    const t = say({ cause: "unavailable", status: 404 });
    expect(t).toContain("404");
    // The status is all we know: never claim «model not found» as fact.
    expect(t).not.toContain("model not found");
    expect(t).toContain("decision.model is not set");
    expect(t).toContain('"default"');
    expect(t).toContain("Set decision.model");
  });

  test("404 with decision.model set points at the name and the route", () => {
    const t = say({ cause: "unavailable", status: 404 }, { ...CFG, modelSet: true });
    expect(t).toContain("decision.model");
    expect(t).not.toContain("is not set");
    expect(t).toContain("decision.url");
  });

  test("401/403 is the key; another status is the endpoint", () => {
    for (const status of [401, 403]) {
      expect(say({ cause: "unavailable", status })).toContain("refused the key");
    }
    const t = say({ cause: "unavailable", status: 503 });
    expect(t).toContain("503");
  });

  test("unreachable, timeout, queued, malformed", () => {
    expect(say({ cause: "unavailable" })).toContain("could not be reached");
    expect(say({ cause: "unavailable" })).toContain("decision.url");
    const slow = say({ cause: "timeout" }, { ...CFG, timeoutMs: 1500 });
    expect(slow).toContain("1500 ms");
    expect(slow).toContain("decision.timeoutMs");
    // A saturated limiter: the endpoint was never asked — do not blame it alone.
    const queued = say({ cause: "timeout", queued: true });
    expect(queued).toContain("guard.maxConcurrent");
    expect(queued).toContain("decision.timeoutMs");
    expect(say({ cause: "malformed" })).toContain("not a decision endpoint");
  });

  test("every text says what happens meanwhile, and carries no URL or key", () => {
    const cases: GuardFailure[] = [
      { cause: "unavailable", status: 404 },
      { cause: "unavailable", status: 401 },
      { cause: "unavailable", status: 500 },
      { cause: "unavailable" },
      { cause: "timeout" },
      { cause: "timeout", queued: true },
      { cause: "malformed" },
    ];
    for (const f of cases) {
      const n = describeGuardFailure(f, CFG);
      expect(n.level).toBe("warning");
      expect(text(n)).toContain("you are asked");
      expect(text(n)).not.toMatch(/https?:\/\//);
    }
  });
});

describe("the notifier: once per distinct failure, reset by a success", () => {
  const make = () => {
    const seen: Notice[] = [];
    return { seen, report: createFailureNotifier((n) => seen.push(n), CFG) };
  };
  test("the same failure again says nothing; a different one speaks; a success re-arms", () => {
    const { seen, report } = make();
    report.failed({ cause: "unavailable", status: 404 });
    report.failed({ cause: "unavailable", status: 404 });
    report.failed({ cause: "unavailable", status: 404 });
    expect(seen.length).toBe(1);
    report.failed({ cause: "timeout" });
    expect(seen.length).toBe(2);
    report.ok();
    report.failed({ cause: "timeout" });
    expect(seen.length).toBe(3);
  });
  test("four checks failing together are one notice", () => {
    const { seen, report } = make();
    for (let i = 0; i < 4; i++) report.failed({ cause: "unavailable" });
    expect(seen.length).toBe(1);
  });
  test("a throwing sink never escapes", () => {
    const report = createFailureNotifier(() => {
      throw new Error("sink");
    }, CFG);
    expect(() => report.failed({ cause: "malformed" })).not.toThrow();
  });
});

describe("readGuardFailure: what a worker may post", () => {
  test("only the fixed fields, typed; anything else is dropped", () => {
    expect(
      readGuardFailure({ type: "guard-failure", cause: "unavailable", status: 404, text: "x" }),
    ).toEqual({ cause: "unavailable", status: 404 });
    expect(readGuardFailure({ cause: "timeout", queued: true })).toEqual({
      cause: "timeout",
      queued: true,
    });
    expect(readGuardFailure({ cause: "model" })).toBeUndefined();
    expect(readGuardFailure({ cause: "unavailable", status: "404" })).toEqual({
      cause: "unavailable",
    });
    expect(readGuardFailure(null)).toBeUndefined();
  });
});
