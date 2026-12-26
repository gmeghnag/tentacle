import { describe, expect, test } from "bun:test";
import { DEFAULT_TOKEN_RATE, TOKEN_RATE_VALUES } from "../src/token-rate-mode.ts";

// `tui.tokenRate` default (docs/fix/token-rate-default.md): ONE constant for
// every runtime, owner decision 2026-12-27 — `both`; `off` stays selectable.
describe("DEFAULT_TOKEN_RATE", () => {
  test("is `both`, one of the selectable values, and `off` stays selectable", () => {
    expect(DEFAULT_TOKEN_RATE).toBe("both");
    expect(TOKEN_RATE_VALUES).toContain(DEFAULT_TOKEN_RATE);
    expect(TOKEN_RATE_VALUES).toContain("off");
  });
});
