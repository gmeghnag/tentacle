import { describe, expect, test } from "bun:test";
import { localAutoAccept } from "../src/run-ui.ts";

describe("localAutoAccept", () => {
  test("starts as given; set changes it (Shift+Tab); no one else flips it", () => {
    const on = localAutoAccept(true);
    expect(on.current()).toBe(true);
    on.set(false);
    expect(on.current()).toBe(false);
    expect(localAutoAccept(false).current()).toBe(false);
    expect(typeof on.onChange(() => {})).toBe("function");
  });
});
