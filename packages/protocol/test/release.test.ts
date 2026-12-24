import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import * as P from "../src/index.ts";

// Namespace access: on a tree without `session/release` (or `adopt`) every case
// fails on its ASSERTION (an absent schema parses nothing, an absent method is
// undefined), not on a missing import — so this file is red before the change.
const parses = (schema: z.ZodTypeAny | undefined, value: unknown): boolean | undefined =>
  schema?.safeParse(value).success;
const methods = P.Method as Record<string, string>;
const codes = P.DomainErrorCode as Record<string, number>;
const requests = P.RequestSchemas as Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;

describe("session/release + session/open{adopt} (docs/feat/remote-access-u0c.md)", () => {
  test("R1 session/release is registered: params { sessionId }, result {}", () => {
    expect(methods.Release).toBe("session/release");
    const schemas = requests["session/release"];
    expect(parses(schemas?.params, { sessionId: "s" })).toBe(true);
    expect(parses(schemas?.params, {})).toBe(false);
    expect(parses(schemas?.params, { sessionId: "" })).toBe(false);
    expect(parses(schemas?.result, {})).toBe(true);
  });

  test("R2 session/open KEEPS adopt: it is not stripped, and it is a boolean", () => {
    expect(P.OpenParamsSchema.parse({ sessionId: "s", adopt: true })).toEqual({
      sessionId: "s",
      adopt: true,
    });
    expect(parses(P.OpenParamsSchema, { sessionId: "s", adopt: "yes" })).toBe(false);
    // Absent stays absent (the daemon's default is "do not adopt").
    expect("adopt" in P.OpenParamsSchema.parse({ sessionId: "s" })).toBe(false);
    // adopt is additive: the params an older client sends still parse.
    expect(parses(P.OpenParamsSchema, { sessionId: "s", create: true })).toBe(true);
  });

  test("R3 ReleaseRefused has its own code, unique among the domain codes", () => {
    expect(typeof codes.ReleaseRefused).toBe("number");
    expect(codes.ReleaseRefused).toBeLessThanOrEqual(-32023);
    expect(new Set(Object.values(codes)).size).toBe(Object.values(codes).length);
  });

  test("R4 the refusal reason guard: every known reason, nothing else", () => {
    // `schedules` is GONE: an armed wake is no longer a refusal (it is CARRIED —
    // docs/feat/hop-carry-schedules.md D3/D4 respect the release's reasons).
    expect(P.RELEASE_REFUSED_REASONS).toEqual([
      "turn",
      "queued",
      "attached",
      "children",
      "jobs",
      "protocol_skew",
    ]);
    for (const reason of P.RELEASE_REFUSED_REASONS) {
      expect(P.isReleaseRefusedReason(reason)).toBe(true);
    }
    // Forward compatibility: a newer daemon's reason is NOT a known one (the
    // client reads it as a generic refusal rather than failing the payload).
    expect(P.isReleaseRefusedReason("some_future_reason")).toBe(false);
    expect(P.isReleaseRefusedReason(7)).toBe(false);
    expect(P.isReleaseRefusedReason(undefined)).toBe(false);
  });
});
