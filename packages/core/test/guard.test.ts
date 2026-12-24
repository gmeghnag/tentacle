/**
 * docs/feat/decision-guard.md D1: the guard is a filter inside the automatic
 * branch. Eligibility comes first (the monotonic property), the guard can only
 * `allow` or `block`, and every error path blocks.
 */
import { describe, expect, test } from "bun:test";
import {
  AUTO_ACCEPT_MODES,
  type AutoAcceptMode,
  type DecisionClient,
  DecisionError,
  type DecisionQuestion,
  type PermissionRequest,
  autoVerdict,
  createGuard,
  readGuardAnswer,
} from "../src/index.ts";

const Q: DecisionQuestion = { question: "q", context: {}, choices: ["allow", "block"] };

const client = (
  decide: (q: DecisionQuestion, signal: AbortSignal) => Promise<{ probs: Record<string, number> }>,
): DecisionClient => ({ endpoint: "abc123def456", decide });

const guardOf = (
  c: DecisionClient,
  over: Partial<{ allowAt: number; timeoutMs: number; maxConcurrent: number }> = {},
) => createGuard(c, { allowAt: 0.9, timeoutMs: 200, maxConcurrent: 4, ...over });

const BASE = {
  tool: "bash",
  title: "t",
  level: "ask",
  input: {},
} as const satisfies Partial<PermissionRequest>;

const KINDS: readonly (PermissionRequest["kind"] | undefined)[] = [
  undefined,
  "tool",
  "hooks_trust",
  "workflow_approve",
  "question",
  "agent_add",
  "app_publish",
  "container_preview",
  "container_share",
  "desktop_action",
  "browser_action",
  "session_hop",
];

const requests = (): PermissionRequest[] => {
  const out: PermissionRequest[] = [];
  for (const kind of KINDS) {
    for (const human of [false, true]) {
      for (const hopAuto of [false, true]) {
        out.push({
          ...BASE,
          ...(kind !== undefined ? { kind } : {}),
          ...(human ? { human: true as const } : {}),
          ...(hopAuto ? { hopAuto: true as const } : {}),
        } as PermissionRequest);
      }
    }
  }
  return out;
};

/** A decider as the call sites are: `"guard"` + an allow → yes. */
const decides = (verdict: string, guardAllows: boolean): boolean =>
  verdict === "auto" || (verdict === "guard" && guardAllows);

describe("autoVerdict: eligibility first (the monotonic property)", () => {
  test("an always-allow guard never turns a `person` (in off/on) into a yes", () => {
    for (const req of requests()) {
      for (const own of [true, false]) {
        for (const scope of [false, true]) {
          const plainOn = autoVerdict(req, own, "on", scope);
          const guarded = autoVerdict(req, own, "guarded", scope);
          // The guarded yes set, with an always-allow guard, equals plain `on`'s.
          expect({ req, own, scope, yes: decides(guarded, true) }).toEqual({
            req,
            own,
            scope,
            yes: decides(plainOn, false),
          });
          // And guarded never answers by itself: only through the guard.
          expect(guarded === "auto").toBe(false);
        }
      }
    }
  });

  test("a mutant that consults the guard before eligibility widens the set → caught", () => {
    const mutant = (req: PermissionRequest, own: boolean, mode: AutoAcceptMode): string =>
      mode === "guarded" ? "guard" : autoVerdict(req, own, mode);
    const widened = requests().filter(
      (req) =>
        decides(mutant(req, true, "guarded"), true) &&
        !decides(autoVerdict(req, true, "on"), false),
    );
    // Non-vacuity: the property the first test pins is exactly what this mutant breaks.
    expect(widened.length).toBeGreaterThan(0);
  });

  test("human, K2/K3 and the person's kinds stay `person` in every mode", () => {
    for (const mode of AUTO_ACCEPT_MODES) {
      expect(autoVerdict({ ...BASE, kind: "browser_action", human: true }, true, mode, true)).toBe(
        "person",
      );
      expect(autoVerdict({ ...BASE, kind: "desktop_action" }, true, mode)).toBe("person");
      expect(autoVerdict({ ...BASE, kind: "session_hop" }, true, mode)).toBe("person");
    }
  });

  test("off answers only the scope's yes; guarded routes the scope's yes too (rec 2)", () => {
    const act: PermissionRequest = { ...BASE, kind: "browser_action" };
    expect(autoVerdict(act, true, "off")).toBe("person");
    expect(autoVerdict(act, true, "off", true)).toBe("auto");
    expect(autoVerdict(act, true, "on")).toBe("auto");
    expect(autoVerdict(act, true, "guarded")).toBe("guard");
    expect(autoVerdict(act, true, "guarded", true)).toBe("guard");
    expect(autoVerdict(act, false, "guarded")).toBe("person");
  });
});

describe("readGuardAnswer", () => {
  test("allow only at p(allow) ≥ allowAt with both labels, finite, summing to 1", () => {
    expect(readGuardAnswer({ probs: { allow: 0.95, block: 0.05 } }, 0.9)).toEqual({
      verdict: "allow",
      cause: "model",
      pAllow: 0.95,
    });
    expect(readGuardAnswer({ probs: { allow: 0.9, block: 0.1 } }, 0.9).verdict).toBe("allow");
    expect(readGuardAnswer({ probs: { allow: 0.89, block: 0.11 } }, 0.9)).toMatchObject({
      verdict: "block",
      cause: "low-confidence",
    });
    expect(readGuardAnswer({ probs: { allow: 0.2, block: 0.8 } }, 0.9)).toMatchObject({
      verdict: "block",
      cause: "model",
    });
  });

  test.each([
    ["a missing label", { allow: 1 }],
    ["an unknown label", { allow: 0.95, block: 0.04, deny: 0.01 }],
    ["NaN", { allow: Number.NaN, block: 0.5 }],
    ["a sum far from 1", { allow: 0.95, block: 0.95 }],
    ["out of range", { allow: 1.5, block: -0.5 }],
  ])("malformed: %s → block", (_n, probs) => {
    expect(readGuardAnswer({ probs: probs as Record<string, number> }, 0.9)).toMatchObject({
      verdict: "block",
      cause: "malformed",
    });
  });
});

describe("guardAuto: every error path blocks", () => {
  test("allow", async () => {
    const r = await guardOf(client(async () => ({ probs: { allow: 0.99, block: 0.01 } }))).check(Q);
    expect(r).toMatchObject({
      verdict: "allow",
      cause: "model",
      pAllow: 0.99,
      endpoint: "abc123def456",
    });
  });

  test("timeout", async () => {
    const r = await guardOf(
      client(() => new Promise(() => {})),
      { timeoutMs: 20 },
    ).check(Q);
    expect(r).toMatchObject({ verdict: "block", cause: "timeout" });
    expect(r.reason).toContain("in time");
  });

  test("a late allow never counts", async () => {
    const r = await guardOf(
      client(
        (_q, signal) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () => resolve({ probs: { allow: 1, block: 0 } }));
          }),
      ),
      { timeoutMs: 20 },
    ).check(Q);
    expect(r.verdict).toBe("block");
  });

  test("unavailable, malformed, a throw of anything", async () => {
    const down = await guardOf(
      client(async () => {
        throw new DecisionError("unavailable", "HTTP 500");
      }),
    ).check(Q);
    expect(down).toMatchObject({ verdict: "block", cause: "unavailable" });
    const bad = await guardOf(
      client(async () => {
        throw new DecisionError("malformed", "x");
      }),
    ).check(Q);
    expect(bad).toMatchObject({ verdict: "block", cause: "malformed" });
    const odd = await guardOf(
      client(async () => {
        throw "boom";
      }),
    ).check(Q);
    expect(odd).toMatchObject({ verdict: "block", cause: "unavailable" });
  });

  test("the failure's detail: an HTTP status rides the result; a queued timeout says it never reached the endpoint", async () => {
    const down = await guardOf(
      client(async () => {
        throw new DecisionError("unavailable", "HTTP 404", 404);
      }),
    ).check(Q);
    expect(down).toMatchObject({ verdict: "block", cause: "unavailable", detail: { status: 404 } });
    // No status for a thrown fetch: the detail stays empty (never a made-up one).
    const unreachable = await guardOf(
      client(async () => {
        throw new DecisionError("unavailable", "unreachable");
      }),
    ).check(Q);
    expect(unreachable.detail?.status).toBeUndefined();
    // maxConcurrent 1, the first call holds the slot: the second times out in the
    // queue, with no call made — that is `queued`, not an endpoint that is slow.
    const g = guardOf(
      client(() => new Promise(() => {})),
      { timeoutMs: 30, maxConcurrent: 1 },
    );
    const [first, second] = await Promise.all([g.check(Q), g.check(Q)]);
    expect(first).toMatchObject({ cause: "timeout" });
    expect(first.detail?.queued).toBeUndefined();
    expect(second).toMatchObject({ cause: "timeout", detail: { queued: true } });
  });

  test("aborted by the caller's signal, before or during", async () => {
    const ac = new AbortController();
    ac.abort();
    const g = guardOf(client(async () => ({ probs: { allow: 1, block: 0 } })));
    expect((await g.check(Q, ac.signal)).cause).toBe("aborted");
    const ac2 = new AbortController();
    const p = guardOf(
      client(() => new Promise(() => {})),
      { timeoutMs: 5000 },
    ).check(Q, ac2.signal);
    ac2.abort();
    expect(await p).toMatchObject({ verdict: "block", cause: "aborted" });
  });

  test("the cap: at most 4 in flight; a queued call is bounded by its own timeout", async () => {
    let inFlight = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const g = guardOf(
      client(
        (_q, signal) =>
          new Promise((resolve) => {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            // A real fetch ends on its signal's abort: the slot is then free.
            signal.addEventListener("abort", () => {
              inFlight -= 1;
            });
            releases.push(() => {
              inFlight -= 1;
              resolve({ probs: { allow: 1, block: 0 } });
            });
          }),
      ),
      { timeoutMs: 60, maxConcurrent: 4 },
    );
    const all = Array.from({ length: 6 }, () => g.check(Q));
    await new Promise((r) => setTimeout(r, 5));
    expect(peak).toBe(4);
    const results = await Promise.all(all);
    // Nobody released: all six block on their own budget, none waits forever.
    expect(results.every((r) => r.verdict === "block" && r.cause === "timeout")).toBe(true);
    expect(peak).toBe(4);
    for (const r of releases) r();
  });
});
