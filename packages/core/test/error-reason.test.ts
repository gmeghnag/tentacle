import { describe, expect, test } from "bun:test";
import { errorDetail, splitError } from "../src/error-reason.ts";

class ModelRequestError extends Error {
  override name = "ModelRequestError";
}

function withCode(message: string, code: unknown): Error {
  return Object.assign(new Error(message), { code });
}

describe("splitError / errorDetail", () => {
  test("an Error shows its message only, never the class", () => {
    expect(splitError(new Error("boom"))).toEqual({ why: "boom" });
    expect(errorDetail(new TypeError("x"))).toBe("x");
    expect(errorDetail(new ModelRequestError("model request failed with status 400"))).toBe(
      "model request failed with status 400",
    );
  });

  test("an errno goes after the sentence", () => {
    const e = withCode("EEXIST: file exists, mkdir 'a'", "EEXIST");
    expect(splitError(e)).toEqual({ why: "file exists, mkdir 'a'", errno: "EEXIST" });
    expect(errorDetail(e)).toBe("file exists, mkdir 'a' (EEXIST)");
  });

  test("a code that is not an errno leaves the message whole", () => {
    expect(splitError(withCode("ERR_X: nope", "ERR_X"))).toEqual({ why: "ERR_X: nope" });
    expect(splitError(withCode("bad", 400))).toEqual({ why: "bad" });
  });

  test("a non-Error value: String(value), one <Word>Error: prefix stripped", () => {
    expect(errorDetail("raw")).toBe("raw");
    expect(errorDetail("Error: x")).toBe("x");
    expect(errorDetail("Not an Error: x")).toBe("Not an Error: x");
    expect(errorDetail(null)).toBe("null");
    expect(errorDetail(undefined)).toBe("undefined");
  });

  test("an Error's message is shown as written, even if it starts with Error:", () => {
    expect(errorDetail(new Error("Error: wrapped"))).toBe("Error: wrapped");
  });

  test("nothing left gives an empty detail", () => {
    expect(errorDetail(new Error(""))).toBe("");
    expect(errorDetail(withCode("", "EPIPE"))).toBe("(EPIPE)");
  });
});
