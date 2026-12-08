import { describe, expect, test } from "bun:test";
import { findTrailingToolCallMarkup, xmlLeakNote } from "../src/tool-call-leak.ts";

/** The incident's own shape (log line 572): prose, then a call, `path` twice. */
const LINE_572 = [
  "Ora il test principale.<tool_call>",
  "<function=fs_write>",
  "<parameter=path>",
  "app/test/library.test.ts",
  "</parameter>",
  "<parameter=content>",
  "test('x', () => {});",
  "</parameter>",
  "<parameter=path>",
  "app/test/library.test.ts",
  "</parameter>",
  "</function>",
  "</tool_call>",
].join("\n");

/** A well-formed call with distinct parameters and no prose. */
const WELL_FORMED = [
  "<tool_call>",
  "<function=fs_read>",
  "<parameter=path>",
  "src/index.ts",
  "</parameter>",
  "</function>",
  "</tool_call>",
].join("\n");

describe("findTrailingToolCallMarkup", () => {
  test("detects the incident's shape and names the repeated parameter", () => {
    const leak = findTrailingToolCallMarkup(LINE_572, ["fs_write"]);
    if (!leak) {
      throw new Error("expected a tool-call leak");
    }
    expect(leak.calls).toHaveLength(1);
    expect(leak.calls[0]?.name).toBe("fs_write");
    expect(leak.calls[0]?.reasons).toEqual(["parameter `path` appears more than once"]);
    expect(xmlLeakNote(leak)).toContain("`fs_write`");
  });

  test("detects a well-formed call with no reason to report", () => {
    const leak = findTrailingToolCallMarkup(WELL_FORMED, ["fs_read"]);
    if (!leak) {
      throw new Error("expected a tool-call leak");
    }
    expect(leak.calls).toEqual([{ name: "fs_read", reasons: [] }]);
  });

  test("detects the Hermes JSON body, its broken variant, and ignores a nameless one", () => {
    const json = '<tool_call>\n{"name": "fs_write", "arguments": {"path": "a"}}\n</tool_call>';
    expect(findTrailingToolCallMarkup(json, ["fs_write"])?.calls).toEqual([
      { name: "fs_write", reasons: [] },
    ]);

    const broken = '<tool_call>\n{"name": "fs_write", "arguments": {"path":}\n</tool_call>';
    const leak = findTrailingToolCallMarkup(broken, ["fs_write"]);
    expect(leak?.calls[0]?.name).toBe("fs_write");
    expect(leak?.calls[0]?.reasons).toEqual(["its arguments are not valid JSON"]);

    expect(
      findTrailingToolCallMarkup('<tool_call>\n{"arguments": {}}\n</tool_call>'),
    ).toBeUndefined();
  });

  test("a quoted example inside a code fence is not a call", () => {
    const closed = ["Here is the shape:", "```", LINE_572, "```"].join("\n");
    expect(findTrailingToolCallMarkup(closed, ["fs_write"])).toBeUndefined();

    // The reply ends right at the closer, but the opener sits inside an
    // unclosed fence.
    const open = ["Here is the shape:", "~~~", WELL_FORMED].join("\n");
    expect(findTrailingToolCallMarkup(open, ["fs_read"])).toBeUndefined();
  });

  test("markup in prose, or a call followed by a sentence, is accepted", () => {
    expect(
      findTrailingToolCallMarkup("The `<tool_call>` tag marks a Hermes call."),
    ).toBeUndefined();
    expect(findTrailingToolCallMarkup(`${WELL_FORMED}\nThat is the shape.`)).toBeUndefined();
  });

  test("a block cut at the output limit (no closer) is not this guard's business", () => {
    expect(
      findTrailingToolCallMarkup(LINE_572.slice(0, LINE_572.indexOf("</tool_call>"))),
    ).toBeUndefined();
  });

  test("reports an unavailable tool and every trailing block", () => {
    const two = [WELL_FORMED, WELL_FORMED.replace("fs_read", "fs_write")].join("\n");
    const leak = findTrailingToolCallMarkup(two, ["fs_read"]);
    if (!leak) {
      throw new Error("expected a tool-call leak");
    }
    expect(leak.calls.map((call) => call.name)).toEqual(["fs_read", "fs_write"]);
    expect(leak.calls[1]?.reasons).toContain("no tool named `fs_write` is available");
  });

  test("never echoes a name or parameter outside the allow-list", () => {
    const hostile = [
      "<tool_call>",
      "<function=../../etc/passwd>",
      "<parameter=../x>a</parameter>",
      "<parameter=../x>b</parameter>",
      "</function>",
      "</tool_call>",
    ].join("\n");
    const leak = findTrailingToolCallMarkup(hostile);
    if (!leak) {
      throw new Error("expected a tool-call leak");
    }
    expect(leak.calls[0]?.name).toBeUndefined();
    expect(leak.calls[0]?.reasons).toEqual(["a parameter appears more than once"]);
    const note = xmlLeakNote(leak);
    expect(note).not.toContain("passwd");
    expect(note).not.toContain("../x");
    expect(note).toContain("a tool call");
  });
});
