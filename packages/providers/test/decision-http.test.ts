/**
 * docs/feat/decision-guard.md D6: the one mapping module, pinned by a fake
 * server. Errors never carry the key or the URL.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { DecisionError, GUARD_CHOICES, createGuard } from "@tentacle/core";
import {
  createDecisionHttpClient,
  decisionEndpointHash,
  decisionRequestBody,
} from "../src/index.ts";

const KEY = "sk-very-secret-key";
const Q = { question: "q?", context: { requests: [] }, choices: [...GUARD_CHOICES] };

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
  server?.stop(true);
  server = undefined;
});

const serve = (handler: (req: Request) => Response | Promise<Response>): string => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  return `http://127.0.0.1:${server.port}/v1/systemone`;
};

const failureText = async (url: string): Promise<string> => {
  try {
    await createDecisionHttpClient({ url, apiKey: KEY }).decide(Q, new AbortController().signal);
    return "no error";
  } catch (error) {
    expect(error).toBeInstanceOf(DecisionError);
    return `${(error as Error).message} ${(error as DecisionError).kind}`;
  }
};

describe("decision-http", () => {
  test("the request is a Jev-shaped choice call; the answer's probabilities come back", async () => {
    let seen: { auth: string | null; body: unknown } | undefined;
    const url = serve(async (req) => {
      seen = { auth: req.headers.get("authorization"), body: await req.json() };
      return Response.json({
        model: "m",
        answers: {
          guard: {
            type: "choice",
            choice: "allow",
            confidence: 0.97,
            probabilities: { allow: 0.97, block: 0.03 },
          },
        },
      });
    });
    const c = createDecisionHttpClient({ url, apiKey: KEY, model: "guard-1" });
    expect(c.endpoint).toBe(decisionEndpointHash(url));
    expect(c.endpoint).toMatch(/^[0-9a-f]{12}$/);
    const answer = await c.decide(Q, new AbortController().signal);
    expect(answer.probs).toEqual({ allow: 0.97, block: 0.03 });
    expect(seen?.auth).toBe(`Bearer ${KEY}`);
    expect(seen?.body).toEqual(decisionRequestBody(Q, "guard-1"));
    expect(seen?.body).toEqual({
      model: "guard-1",
      state: { requests: [] },
      questions: {
        guard: { type: "choice", instructions: "q?", criteria: { allow: null, block: null } },
      },
    });
  });

  test.each([
    ["not JSON", () => new Response("<html>"), "malformed"],
    ["no answers", () => Response.json({}), "malformed"],
    [
      "a label missing",
      () => Response.json({ answers: { guard: { probabilities: { allow: 1 } } } }),
      "malformed",
    ],
    [
      "a string probability",
      () => Response.json({ answers: { guard: { probabilities: { allow: "1", block: 0 } } } }),
      "malformed",
    ],
    ["HTTP 500", () => new Response("oops", { status: 500 }), "unavailable"],
    ["HTTP 401", () => new Response("bad key", { status: 401 }), "unavailable"],
  ] as const)("%s → %s, no key or URL in the error", async (_n, reply, kind) => {
    const url = serve(reply);
    const text = await failureText(url);
    expect(text).toContain(kind);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("127.0.0.1");
  });

  test("a redirect is never followed: the key stays with the named host (review F6)", async () => {
    // Mutation: drop `redirect: "error"` → the client follows to the second
    // server, which sees the key (red).
    let leaked: string | null = null;
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        leaked = req.headers.get("authorization");
        return Response.json({ answers: { guard: { probabilities: { allow: 1, block: 0 } } } });
      },
    });
    try {
      const url = serve(
        () =>
          new Response(null, {
            status: 307,
            headers: { location: `http://127.0.0.1:${other.port}/x` },
          }),
      );
      const text = await failureText(url);
      expect(text).toContain("unavailable");
      expect(leaked).toBeNull();
    } finally {
      other.stop(true);
    }
  });

  test("an HTTP failure carries its status; a refused connection carries none (docs/fix/guard-unavailable-notice.md)", async () => {
    for (const status of [404, 401, 500]) {
      const url = serve(() => new Response("nope", { status }));
      try {
        await createDecisionHttpClient({ url, apiKey: KEY }).decide(
          Q,
          new AbortController().signal,
        );
        throw new Error("no error");
      } catch (error) {
        expect(error).toBeInstanceOf(DecisionError);
        expect((error as DecisionError).status).toBe(status);
        expect((error as Error).message).not.toContain(KEY);
        expect((error as Error).message).not.toContain("127.0.0.1");
      }
    }
    try {
      await createDecisionHttpClient({ url: "http://127.0.0.1:1/x" }).decide(
        Q,
        new AbortController().signal,
      );
      throw new Error("no error");
    } catch (error) {
      expect((error as DecisionError).status).toBeUndefined();
    }
  });

  test("refused connection → unavailable", async () => {
    const text = await failureText("http://127.0.0.1:1/v1/systemone");
    expect(text).toContain("unavailable");
    expect(text).not.toContain(KEY);
  });

  test("through the guard: a slow endpoint blocks on the timeout", async () => {
    const url = serve(() => new Promise<Response>(() => {}));
    const guard = createGuard(createDecisionHttpClient({ url, apiKey: KEY }), {
      allowAt: 0.9,
      timeoutMs: 50,
      maxConcurrent: 4,
    });
    expect(await guard.check(Q)).toMatchObject({ verdict: "block", cause: "timeout" });
  });
});
