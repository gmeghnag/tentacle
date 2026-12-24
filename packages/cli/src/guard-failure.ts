/**
 * Why the decision guard cannot be used, said once and plainly
 * (docs/fix/guard-unavailable-notice.md). Pure: a failed check's facts in, a
 * `Notice` out; the one-per-failure memory is a small closure over a sink.
 *
 * The words use only the status, the cause, the person's own `decision.model`
 * setting and `decision.timeoutMs` — never the URL or the key (the adapter's
 * errors carry neither). Every text ends with what happens meanwhile (the
 * person is asked) and what to fix.
 */
import { type GuardResult, type Notice, warning } from "@tentacle/core";

/** The facts of one failed check: all a worker thread may post, fixed fields only. */
export interface GuardFailure {
  readonly cause: "unavailable" | "timeout" | "malformed";
  /** The HTTP status the endpoint answered, when it answered one. */
  readonly status?: number;
  /** The budget went to waiting for a free slot; the endpoint was not asked. */
  readonly queued?: true;
}

/** What the guard's deciders tell: a failed check, or one that worked. */
export interface GuardReport {
  failed(failure: GuardFailure): void;
  ok(): void;
}

export interface FailureWords {
  /** `decision.model` is set in the person's config. */
  readonly modelSet: boolean;
  readonly timeoutMs: number;
}

/** A check's result as a failure, or `undefined` (a verdict, a cancel, too-large). */
export function failureOf(result: GuardResult): GuardFailure | undefined {
  const { cause, detail } = result;
  if (cause !== "unavailable" && cause !== "timeout" && cause !== "malformed") return undefined;
  return {
    cause,
    ...(detail?.status !== undefined ? { status: detail.status } : {}),
    ...(detail?.queued === true ? { queued: true as const } : {}),
  };
}

/** The checks that worked, as the notifier's reset: a verdict from the model itself. */
export function isWorking(result: GuardResult): boolean {
  return result.cause === "model" || result.cause === "low-confidence";
}

/** A worker's posted object, reduced to the failure's fixed fields (or `undefined`). */
export function readGuardFailure(data: unknown): GuardFailure | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const { cause, status, queued } = data as Record<string, unknown>;
  if (cause !== "unavailable" && cause !== "timeout" && cause !== "malformed") return undefined;
  return {
    cause,
    ...(typeof status === "number" && Number.isInteger(status) ? { status } : {}),
    ...(queued === true ? { queued: true as const } : {}),
  };
}

/** The words' two facts, from the person's own config (never the URL or key). */
export function failureWordsOf(config: {
  readonly decision?: { readonly model?: string; readonly timeoutMs: number };
}): FailureWords {
  return {
    modelSet: config.decision?.model !== undefined && config.decision.model !== "",
    timeoutMs: config.decision?.timeoutMs ?? 2000,
  };
}

/** A report whose target is set later (a guard built before the session's notices exist). */
export function boxedReport(box: { current?: GuardReport }): GuardReport {
  return {
    failed: (failure) => box.current?.failed(failure),
    ok: () => box.current?.ok(),
  };
}

const MEANWHILE = "Until then you are asked every time.";

export function describeGuardFailure(failure: GuardFailure, words: FailureWords): Notice {
  const head = "Guardrail unavailable";
  const { cause, status } = failure;
  if (cause === "malformed") {
    return warning(
      `${head}: the decision endpoint's answer could not be read`,
      `decision.url may point at something that is not a decision endpoint (it must answer the choice shape), or decision.model is not a decision model. ${MEANWHILE}`,
    );
  }
  if (cause === "timeout") {
    if (failure.queued === true) {
      return warning(
        `${head}: checks waited too long for a free slot`,
        `Raise guard.maxConcurrent or decision.timeoutMs, or check how busy the engine is. ${MEANWHILE}`,
      );
    }
    return warning(
      `${head}: the decision endpoint did not answer within ${words.timeoutMs} ms`,
      `Raise decision.timeoutMs, or check the engine's load. ${MEANWHILE}`,
    );
  }
  if (status === 404) {
    return warning(
      `${head}: the decision endpoint answered 404`,
      words.modelSet
        ? `The endpoint does not serve the model in decision.model, or decision.url points at the wrong route. Check both. ${MEANWHILE}`
        : `decision.model is not set, so tentacle sent "default", a name most endpoints do not serve. Set decision.model to the decision model your endpoint serves. ${MEANWHILE}`,
    );
  }
  if (status === 401 || status === 403) {
    return warning(
      `${head}: the decision endpoint refused the key (HTTP ${status})`,
      `Check decision.apiKeyCommand (or decision.apiKey), and that the key is for this endpoint. ${MEANWHILE}`,
    );
  }
  if (status !== undefined) {
    return warning(
      `${head}: the decision endpoint answered HTTP ${status}`,
      `It may be down or overloaded; check decision.url and the engine. ${MEANWHILE}`,
    );
  }
  return warning(
    `${head}: the decision endpoint could not be reached`,
    `Check decision.url, that the engine is up, and the tunnel or network between here and it. ${MEANWHILE}`,
  );
}

/**
 * One notice per DISTINCT failure, never per ask: the same failure again is
 * silent, a different one speaks, a check that worked re-arms (a fix, then a
 * new break, says it again). A sink that throws never reaches the decider.
 */
export function createFailureNotifier(
  notify: (notice: Notice) => void,
  words: FailureWords,
): GuardReport {
  let last: string | undefined;
  return {
    failed(failure) {
      const key = `${failure.cause}:${failure.status ?? ""}:${failure.queued ?? ""}`;
      if (key === last) return;
      last = key;
      try {
        notify(describeGuardFailure(failure, words));
      } catch {
        // A notice that cannot be shown must never change a verdict.
      }
    },
    ok() {
      last = undefined;
    },
  };
}
