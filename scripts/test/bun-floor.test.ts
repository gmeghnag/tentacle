import { describe, expect, test } from "bun:test";
import { bunFloorViolation } from "../bun-floor.ts";

describe("bunFloorViolation (the build-time Bun floor)", () => {
  test("refuses an older Bun, naming the running and the required version", () => {
    const text = bunFloorViolation("1.4.3", ">=1.4.5");
    expect(text).toContain("1.4.3");
    expect(text).toContain("1.4.5");
    expect(text).toContain("bun upgrade");
  });

  test("refuses one patch below the floor", () => {
    expect(bunFloorViolation("1.4.4", ">=1.4.5")).toBeDefined();
  });

  test("accepts the floor and anything above it, compared numerically", () => {
    for (const actual of ["1.4.5", "1.4.10", "1.5.0", "2.0.0"]) {
      expect({ actual, text: bunFloorViolation(actual, ">=1.4.5") }).toEqual({
        actual,
        text: undefined,
      });
    }
  });

  test("compares a pre-release on its x.y.z core", () => {
    expect(bunFloorViolation("1.4.5-canary.1", ">=1.4.5")).toBeUndefined();
    expect(bunFloorViolation("1.4.4-canary.1", ">=1.4.5")).toBeDefined();
  });

  test("throws on a malformed engines value or version, never passes", () => {
    for (const engines of ["^1.4.5", "", "1.4.5", ">=1.4"]) {
      expect(() => bunFloorViolation("1.4.5", engines)).toThrow();
    }
    expect(() => bunFloorViolation("", ">=1.4.5")).toThrow();
  });
});
