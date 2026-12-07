import { expect, test } from "bun:test";
import { dotShape } from "../src/status-dot-shape.ts";

test("T5: the wait dot is drawn differently from the offline ring, not by colour alone", () => {
  expect(dotShape("wait")).not.toBe(dotShape("offline"));
  expect(dotShape("offline")).toBe("ring");
  for (const tone of ["online", "running", "attention"] as const) {
    expect(dotShape(tone)).toBe("filled");
  }
});
