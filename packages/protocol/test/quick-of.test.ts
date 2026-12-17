/**
 * generic-ask S2 (docs/feat/generic-ask-quick.md Design 1–2): THE quick option
 * of a role, never "the first", and the push / Live Activity option payloads
 * carrying `role` + the flags instead of a legacy `kind`.
 */
import { describe, expect, test } from "bun:test";
import {
  ActivityAskOptionSchema,
  PushAskOptionSchema,
  type QuickFlags,
  isQuickAnswer,
  quickOf,
} from "../src/index.ts";

type O = QuickFlags & { readonly optionId: string };

const allowQ: O = { optionId: "aq", role: "allow", quick: true };
const denyQ: O = { optionId: "dq", role: "deny", quick: true };
const allowPlain: O = { optionId: "ap", role: "allow" };
const allowLasting: O = { optionId: "al", role: "allow", lasting: true };

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) {
    return [items.slice()];
  }
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe("quickOf", () => {
  test("the unique valid quick option of each role", () => {
    const set = [allowPlain, allowQ, allowLasting, denyQ];
    expect(quickOf(set, "allow")?.optionId).toBe("aq");
    expect(quickOf(set, "deny")?.optionId).toBe("dq");
  });

  test("none when there is no quick option of the role", () => {
    expect(quickOf([allowPlain, allowLasting, denyQ], "allow")).toBeUndefined();
    expect(quickOf([allowQ], "deny")).toBeUndefined();
    expect(quickOf([], "allow")).toBeUndefined();
  });

  test("none when two valid quick options share a role (ambiguous: fail closed)", () => {
    const two = [allowQ, { optionId: "aq2", role: "allow", quick: true }, denyQ];
    expect(quickOf(two, "allow")).toBeUndefined();
    expect(quickOf(two, "deny")?.optionId).toBe("dq");
  });

  test("a quick flag on a lasting / field / danger option is no quick answer", () => {
    const bad: O[] = [
      { optionId: "l", role: "allow", quick: true, lasting: true },
      { optionId: "fo", role: "allow", quick: true, field: { kind: "minutes" } },
      { optionId: "fb", role: "allow", quick: true, field: true },
      { optionId: "do", role: "allow", quick: true, danger: { risk: "r" } },
      { optionId: "db", role: "allow", quick: true, danger: true },
    ];
    for (const option of bad) {
      expect(isQuickAnswer(option, "allow")).toBe(false);
      expect(quickOf([option], "allow")).toBeUndefined();
    }
    // `false` flags are absent (the payloads' booleans).
    expect(
      isQuickAnswer({ role: "allow", quick: true, danger: false, field: false }, "allow"),
    ).toBe(true);
  });

  test("an unknown role is never a quick answer", () => {
    const reply: O = { optionId: "r", role: "reply", quick: true };
    expect(quickOf([reply], "allow")).toBeUndefined();
    expect(quickOf([reply], "deny")).toBeUndefined();
  });

  test("the same answer for every permutation of a set", () => {
    const set = [
      { optionId: "share_public", role: "allow" },
      { optionId: "share_link", role: "allow", quick: true },
      { optionId: "lease", role: "allow", field: { kind: "minutes" } },
      { optionId: "reject_once", role: "deny", quick: true },
    ];
    for (const order of permutations(set)) {
      expect(quickOf(order, "allow")?.optionId).toBe("share_link");
      expect(quickOf(order, "deny")?.optionId).toBe("reject_once");
    }
  });
});

describe("push / Live Activity option payloads", () => {
  test("an option without `role` fails; a legacy `kind` is stripped", () => {
    expect(
      PushAskOptionSchema.safeParse({ optionId: "a", kind: "allow_once", name: "A" }).success,
    ).toBe(false);
    expect(ActivityAskOptionSchema.safeParse({ optionId: "a", kind: "allow_once" }).success).toBe(
      false,
    );
    const push = PushAskOptionSchema.parse({
      optionId: "a",
      role: "allow",
      quick: true,
      kind: "x",
      name: "A",
    });
    expect(push).toEqual({ optionId: "a", role: "allow", quick: true, name: "A" });
    const la = ActivityAskOptionSchema.parse({
      optionId: "a",
      role: "deny",
      quick: true,
      kind: "x",
    });
    expect(la).toEqual({ optionId: "a", role: "deny", quick: true });
  });
});
