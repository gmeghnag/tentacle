import { describe, expect, test } from "bun:test";
import { safeHref } from "../src/safe-href.ts";

describe("safeHref", () => {
  test("web and mail links pass", () => {
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeHref("http://example.com")).toBe("http://example.com/");
    expect(safeHref("mailto:a@example.com")).toBe("mailto:a@example.com");
  });
  test("script, data and relative targets stay text", () => {
    for (const href of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,x",
      "/relative",
      "",
      "vbscript:x",
    ]) {
      expect(safeHref(href)).toBeNull();
    }
  });
});
