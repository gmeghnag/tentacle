import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import * as P from "../src/index.ts";

// docs/feat/sessions-swipe.md D3. Namespace access: on a tree without
// `session/unarchive` every case fails on its ASSERTION, not on an import.
const methods = P.Method as Record<string, string>;
const requests = P.RequestSchemas as Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;

describe("session/unarchive", () => {
  test("U1 registered: params { sessionId }, result { unarchived }", () => {
    expect(methods.Unarchive).toBe("session/unarchive");
    const schemas = requests["session/unarchive"];
    expect(schemas?.params.safeParse({ sessionId: "s" }).success).toBe(true);
    expect(schemas?.params.safeParse({}).success).toBe(false);
    expect(schemas?.params.safeParse({ sessionId: "" }).success).toBe(false);
    expect(schemas?.result.safeParse({ unarchived: true }).success).toBe(true);
    expect(schemas?.result.safeParse({ unarchived: "yes" }).success).toBe(false);
  });

  test("U2 strip schemas: an unknown field is dropped, never refused", () => {
    const schemas = requests["session/unarchive"];
    expect(schemas?.params.parse({ sessionId: "s", extra: 1 })).toEqual({ sessionId: "s" });
    expect(schemas?.result.parse({ unarchived: false, extra: 1 })).toEqual({ unarchived: false });
  });
});
