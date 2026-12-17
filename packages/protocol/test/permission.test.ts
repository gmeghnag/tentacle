import { describe, expect, test } from "bun:test";
import {
  DomainErrorCode,
  Method,
  PermissionOutcomeSchema,
  type PermissionRequestUpdate,
  PermissionRequestUpdateSchema,
  PermissionResolvedUpdateSchema,
  RequestSchemas,
  ResolvePermissionParamsSchema,
  ResolvePermissionResultSchema,
  SessionUpdateSchema,
  UPDATE_CLASS,
} from "../src/index.ts";

const request: PermissionRequestUpdate = {
  type: "permission_request",
  requestId: "r1",
  toolCallId: "t1",
  tool: "shell",
  title: "Run shell command",
  options: [{ optionId: "a", name: "Allow", role: "allow" }],
};

describe("permission_request update", () => {
  test("accepts a request with at least one option, optional fields omitted", () => {
    expect(PermissionRequestUpdateSchema.safeParse(request).success).toBe(true);
    expect(
      PermissionRequestUpdateSchema.safeParse({
        ...request,
        explanation: "rm -rf build",
        suggestion: { prefix: "rm" },
      }).success,
    ).toBe(true);
  });

  test("rejects no options, an empty requestId, an empty toolCallId", () => {
    expect(PermissionRequestUpdateSchema.safeParse({ ...request, options: [] }).success).toBe(
      false,
    );
    expect(PermissionRequestUpdateSchema.safeParse({ ...request, requestId: "" }).success).toBe(
      false,
    );
    expect(PermissionRequestUpdateSchema.safeParse({ ...request, toolCallId: "" }).success).toBe(
      false,
    );
  });

  test("browserHard is an optional display string, kept for any value", () => {
    // docs/feat/browser-ask-switch.md D1, AGENTS §7: this update is blocking, so
    // no enum and no max — an unknown reason from a newer daemon must parse.
    // Mutation: `.enum(["payment", "secret"])` on the field → the last row fails.
    for (const browserHard of ["payment", "secret", "other", "x".repeat(10_000)]) {
      expect(PermissionRequestUpdateSchema.parse({ ...request, browserHard })).toEqual({
        ...request,
        browserHard,
      });
    }
    expect(PermissionRequestUpdateSchema.parse(request)).toEqual(request);
  });

  test("is a member of the update union, class blocking", () => {
    expect(SessionUpdateSchema.safeParse(request).success).toBe(true);
    expect(UPDATE_CLASS.permission_request).toBe("blocking");
  });

  test("agent (the asking sub-agent) is optional, kept, its unknown fields stripped, never length-capped", () => {
    // docs/feat/permission-call-attribution.md T8. Mutation: drop `agent` from
    // the schema → stripped from a parsed request → red.
    const agent = { type: "explore", description: "x".repeat(10_000) };
    const parsed = SessionUpdateSchema.parse({ ...request, agent: { ...agent, extra: 1 } });
    expect(parsed).toEqual({ ...request, agent } as typeof parsed);
    expect(SessionUpdateSchema.parse(request)).toEqual(request as typeof parsed);
    expect(
      PermissionRequestUpdateSchema.safeParse({ ...request, agent: { type: "explore" } }).success,
    ).toBe(false);
  });
});

describe("permission_resolved update", () => {
  test("carries a selected option or cancelled", () => {
    const base = { type: "permission_resolved", requestId: "r1" };
    expect(
      PermissionResolvedUpdateSchema.safeParse({
        ...base,
        outcome: { outcome: "selected", optionId: "a" },
      }).success,
    ).toBe(true);
    expect(
      PermissionResolvedUpdateSchema.safeParse({ ...base, outcome: { outcome: "cancelled" } })
        .success,
    ).toBe(true);
    expect(
      SessionUpdateSchema.safeParse({ ...base, outcome: { outcome: "cancelled" } }).success,
    ).toBe(true);
    expect(UPDATE_CLASS.permission_resolved).toBe("mandatory");
  });

  test("outcome: selected needs an optionId", () => {
    expect(PermissionOutcomeSchema.safeParse({ outcome: "selected" }).success).toBe(false);
  });
});

describe("session/resolve_permission", () => {
  test("params: sessionId, requestId, optionId (unknown fields stripped)", () => {
    const params = { sessionId: "s", requestId: "r1", optionId: "allow_once" };
    expect(ResolvePermissionParamsSchema.safeParse(params).success).toBe(true);
    expect(ResolvePermissionParamsSchema.safeParse({ ...params, optionId: "" }).success).toBe(
      false,
    );
    // An answer is an option; cancelling is the turn's own command: an
    // `outcome` field is stripped, never read.
    const extra = ResolvePermissionParamsSchema.safeParse({
      ...params,
      outcome: { outcome: "cancelled" },
    });
    expect(extra.success && extra.data).toEqual(params);
    expect(ResolvePermissionResultSchema.safeParse({}).success).toBe(true);
  });

  test("is registered; the old daemon→client request is gone", () => {
    expect(Method.ResolvePermission).toBe("session/resolve_permission");
    expect(RequestSchemas[Method.ResolvePermission].params).toBe(ResolvePermissionParamsSchema);
    expect(Object.values(Method)).not.toContain("session/request_permission");
  });

  test("PermissionNotPending is its own domain code", () => {
    expect(DomainErrorCode.PermissionNotPending).toBe(-32013);
  });
});

describe("permission_request workflow origin (display only, blocking-safe)", () => {
  const wf = { name: "rassegna", runId: "wf-1", stepId: "generate", index: 1, count: 5 };

  test("carries the workflow origin through the parse", () => {
    const r = PermissionRequestUpdateSchema.safeParse({ ...request, workflow: wf });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.workflow).toEqual(wf);
  });

  test("name alone is enough (a schedule approval has no run or step)", () => {
    const r = PermissionRequestUpdateSchema.safeParse({ ...request, workflow: { name: "w" } });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.workflow).toEqual({ name: "w" });
  });

  test("a hostile value never makes the blocking update unparseable", () => {
    for (const workflow of [
      { ...wf, index: 1.5 },
      { ...wf, index: -3, count: Number.MAX_SAFE_INTEGER },
      { ...wf, name: "x".repeat(10_000) },
    ]) {
      expect(PermissionRequestUpdateSchema.safeParse({ ...request, workflow }).success).toBe(true);
    }
  });

  test("absent stays absent (older daemon)", () => {
    const r = PermissionRequestUpdateSchema.safeParse(request);
    expect(r.success && r.data.workflow).toBeUndefined();
  });
});

describe("the generic ask option (docs/feat/generic-ask-wire.md D1)", () => {
  const option = { optionId: "a", name: "Allow", role: "allow" };

  test("role is required, and NOT an enum: an unknown role still parses", () => {
    expect(
      PermissionRequestUpdateSchema.safeParse({
        ...request,
        options: [{ optionId: "a", name: "Allow" }],
      }).success,
    ).toBe(false);
    const parsed = PermissionRequestUpdateSchema.parse({
      ...request,
      options: [{ ...option, role: "escalate" }],
    });
    expect(parsed.options[0]?.role).toBe("escalate");
  });

  test("the old `kind` is stripped, never read", () => {
    const parsed = PermissionRequestUpdateSchema.parse({
      ...request,
      options: [{ ...option, kind: "allow_always" }],
    });
    expect(parsed.options[0]).toEqual(option);
  });

  test("danger, field, requires, lasting, quick, primary round-trip; long values parse", () => {
    const full = {
      ...option,
      lasting: false,
      quick: false,
      primary: true,
      danger: { risk: "x".repeat(10_000), confirm: "Hold to share anyway" },
      field: { kind: "minutes", min: 1, max: 240, default: 10, unit: "min" },
      requires: ["future-feature"],
    };
    const parsed = PermissionRequestUpdateSchema.parse({ ...request, options: [full] });
    expect(parsed.options[0]).toEqual(full);
  });

  test("the update's kind, human, format and reply words are optional and kept", () => {
    const extra = {
      kind: "container_share",
      human: true,
      format: "command",
      reply: { maxChars: 10, placeholder: "Tell it why", send: "Send" },
    };
    expect(PermissionRequestUpdateSchema.parse({ ...request, ...extra })).toEqual({
      ...request,
      ...extra,
    });
  });

  test("TRIPWIRE (D4): the option's key set is frozen", () => {
    // A field that changes what an answer DOES goes in `requires`: an older
    // client strips an unknown field and would draw the option as if it were
    // not there (fail-open). Adding a key here is a decision, not an edit —
    // name it in `requires` and update this list knowingly.
    expect(Object.keys(PermissionRequestUpdateSchema.shape.options.element.shape).sort()).toEqual([
      "danger",
      "field",
      "lasting",
      "name",
      "optionId",
      "primary",
      "quick",
      "requires",
      "role",
    ]);
  });
});

describe("session/resolve_permission value (D1)", () => {
  const params = { sessionId: "s", requestId: "r1", optionId: "desktop_lease" };

  test("value parses; the old leaseMinutes is stripped", () => {
    expect(ResolvePermissionParamsSchema.parse({ ...params, value: 30 })).toEqual({
      ...params,
      value: 30,
    });
    expect(ResolvePermissionParamsSchema.parse({ ...params, leaseMinutes: 30 })).toEqual(params);
  });
});
