/**
 * docs/feat/mobile-notifications.md Design 7: whether a notification that
 * arrives in the foreground shows a banner (`foreground-presentation.ts`).
 */
import { describe, expect, test } from "bun:test";
import { presentFromHints, shouldPresent } from "../src/foreground-presentation.ts";

const message = () => ({ computerId: "c1", sessionId: "s1" });

describe("shouldPresent (the foreground handler)", () => {
  test("foreground on that very session: no banner (the sheet already asks)", () => {
    // Mutation: always present → the person is asked twice for one command, and
    // the second one is a notification they can answer by accident.
    expect(shouldPresent(message(), { kind: "session", computerId: "c1", sessionId: "s1" })).toBe(
      false,
    );
  });

  test("another session, or another screen: show it", () => {
    expect(shouldPresent(message(), { kind: "session", computerId: "c1", sessionId: "s2" })).toBe(
      true,
    );
    expect(shouldPresent(message(), { kind: "session", computerId: "c2", sessionId: "s1" })).toBe(
      true,
    );
    expect(shouldPresent(message(), { kind: "other" })).toBe(true);
  });

  test("a PROJECT record's screen matches its computer's id", () => {
    // docs/fix/push-computer-claim.md: the screen holds the RECORD id, the hint
    // the computer id. Mutation: compare the two whole → red.
    const screen = {
      kind: "session" as const,
      computerId: "c1.0123456789abcdef",
      sessionId: "s1",
    };
    expect(presentFromHints({ tn: { computerId: "c1", sessionId: "s1" } }, screen)).toBe(false);
    expect(presentFromHints({ tn: { computerId: "c1", sessionId: "s2" } }, screen)).toBe(true);
    expect(presentFromHints({ tn: { computerId: "c", sessionId: "s1" } }, screen)).toBe(true);
    expect(presentFromHints({ tn: { sessionId: "s1" } }, screen)).toBe(true);
  });

  test("an unverifiable notification is always shown (never a silent drop)", () => {
    // It cannot be answered, but the person must see that something arrived
    // (decision 8: "never a silent loss").
    expect(shouldPresent(undefined, { kind: "session", computerId: "c1", sessionId: "s1" })).toBe(
      true,
    );
  });
});

// docs/feat/mobile-notifications.md Design 7: the foreground handler reads only
// the routing HINTS (it cannot decrypt), and shows unless it is on that session.
describe("presentFromHints (the handler's decision)", () => {
  const onSession = { kind: "session" as const, computerId: "c1", sessionId: "s1" };

  test("no hints: shown (never a silent drop)", () => {
    expect(presentFromHints({}, onSession)).toBe(true);
    expect(presentFromHints(null, onSession)).toBe(true);
    expect(presentFromHints({ tn: "not an object" }, onSession)).toBe(true);
  });

  test("on that very session: hidden; another session: shown", () => {
    expect(presentFromHints({ tn: { computerId: "c1", sessionId: "s1" } }, onSession)).toBe(false);
    expect(presentFromHints({ tn: { computerId: "c1", sessionId: "s2" } }, onSession)).toBe(true);
    // A hostile relay's hints can at most HIDE a banner for a session it names:
    // it cannot make the app answer anything (Design 3), and the person still
    // sees the sheet when they open the app.
    expect(presentFromHints({ tn: { computerId: "c1", sessionId: "s1" } }, { kind: "other" })).toBe(
      true,
    );
  });
});
