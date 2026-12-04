/**
 * The one name grammar and the one refused-name sentence, shared by a
 * sub-agent's slug and a background job's name (docs/feat/job-rows-s3.md D3).
 * Extracted from `AgentJobLedger` unchanged; the ledger's own tests stay green
 * (behaviour-preserving extraction) and this is the direct table.
 */
import { describe, expect, test } from "bun:test";
import { assignName, unusedNameText } from "../src/item-name.ts";

describe("assignName", () => {
  test("a valid, unused name is the name", () => {
    expect(assignName("nap", new Set())).toBe("nap");
    expect(assignName("bg-watch-2", new Set())).toBe("bg-watch-2");
  });

  test("a name already taken gets the lowest free `-N`, and `taken` records it", () => {
    const taken = new Set<string>();
    expect(assignName("nap", taken)).toBe("nap");
    expect(assignName("nap", taken)).toBe("nap-2");
    expect(assignName("nap", taken)).toBe("nap-3");
    expect(assignName("nap-2", taken)).toBe("nap-2-2");
    expect([...taken]).toEqual(["nap", "nap-2", "nap-3", "nap-2-2"]);
  });

  test("a name at the limit is cut before the suffix, so `-N` never overflows", () => {
    const long = "a".repeat(20);
    const taken = new Set([long]);
    const next = assignName(long, taken);
    expect(next).toBe(`${"a".repeat(17)}-2`);
    expect(next?.length).toBe(19);
  });

  test("`-99` exhausted: no name at all (never a reused one)", () => {
    const taken = new Set<string>(["nap"]);
    for (let n = 2; n <= 99; n++) {
      taken.add(`nap-${n}`);
    }
    expect(assignName("nap", taken)).toBeUndefined();
  });

  test("an invalid request is no name (no coercion, no error)", () => {
    for (const bad of ["", "Nap", "bg-3", "2fast", "-lead", "a".repeat(21), "a b", "na\tp"]) {
      expect(assignName(bad, new Set())).toBeUndefined();
    }
  });
});

describe("unusedNameText", () => {
  test("nothing asked: nothing said", () => {
    expect(unusedNameText(undefined, "bg-1")).toBe("");
  });

  test("the one sentence, quoting the ask and naming the id the model must use", () => {
    const text = unusedNameText("Nap", "bg-2");
    expect(text).toBe(
      ` The name "Nap" was not used (lowercase a-z, 0-9, '-', at most 20, starting with a letter); call it bg-2.`,
    );
    expect(text.startsWith(" ")).toBe(true);
  });

  test("a hostile ask is quoted as data, cut to 40 chars, never interpreted", () => {
    const ask = `${"x".repeat(60)}`;
    const text = unusedNameText(ask, "sa-1");
    expect(text).toContain(JSON.stringify(ask.slice(0, 40)));
    expect(text).not.toContain("x".repeat(41));
    expect(unusedNameText("Evil\u001b[31m", "bg-1")).toContain(JSON.stringify("Evil\u001b[31m"));
  });
});
