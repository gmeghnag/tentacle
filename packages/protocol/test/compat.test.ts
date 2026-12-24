/**
 * docs/feat/protocol-n-minus-1.md — the `compat/` codec, pure: the 45 step's
 * projections parse under the REAL protocol-44 schemas (T2, the vendored
 * v0.16.0 copy), `guarded` never reads as `on` (T3), the registry covers the
 * served window and a new `mandatory`/`blocking` kind needs a step (T4), push
 * payloads did not move (T6), and the codec composes and passes through.
 */
import { describe, expect, test } from "bun:test";
import type { ZodTypeAny } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { modeTo44, step } from "../src/compat/decision-guard.ts";
import { STEPS } from "../src/compat/steps.ts";
import {
  ActivityAttributesSchema,
  ActivityContentStateSchema,
  DomainErrorCode,
  MIN_PROTOCOL_VERSION,
  OpenParamsSchema,
  OpenResultSchema,
  PROTOCOL_VERSION,
  PermissionRequestUpdateSchema,
  PushPayloadSchema,
  SetAutoAcceptParamsSchema,
  UPDATE_CLASS,
  type WireStep,
  codecFor,
  isNeutralized,
  isRefusal,
  servesVersion,
  stepsFor,
} from "../src/index.ts";

// The real protocol-44 schemas (v0.16.0, vendored for J1; computed paths: they
// typecheck at their own version, not ours).
const V44 = "../../daemon/test/compat/v0.16.0/packages/protocol/src";
const load = async <T>(file: string): Promise<T> => (await import(`${V44}/${file}`)) as T;
const p44 = {
  ...(await load<{ PROTOCOL_VERSION: number }>("version.ts")),
  ...(await load<{ RequestSchemas: Record<string, { params: ZodTypeAny; result: ZodTypeAny }> }>(
    "methods.ts",
  )),
  ...(await load<{
    SessionUpdateParamsSchema: ZodTypeAny;
    SessionUpdateSchema: ZodTypeAny;
    UPDATE_CLASS: Record<string, string>;
  }>("updates.ts")),
  ...(await load<{ PushPayloadSchema: ZodTypeAny }>("push.ts")),
  ...(await load<{ ActivityContentStateSchema: ZodTypeAny; ActivityAttributesSchema: ZodTypeAny }>(
    "live-activity.ts",
  )),
};

const MODES = ["off", "on", "guarded"] as const;
const codec44 = () => {
  const c = codecFor(44);
  if (c === undefined) throw new Error("44 is not native");
  return c;
};
const updateFrame = (update: unknown) => ({ sessionId: "S", seq: 7, update });
const parses44Update = (params: unknown): boolean => {
  const update = (params as { update?: unknown }).update;
  return (
    p44.SessionUpdateParamsSchema.safeParse(params).success &&
    p44.SessionUpdateSchema.safeParse(update).success
  );
};
const ASK = {
  type: "permission_request",
  requestId: "r1",
  toolCallId: "c1",
  tool: "shell",
  title: "Run ls?",
  options: [{ optionId: "allow", name: "Allow", role: "allow", quick: true }],
};

describe("T2: the 45 step's DOWN output parses under protocol 44", () => {
  test("the vendored schemas are 44's", () => {
    expect(p44.PROTOCOL_VERSION).toBe(44);
    expect(MIN_PROTOCOL_VERSION).toBeLessThanOrEqual(44);
  });

  test("set_auto_accept result, auto_accept update, every mode", () => {
    // Mutation: return the 45 result unchanged → `{mode}` fails 44's `{on}` (red).
    const c = codec44();
    for (const mode of MODES) {
      const result = c.outResult("session/set_auto_accept", { mode });
      expect(p44.RequestSchemas["session/set_auto_accept"]?.result.safeParse(result).success).toBe(
        true,
      );
      const out = c.outNotification(
        "session/update",
        updateFrame({ type: "auto_accept", mode, by: "mac" }),
      );
      if (isRefusal(out)) throw new Error("refused");
      expect(parses44Update(out.params)).toBe(true);
    }
  });

  test("a guard-held permission_request reaches 44 as an ordinary ask (no `guard`)", () => {
    const c = codec44();
    const held = { ...ASK, guard: { blocked: true, reason: "timeout" } };
    expect(PermissionRequestUpdateSchema.safeParse(held).success).toBe(true); // a real 45 frame
    const out = c.outNotification("session/update", updateFrame(held));
    if (isRefusal(out)) throw new Error("refused");
    expect(parses44Update(out.params)).toBe(true);
    expect((out.params as { update: Record<string, unknown> }).update.guard).toBeUndefined();
    // `autoAnswer: "guard"` passes as is (a 44 router suppresses any autoAnswer).
    const allowed = c.outNotification(
      "session/update",
      updateFrame({ ...ASK, autoAnswer: "guard" }),
    );
    if (isRefusal(allowed)) throw new Error("refused");
    expect((allowed.params as { update: { autoAnswer?: string } }).update.autoAnswer).toBe("guard");
  });

  test("review F3: watch_next batches and a watch's pending asks are projected like live updates", () => {
    // Mutation: drop `watch`/`watch_next` from the step → `{mode}` reaches 44,
    // whose schema strips it to a bare `{type: "auto_accept"}` (red).
    const c = codec44();
    for (const mode of MODES) {
      const batch = c.outResult("session/watch_next", {
        updates: [
          updateFrame({ type: "auto_accept", mode, by: "mac" }),
          updateFrame({ ...ASK, guard: { blocked: true, reason: "timeout" } }),
        ],
        lost: 0,
      });
      const parsed = p44.RequestSchemas["session/watch_next"]?.result.safeParse(batch);
      expect(parsed?.success).toBe(true);
      const [auto, held] = (parsed?.data as { updates: { update: Record<string, unknown> }[] })
        .updates;
      expect(auto?.update).toEqual({ type: "auto_accept", on: mode === "on", by: "mac" });
      expect(
        (batch as { updates: { update: Record<string, unknown> }[] }).updates[1]?.update.guard,
      ).toBeUndefined();
      expect(held?.update.type).toBe("permission_request");
    }
    const watch = c.outResult("session/watch", {
      watchId: "w1",
      state: { running: true, pending: [{ ...ASK, guard: { blocked: true, reason: "timeout" } }] },
    }) as { state: { pending: Record<string, unknown>[] } };
    expect(p44.RequestSchemas["session/watch"]?.result.safeParse(watch).success).toBe(true);
    expect(watch.state.pending[0]?.guard).toBeUndefined();
    expect(watch.state.pending[0]?.requestId).toBe("r1");
    // A watch's params are not the open's: nothing is rewritten up.
    expect(c.inRequest("session/watch", { sessionId: "S", only: ["asks"] })).toEqual({
      method: "session/watch",
      params: { sessionId: "S", only: ["asks"] },
    });
  });

  test("review F3, client side: a 44 daemon's watch_next batch reads as 45", () => {
    const c = codec44();
    const batch = c.inResult("session/watch_next", {
      updates: [updateFrame({ type: "auto_accept", on: true })],
      lost: 0,
    }) as { updates: { update: unknown }[] };
    expect(batch.updates[0]?.update).toEqual({ type: "auto_accept", mode: "on" });
  });

  test("OpenResult: autoAccept projected, `guard` dropped", () => {
    const c = codec44();
    const open = {
      sessionId: "S",
      epoch: "e",
      created: false,
      resync: false,
      messages: [],
      times: [],
      since: { epoch: "e", seq: 0 },
      title: { text: "(empty)", source: "auto" },
      queued: { entries: [], returned: [] },
      subagents: [],
      jobs: [],
    };
    for (const mode of MODES) {
      const out = c.outResult("session/open", { ...open, autoAccept: mode, guard: true }) as Record<
        string,
        unknown
      >;
      expect(OpenResultSchema.safeParse({ ...open, autoAccept: mode, guard: true }).success).toBe(
        true,
      );
      expect(out.guard).toBeUndefined();
      expect(out.autoAccept).toBe(mode === "on");
      expect(p44.RequestSchemas["session/open"]?.result.safeParse(out).success).toBe(true);
    }
  });

  test("UP: every valid 44 params parses under 45", () => {
    const c = codec44();
    for (const on of [true, false]) {
      const set = c.inRequest("session/set_auto_accept", { sessionId: "S", on });
      if (isRefusal(set) || isNeutralized(set)) throw new Error("not translated");
      expect(
        p44.RequestSchemas["session/set_auto_accept"]?.params.safeParse({ sessionId: "S", on })
          .success,
      ).toBe(true);
      expect(SetAutoAcceptParamsSchema.safeParse(set.params).success).toBe(true);
      const open = c.inRequest("session/open", { sessionId: "S", create: true, autoAccept: on });
      if (isRefusal(open) || isNeutralized(open)) throw new Error("not translated");
      expect(OpenParamsSchema.safeParse(open.params).success).toBe(true);
      expect((open.params as { autoAccept: string }).autoAccept).toBe(on ? "on" : "off");
    }
  });

  test("UP on the client side: a 44 daemon's frames read as 45", () => {
    const c = codec44();
    expect(c.inResult("session/set_auto_accept", { on: true })).toEqual({ mode: "on" });
    expect(c.inResult("session/open", { autoAccept: false, messages: [] })).toMatchObject({
      autoAccept: "off",
    });
    const up = c.inNotification("session/update", updateFrame({ type: "auto_accept", on: true }));
    if (isRefusal(up)) throw new Error("refused");
    expect((up.params as { update: unknown }).update).toEqual({ type: "auto_accept", mode: "on" });
  });
});

describe("T3: fail-closed — the 44 projection never says ON unless the mode is exactly on", () => {
  test("every mode, through every projection", () => {
    // Mutation: `modeTo44 = mode !== "off"` → guarded reads on (red).
    const c = codec44();
    for (const mode of MODES) {
      expect(modeTo44(mode)).toBe(mode === "on");
      expect(c.outResult("session/set_auto_accept", { mode })).toEqual({ on: mode === "on" });
      const out = c.outNotification("session/update", updateFrame({ type: "auto_accept", mode }));
      if (isRefusal(out)) throw new Error("refused");
      expect((out.params as { update: { on: boolean } }).update.on).toBe(mode === "on");
    }
  });

  test("a 45 client never sends `guarded` to a 44 daemon (refused, never downgraded)", () => {
    const c = codec44();
    const set = c.outRequest("session/set_auto_accept", { sessionId: "S", mode: "guarded" });
    expect(isRefusal(set) && set.code).toBe(-32602);
    const open = c.outRequest("session/open", { sessionId: "S", autoAccept: "guarded" });
    expect(isRefusal(open)).toBe(true);
    const on = c.outRequest("session/set_auto_accept", { sessionId: "S", mode: "on" });
    expect(on).toEqual({ method: "session/set_auto_accept", params: { sessionId: "S", on: true } });
  });

  test("ON while guarded is NEUTRALIZED (D4a): a no-op «set guarded» for the handler; without a live read it is plain translation", () => {
    const guarded = codecFor(44, { autoAcceptMode: () => "guarded" });
    const local = guarded?.inRequest("session/set_auto_accept", { sessionId: "S", on: true });
    expect(isNeutralized(local)).toBe(true);
    if (!isNeutralized(local)) throw new Error("not neutralized");
    // The handler still runs (review F2), on the mode the session already has;
    // its result and the updates are in the CURRENT shape, projected once.
    expect(local.frame).toEqual({
      method: "session/set_auto_accept",
      params: { sessionId: "S", mode: "guarded" },
    });
    expect(local.updates).toEqual([
      { sessionId: "S", update: { type: "auto_accept", mode: "guarded" } },
    ]);
    const off = guarded?.inRequest("session/set_auto_accept", { sessionId: "S", on: false });
    expect(off).toEqual({
      method: "session/set_auto_accept",
      params: { sessionId: "S", mode: "off" },
    });
    // Unknown session on this connection (`undefined`): the handler decides.
    const unknown = codecFor(44, { autoAcceptMode: () => undefined });
    expect(unknown?.inRequest("session/set_auto_accept", { sessionId: "S", on: true })).toEqual({
      method: "session/set_auto_accept",
      params: { sessionId: "S", mode: "on" },
    });
  });

  test("same-build-only: both directions refuse, release with ReleaseRefused{protocol_skew}", () => {
    const c = codec44();
    for (const out of [
      c.inRequest("session/hold", { sessionId: "S", on: true }),
      c.outRequest("session/hold", { sessionId: "S", on: true }),
      c.inRequest("session/open", { sessionId: "S", adopt: true }),
      c.outRequest("session/open", { sessionId: "S", adopt: true }),
      c.inRequest("session/record_guard", { sessionId: "S" }),
    ]) {
      expect(isRefusal(out) && out.code).toBe(DomainErrorCode.ProtocolSkew);
      expect(isRefusal(out) && out.data).toEqual({ reason: "same_build_only" });
    }
    for (const out of [
      c.inRequest("session/release", { sessionId: "S" }),
      c.outRequest("session/release", { sessionId: "S" }),
    ]) {
      expect(isRefusal(out) && out.code).toBe(DomainErrorCode.ReleaseRefused);
      expect(isRefusal(out) && out.data).toEqual({ reason: "protocol_skew" });
    }
    // What a 44 daemon itself answers for a method it lacks.
    const record = c.outRequest("session/record_guard", { sessionId: "S" });
    expect(isRefusal(record) && record.code).toBe(-32601);
  });
});

describe("T4: the registry covers the window; a new mandatory/blocking kind needs a step", () => {
  test("STEPS covers (MIN_PROTOCOL_VERSION, PROTOCOL_VERSION]", () => {
    expect(() => stepsFor(MIN_PROTOCOL_VERSION)).not.toThrow();
    expect(STEPS[45]).toBe(step);
    expect(servesVersion(MIN_PROTOCOL_VERSION)).toBe(true);
    expect(servesVersion(MIN_PROTOCOL_VERSION - 1)).toBe(false);
    expect(servesVersion(PROTOCOL_VERSION + 1)).toBe(false);
    expect(codecFor(PROTOCOL_VERSION)).toBeUndefined();
  });

  test("a hole in the registry refuses to build a codec", () => {
    expect(() => stepsFor(40, { 42: step }, 42)).toThrow(/no compat step into protocol 41/);
  });

  test("every mandatory/blocking kind is one the MIN client knows, or a step maps it", () => {
    // A NEW mandatory kind fails an older client's turn loudly (AGENTS §7): it
    // needs a step that gives the MIN client its fallback, or it must be display.
    // This is the test that goes red when one is added without (D6).
    const mapped = new Set(Object.values(STEPS).flatMap((s: WireStep) => [...s.updates]));
    const missing = Object.entries(UPDATE_CLASS)
      .filter(([, cls]) => cls !== "display")
      .map(([type]) => type)
      .filter((type) => !(type in p44.UPDATE_CLASS) && !mapped.has(type));
    expect(missing).toEqual([]);
  });
});

describe("T6: push payloads are not gated by initialize — readable by the MIN app", () => {
  test("the push and Live Activity payload schemas equal the MIN app's", () => {
    // D8: a push payload change must stay readable by the MIN app (additive
    // only). If this goes red, the change is allowed only with a fixture proving
    // the MIN schema parses the new shape — add it here, then update the pin.
    const shape = (s: ZodTypeAny) => JSON.stringify(zodToJsonSchema(s));
    expect(shape(PushPayloadSchema)).toBe(shape(p44.PushPayloadSchema));
    expect(shape(ActivityContentStateSchema)).toBe(shape(p44.ActivityContentStateSchema));
    expect(shape(ActivityAttributesSchema)).toBe(shape(p44.ActivityAttributesSchema));
  });
});

describe("the codec: composition and pass-through", () => {
  // Two fake steps (42 renames a method, 43 a field): UP oldest first, DOWN newest first.
  const rename: WireStep = {
    slug: "rename",
    methods: new Set(["x/old", "x/new"]),
    updates: new Set(),
    upParams: (method, params) => ({ method: method === "x/old" ? "x/new" : method, params }),
    downParams: (method, params) => ({ method: method === "x/new" ? "x/old" : method, params }),
  };
  const field: WireStep = {
    slug: "field",
    methods: new Set(["x/new"]),
    updates: new Set(),
    upParams: (method, params) => ({
      method,
      params: { b: (params as { a: number }).a },
    }),
    downParams: (method, params) => ({ method, params: { a: (params as { b: number }).b } }),
  };
  const options = { steps: { 42: rename, 43: field }, min: 41, current: 43 };

  test("a 41 peer's `x/old {a}` reads `x/new {b}`; ours goes out the other way", () => {
    const c = codecFor(41, {}, options);
    expect(c?.inRequest("x/old", { a: 1 })).toEqual({ method: "x/new", params: { b: 1 } });
    expect(c?.outRequest("x/new", { b: 2 })).toEqual({ method: "x/old", params: { a: 2 } });
  });

  test("a 42 peer crosses only the 43 step; a name no step touches passes unchanged", () => {
    const c = codecFor(42, {}, options);
    expect(c?.inRequest("x/new", { a: 1 })).toEqual({ method: "x/new", params: { b: 1 } });
    const params = { any: true };
    expect(c?.inRequest("session/prompt", params)).toEqual({ method: "session/prompt", params });
    const update = { sessionId: "S", seq: 1, update: { type: "agent_message_chunk" } };
    const out = c?.outNotification("session/update", update);
    expect(out).toEqual({ method: "session/update", params: update });
  });

  test("hooks/trust (daemon → client request) is untouched by the 45 step, never refused", () => {
    const c = codec44();
    const params = { sessionId: "S", hooks: [] };
    expect(c.outRequest("hooks/trust", params)).toEqual({ method: "hooks/trust", params });
    expect(c.inResult("hooks/trust", { trusted: true })).toEqual({ trusted: true });
  });

  test("a version outside the window has no codec", () => {
    expect(() => codecFor(MIN_PROTOCOL_VERSION - 1)).toThrow();
    expect(() => codecFor(PROTOCOL_VERSION + 1)).toThrow();
  });
});
