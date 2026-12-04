/**
 * Every push step, logged and BOUNDED (docs/fix/mobile-push-permission-never-asked.md,
 * orchestrator addendum). «Export logs» must show where the push path stops, and a
 * native call that never settles must become a logged failure instead of a row
 * that says «Not checked yet» for ever.
 *
 * Fields are short enums, numbers and booleans only: never the token, never a
 * key, never a failure's message (`errorShape`). Pure; the clock and the timer
 * are injected.
 */
import { type AppLogField, errorShape } from "./app-log.ts";
import type { PushPlatform } from "./push-manager.ts";
import type { PushSink } from "./push-registration.ts";

/** A native read that has not answered by now is not going to. */
export const PUSH_CALL_TIMEOUT_MS = 10_000;
/** `readPushFacts` is a few Keychain calls plus two bounded ones: longer than their sum. */
export const PUSH_FACTS_TIMEOUT_MS = 25_000;
/** The OS sheet waits for a PERSON, so its bound is generous. */
export const PUSH_REQUEST_TIMEOUT_MS = 120_000;

export type PushLog = (
  level: "info" | "warn",
  fields: Readonly<Record<string, AppLogField>>,
) => void;

export interface PushTimer {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface PushTraceDeps {
  readonly log?: PushLog | undefined;
  readonly now?: (() => number) | undefined;
  readonly timer?: PushTimer | undefined;
}

const REAL_TIMER: PushTimer = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class PushTimeoutError extends Error {
  constructor() {
    super("the call did not settle in time");
    this.name = "PushTimeout";
  }
}

export interface PushStepOptions<T> {
  /** Omitted = not bounded (a person is answering, or the transport bounds it). */
  readonly timeoutMs?: number;
  /** What the log may say about the answer. */
  readonly describe?: (value: T) => Readonly<Record<string, AppLogField>>;
}

/** Run one step: log its answer or its failure with `ms`; reject if it never settles. */
export async function pushStep<T>(
  step: string,
  call: () => Promise<T>,
  deps: PushTraceDeps,
  options: PushStepOptions<T> = {},
): Promise<T> {
  const now = deps.now ?? Date.now;
  const timer = deps.timer ?? REAL_TIMER;
  const started = now();
  const { timeoutMs } = options;
  let handle: unknown;
  try {
    const value = await (timeoutMs === undefined
      ? call()
      : Promise.race([
          call(),
          new Promise<never>((_, reject) => {
            handle = timer.set(() => reject(new PushTimeoutError()), timeoutMs);
          }),
        ]));
    deps.log?.("info", { step, ms: now() - started, ...options.describe?.(value) });
    return value;
  } catch (error) {
    deps.log?.("warn", { step, ms: now() - started, ...errorShape(error) });
    throw error;
  } finally {
    if (handle !== undefined) {
      timer.clear(handle);
    }
  }
}

/** The OS side, every call logged and every native one bounded. */
export function tracedPushPlatform(platform: PushPlatform, deps: PushTraceDeps): PushPlatform {
  return {
    permission: () =>
      pushStep("permission", () => platform.permission(), deps, {
        timeoutMs: PUSH_CALL_TIMEOUT_MS,
        describe: (value) => ({ value }),
      }),
    request: () =>
      pushStep("request", () => platform.request(), deps, {
        timeoutMs: PUSH_REQUEST_TIMEOUT_MS,
        describe: (value) => ({ value }),
      }),
    asked: () =>
      pushStep("asked", () => platform.asked(), deps, { describe: (value) => ({ value }) }),
    markAsked: () => pushStep("mark-asked", () => platform.markAsked(), deps),
    explain: () =>
      pushStep("explain", () => platform.explain(), deps, {
        describe: (go) => ({ go }),
      }),
    facts: (computerKey) =>
      pushStep("facts", () => platform.facts(computerKey), deps, {
        timeoutMs: PUSH_FACTS_TIMEOUT_MS,
        // Yes or no, NEVER the token and never the push secret.
        describe: (value) => ({ hasToken: value !== undefined }),
      }),
  };
}

/** The link's two calls, logged: sent, then the daemon's answer. */
export function tracedPushSink(sink: PushSink, deps: PushTraceDeps): PushSink {
  return {
    register: (facts) => {
      deps.log?.("info", { step: "register-sent" });
      return pushStep("register", () => sink.register(facts), deps, {
        describe: (answer) => ({ status: answer.push }),
      });
    },
    unregister: () => {
      deps.log?.("info", { step: "unregister-sent" });
      return pushStep("unregister", () => sink.unregister(), deps);
    },
  };
}
