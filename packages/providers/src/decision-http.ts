/**
 * The decision guard's HTTP adapter (docs/feat/decision-guard.md D6): ONE
 * mapping module between the core `DecisionQuestion` and a Jev-shaped «choice»
 * call (`POST <url>` with `{model, state, questions}` → `answers.<id>.probabilities`).
 * Configured only by URL, key and model; no endpoint-specific code.
 *
 * The JSON is the documented public shape (`.tentacle/tmp/decision-lab/jev-api.md`
 * §2-3), verified live against the production decisions endpoint on 2026-12-24
 * (docs/feat/decision-guard.md, «T1 and live use»).
 *
 * Errors never carry the key or the URL: an HTTP status, a parse failure.
 */
import { createHash } from "node:crypto";
import {
  type DecisionAnswer,
  type DecisionClient,
  DecisionError,
  type DecisionQuestion,
} from "@tentacle/core";

export interface DecisionHttpOptions {
  readonly url: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly fetch?: typeof fetch;
}

/** The question id used on the wire; the model never sees it. */
const QUESTION_ID = "guard";

/** The audit name of an endpoint: the first 12 hex chars of `sha256(url)`. */
export function decisionEndpointHash(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 12);
}

/** The request body for one question (pure, pinned by the fake server test). */
export function decisionRequestBody(q: DecisionQuestion, model: string | undefined): unknown {
  const criteria: Record<string, null> = {};
  for (const choice of q.choices) criteria[choice] = null;
  return {
    model: model ?? "default",
    state: q.context,
    questions: {
      [QUESTION_ID]: { type: "choice", instructions: q.question, criteria },
    },
  };
}

/** Read the response body: the question's `probabilities`, or `malformed`. */
export function readDecisionBody(body: unknown, choices: readonly string[]): DecisionAnswer {
  const answers = (body as { answers?: unknown } | null)?.answers;
  const answer =
    answers !== null && typeof answers === "object"
      ? (answers as Record<string, unknown>)[QUESTION_ID]
      : undefined;
  const probs =
    answer !== null && typeof answer === "object"
      ? (answer as { probabilities?: unknown }).probabilities
      : undefined;
  if (probs === null || typeof probs !== "object" || Array.isArray(probs)) {
    throw new DecisionError("malformed", "decision answer has no probabilities");
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(probs as Record<string, unknown>)) {
    if (typeof v !== "number") {
      throw new DecisionError("malformed", "decision probability is not a number");
    }
    out[k] = v;
  }
  for (const choice of choices) {
    if (!(choice in out)) throw new DecisionError("malformed", "decision answer lacks a label");
  }
  return { probs: out };
}

export function createDecisionHttpClient(options: DecisionHttpOptions): DecisionClient {
  const doFetch = options.fetch ?? fetch;
  const endpoint = decisionEndpointHash(options.url);
  return {
    endpoint,
    async decide(q, signal) {
      let response: Response;
      try {
        response = await doFetch(options.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(options.apiKey !== undefined ? { Authorization: `Bearer ${options.apiKey}` } : {}),
          },
          body: JSON.stringify(decisionRequestBody(q, options.model)),
          // A redirect would carry the key to a host the person never named.
          redirect: "error",
          signal,
        });
      } catch {
        throw new DecisionError("unavailable", "decision endpoint unreachable");
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new DecisionError(
          "unavailable",
          `decision endpoint HTTP ${response.status}`,
          response.status,
        );
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new DecisionError("malformed", "decision answer is not JSON");
      }
      return readDecisionBody(body, q.choices);
    },
  };
}
