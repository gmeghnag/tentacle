/** The steps before a pairing (docs/feat/app-privacy-consent.md). */
import { describe, expect, test } from "bun:test";
import { type ConsentEvent, type ConsentStep, consentStep } from "../src/pair-consent.ts";

const run = (from: ConsentStep, ...events: ConsentEvent[]): ConsentStep =>
  events.reduce(consentStep, from);

describe("consentStep", () => {
  test("no stored yes → the question; a stored yes → the pairing", () => {
    expect(run("reading", { type: "read", allowed: false })).toBe("ask");
    expect(run("reading", { type: "read", allowed: true })).toBe("pair");
  });

  test("Continue opens the pairing; Not now does not, and Read again asks again", () => {
    expect(run("ask", { type: "continue" })).toBe("pair");
    expect(run("ask", { type: "not-now" })).toBe("refused");
    expect(run("refused", { type: "read-again" })).toBe("ask");
    expect(run("ask", { type: "not-now" }, { type: "read-again" }, { type: "continue" })).toBe(
      "pair",
    );
  });

  test("only a stored yes or Continue on the question reaches the pairing", () => {
    const events: ConsentEvent[] = [
      { type: "read", allowed: true },
      { type: "read", allowed: false },
      { type: "continue" },
      { type: "not-now" },
      { type: "read-again" },
    ];
    const opens: string[] = [];
    for (const step of ["reading", "ask", "refused"] as const) {
      for (const event of events) {
        if (consentStep(step, event) === "pair") {
          opens.push(`${step}:${event.type}`);
        }
      }
    }
    expect(opens).toEqual(["reading:read", "ask:continue"]);
  });

  test("a late read never takes the pairing away, nor answers for the person", () => {
    expect(run("pair", { type: "read", allowed: false })).toBe("pair");
    expect(run("refused", { type: "read", allowed: true })).toBe("refused");
  });
});
