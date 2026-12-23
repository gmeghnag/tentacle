import { describe, expect, test } from "bun:test";
import {
  Method,
  OpenParamsSchema,
  OpenResultSchema,
  PROTOCOL_VERSION,
  RequestSchemas,
  SessionUpdateSchema,
  SetAutoAcceptParamsSchema,
  SetAutoAcceptResultSchema,
  UPDATE_CLASS,
  SessionUpdateSchema as Union,
} from "../src/index.ts";

// docs/feat/session-auto-accept.md — slice 1 (protocol).
describe("session/set_auto_accept", () => {
  test("is registered with its params and result", () => {
    expect(Method.SetAutoAccept).toBe("session/set_auto_accept");
    expect(RequestSchemas[Method.SetAutoAccept].params).toBe(SetAutoAcceptParamsSchema);
    expect(RequestSchemas[Method.SetAutoAccept].result).toBe(SetAutoAcceptResultSchema);
  });

  test("params: a session and a three-state `mode`, nothing else", () => {
    for (const mode of ["off", "on", "guarded"] as const) {
      expect(SetAutoAcceptParamsSchema.parse({ sessionId: "S", mode })).toEqual({
        sessionId: "S",
        mode,
      });
    }
    // An unknown extra field is stripped (forward compat, protocol 10).
    expect(SetAutoAcceptParamsSchema.parse({ sessionId: "S", mode: "on", by: "x" })).toEqual({
      sessionId: "S",
      mode: "on",
    });
    // docs/feat/decision-guard.md R4.1: the old boolean is refused, never read
    // as a mode (a mixed pair fails at `initialize`, by the version bump).
    for (const bad of [
      { sessionId: "S" },
      { sessionId: "S", on: true },
      { sessionId: "S", mode: true },
      { sessionId: "S", mode: "deny" },
      { sessionId: "S", mode: null },
      { mode: "on" },
      { sessionId: "", mode: "on" },
    ]) {
      expect(SetAutoAcceptParamsSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("result: the session's value after applying", () => {
    expect(SetAutoAcceptResultSchema.parse({ mode: "on" })).toEqual({ mode: "on" });
    expect(SetAutoAcceptResultSchema.parse({ mode: "guarded" })).toEqual({ mode: "guarded" });
    expect(SetAutoAcceptResultSchema.safeParse({}).success).toBe(false);
    expect(SetAutoAcceptResultSchema.safeParse({ on: true }).success).toBe(false);
  });

  test("the `auto_accept` update is a display class", () => {
    expect(UPDATE_CLASS.auto_accept).toBe("display");
    expect(
      SessionUpdateSchema.safeParse({ type: "auto_accept", mode: "on", by: "laptop" }).success,
    ).toBe(true);
    expect(SessionUpdateSchema.safeParse({ type: "auto_accept", mode: "off" }).success).toBe(true);
    expect(SessionUpdateSchema.safeParse({ type: "auto_accept", mode: "guarded" }).success).toBe(
      true,
    );
    // `mode` is required (the old `on` is not it); a bad `by` is refused rather than trusted.
    expect(SessionUpdateSchema.safeParse({ type: "auto_accept" }).success).toBe(false);
    expect(SessionUpdateSchema.safeParse({ type: "auto_accept", on: true }).success).toBe(false);
    expect(
      SessionUpdateSchema.safeParse({ type: "auto_accept", mode: "on", by: "x".repeat(65) })
        .success,
    ).toBe(false);
    // An unknown extra field is stripped, never an error.
    const parsed = Union.parse({ type: "auto_accept", mode: "on", extra: 1 });
    expect(parsed).toEqual({ type: "auto_accept", mode: "on" });
  });

  test("OpenParams.autoAccept seeds a created session; OpenResult.autoAccept is the snapshot", () => {
    expect(OpenParamsSchema.parse({ create: true, autoAccept: "guarded" })).toEqual({
      create: true,
      autoAccept: "guarded",
    });
    expect(OpenParamsSchema.parse({ create: true })).toEqual({ create: true });
    expect(OpenParamsSchema.safeParse({ create: true, autoAccept: true }).success).toBe(false);
    expect(OpenParamsSchema.safeParse({ create: true, autoAccept: "deny" }).success).toBe(false);

    const base = { sessionId: "S", epoch: "e", created: false, resync: false };
    expect(OpenResultSchema.parse({ ...base, autoAccept: "on", guard: true })).toEqual({
      ...base,
      autoAccept: "on",
      guard: true,
    });
    // An older daemon sends neither; absent is legal and means "not shared".
    expect(OpenResultSchema.parse(base)).toEqual(base);
    expect(OpenResultSchema.safeParse({ ...base, autoAccept: true }).success).toBe(false);
  });

  test("no protocol bump: a method, a display update and optional fields are free", () => {
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(19);
  });
});
