import { describe, expect, test } from "bun:test";
import { SessionContextResultSchema } from "../src/index.ts";

// docs/feat/context-exhaustion-s2.md D6: an optional, additive `window` field.
describe("session/context result window", () => {
  test("parses without `window` (an older daemon)", () => {
    const r = SessionContextResultSchema.parse({ used: 10, exact: false });
    expect(r.window).toBeUndefined();
  });

  test("parses with `window`, server optional", () => {
    const full = SessionContextResultSchema.parse({
      used: 10,
      exact: true,
      window: { configured: 115_000, server: 32_000, effective: 32_000 },
    });
    expect(full.window).toEqual({ configured: 115_000, server: 32_000, effective: 32_000 });
    const noServer = SessionContextResultSchema.parse({
      used: 10,
      exact: true,
      window: { configured: 115_000, effective: 115_000 },
    });
    expect(noServer.window?.server).toBeUndefined();
  });

  test("rejects a non-positive window", () => {
    expect(
      SessionContextResultSchema.safeParse({
        used: 1,
        exact: true,
        window: { configured: 0, effective: 0 },
      }).success,
    ).toBe(false);
  });
});
