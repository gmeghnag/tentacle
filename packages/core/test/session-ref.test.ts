/**
 * Short session ids and prefix resolution (docs/feat/session-short-id.md).
 *
 * RED before the module existed: `session-ref.ts` did not exist, and no
 * command accepted a prefix (`flags.ts` took a full UUID only).
 */
import { describe, expect, test } from "bun:test";
import {
  MIN_SESSION_REF,
  SHORT_SESSION_ID,
  acceptsResumeWord,
  ambiguousSessionText,
  isFullSessionId,
  isHexRef,
  matchSessionRef,
  shortSessionId,
  shortSessionIds,
} from "../src/index.ts";

const A = "aaaa1111-0000-4000-8000-000000000001";
const B = "aaaa1122-0000-4000-8000-000000000002";
const C = "bbbb2222-0000-4000-8000-000000000003";

describe("session id shapes", () => {
  test("a full uuid is recognised, case-insensitively", () => {
    expect(isFullSessionId(A)).toBe(true);
    expect(isFullSessionId(A.toUpperCase())).toBe(true);
    expect(isFullSessionId("aaaa1111")).toBe(false);
    expect(isFullSessionId("not a uuid")).toBe(false);
  });

  test("a hex ref is what a prefix may look like", () => {
    expect(isHexRef("aaaa")).toBe(true);
    expect(isHexRef("AAAA")).toBe(true);
    expect(isHexRef("aaaa1111-0000")).toBe(true);
    expect(isHexRef("zzzz")).toBe(false); // not hex: a word/name, today's behaviour
    expect(isHexRef("-aaaa")).toBe(false);
  });

  test("only a hex ref of at least 4 characters is taken as a resume value", () => {
    expect(MIN_SESSION_REF).toBe(4);
    expect(acceptsResumeWord("aaaa")).toBe(true);
    expect(acceptsResumeWord("aaa")).toBe(false);
    expect(acceptsResumeWord("cafe")).toBe(true); // D4: given back to the positionals instead
    expect(acceptsResumeWord("nope")).toBe(false);
    expect(acceptsResumeWord(A)).toBe(true);
  });
});

describe("matchSessionRef", () => {
  const items = [{ id: A }, { id: B }, { id: C }];

  test("an exact id always wins, even when it is also a prefix of another", () => {
    expect(matchSessionRef(A, items)).toEqual({ kind: "one", item: { id: A } });
  });

  test("a unique prefix is one", () => {
    expect(matchSessionRef("bbbb", items)).toEqual({ kind: "one", item: { id: C } });
    expect(matchSessionRef(B, items)).toEqual({
      kind: "one",
      item: { id: B },
    });
  });

  test("a shared prefix is many, with every candidate", () => {
    const got = matchSessionRef("aaaa", items);
    expect(got.kind).toBe("many");
    if (got.kind !== "many") return;
    expect(got.items.map((i) => i.id)).toEqual([A, B]);
  });

  test("fewer than 4 characters is short, never a match", () => {
    expect(matchSessionRef("aaa", items)).toEqual({ kind: "short" });
    expect(matchSessionRef("a", items)).toEqual({ kind: "short" });
  });

  test("nothing matching is none", () => {
    expect(matchSessionRef("cccc", items)).toEqual({ kind: "none" });
  });

  test("matching is case-insensitive", () => {
    expect(matchSessionRef("BBBB", items)).toEqual({ kind: "one", item: { id: C } });
  });

  test("an id listed twice is one candidate, not an ambiguity", () => {
    expect(matchSessionRef("bbbb", [{ id: C }, { id: C }])).toEqual({
      kind: "one",
      item: { id: C },
    });
  });

  test("a prefix may span a dash", () => {
    expect(matchSessionRef("aaaa1111-0", [{ id: A }, { id: C }])).toEqual({
      kind: "one",
      item: { id: A },
    });
  });
});

describe("shortSessionIds", () => {
  test("the default is 6 characters", () => {
    expect(SHORT_SESSION_ID).toBe(6);
    expect(shortSessionId(A)).toBe("aaaa11");
    expect(shortSessionIds([A, C]).get(C)).toBe("bbbb22");
  });

  test("a collision lengthens both, and only those", () => {
    const d = "aaaa1133-0000-4000-8000-00000000000f";
    const ids = shortSessionIds([A, B, d]);
    expect(ids.get(A)).toBe("aaaa111");
    expect(ids.get(B)).toBe("aaaa112");
    expect(ids.get(d)).toBe("aaaa113");
    // a non-colliding id of another listing stays 6 — checked against the pair
    const two = shortSessionIds([A, C]);
    expect(two.get(A)).toBe("aaaa11");
    expect(two.get(C)).toBe("bbbb22");
  });

  test("a shortened id never ends in a dash", () => {
    // 6 characters would be "abcdef-"; the dash is a read-back hazard.
    const x = "abcdef-1-0000-4000-8000-000000000001";
    const y = "abcdef-2-0000-4000-8000-000000000002";
    const ids = shortSessionIds([x, y]);
    expect(ids.get(x)).toBe("abcdef-1");
    expect(ids.get(y)).toBe("abcdef-2");
  });

  test("an id shorter than the short length is shown whole", () => {
    const ids = shortSessionIds(["abc", C]);
    expect(ids.get("abc")).toBe("abc");
    expect(ids.get(C)).toBe("bbbb22");
  });

  test("the same id twice does not lengthen itself", () => {
    expect(shortSessionIds([A, A]).get(A)).toBe("aaaa11");
  });
});

describe("ambiguousSessionText", () => {
  test("names the ref, and each candidate with its short id", () => {
    const text = ambiguousSessionText("aaaa", [
      { id: A, name: "first", folder: "/work/one" },
      { id: B, name: "(unreadable)", folder: "/work/two" },
    ]);
    const lines = text.split("\n");
    expect(lines[0]).toBe('session "aaaa" is ambiguous; type more of the id:');
    expect(lines[1]).toBe("  aaaa111 · first · /work/one");
    expect(lines[2]).toBe("  aaaa112 · (unreadable) · /work/two");
  });

  test("caps the list at 10 and counts the rest", () => {
    const rows = Array.from({ length: 13 }, (_, i) => ({
      id: `cafe0000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
      name: `n${i}`,
      folder: "/w",
    }));
    const lines = ambiguousSessionText("cafe", rows).split("\n");
    expect(lines).toHaveLength(1 + 10 + 1);
    expect(lines[11]).toBe("  … and 3 more");
  });

  test("a row with no readable folder keeps its name and drops the folder tail", () => {
    // The one deliberate shape of this task: a candidate the store can name but
    // not place (`(not saved here)`, an unreadable file) has no cwd to show.
    const text = ambiguousSessionText("aaaa", [{ id: A, name: "(not saved here)", folder: "" }]);
    expect(text.split("\n")[1]).toBe("  aaaa11 · (not saved here)");
  });
});
