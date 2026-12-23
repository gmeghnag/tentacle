import { describe, expect, test } from "bun:test";
import { localAutoAccept } from "../src/run-ui.ts";

describe("localAutoAccept", () => {
  test("starts as given; set changes it (Shift+Tab); no one else flips it", () => {
    const on = localAutoAccept("on");
    expect(on.current()).toBe("on");
    on.set("off");
    expect(on.current()).toBe("off");
    expect(localAutoAccept("off").current()).toBe("off");
    expect(typeof on.onChange(() => {})).toBe("function");
  });
});
