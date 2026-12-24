/**
 * This laptop's decision guard (docs/feat/decision-guard.md D4, D6, D9): built
 * from the person's OWN config only (`loadConfig` drops a foreign file's
 * `decision.*`/`guard.*`, D4), in the main process, never handed to a pod (its
 * env and args never carry the URL or the key). The TUI requester and the
 * detached relay read it through the getter at each ask. A `serve` daemon
 * builds its own the same way, from its own config (`startDaemon`, D3).
 */
import { type Guard, createGuard } from "@tentacle/core";
import { createDecisionHttpClient } from "@tentacle/providers";
import type { TentacleConfig } from "./config.ts";
import { type GuardReport, failureOf, isWorking } from "./guard-failure.ts";

/** The status bar's availability of the guard for a `guarded` session (D10). */
export type LaptopGuardState = "ok" | "unavailable" | "foreign";

export interface LaptopGuard {
  /** The guard now; `undefined` → every `"guard"` is the person's. */
  readonly guard: () => Guard | undefined;
  readonly state: LaptopGuardState;
}

export function laptopGuard(
  config: Pick<TentacleConfig, "decision" | "decisionUnavailable">,
  fetchImpl?: typeof fetch,
  /**
   * Told how each check went, so a failing guard is said once (docs/fix/
   * guard-unavailable-notice.md). Called after the result, never awaited, and
   * whatever it does (a throw included) cannot change a verdict.
   */
  report?: GuardReport,
): LaptopGuard {
  const decision = config.decision;
  if (decision === undefined) {
    return {
      guard: () => undefined,
      state: config.decisionUnavailable === "foreign" ? "foreign" : "unavailable",
    };
  }
  const base = createGuard(
    createDecisionHttpClient({
      url: decision.url,
      ...(decision.apiKey !== undefined ? { apiKey: decision.apiKey } : {}),
      ...(decision.model !== undefined ? { model: decision.model } : {}),
      ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
    }),
    {
      allowAt: decision.allowAt,
      timeoutMs: decision.timeoutMs,
      maxConcurrent: decision.maxConcurrent,
    },
  );
  const guard: Guard =
    report === undefined
      ? base
      : {
          endpoint: base.endpoint,
          async check(question, signal) {
            const result = await base.check(question, signal);
            try {
              const failure = failureOf(result);
              if (failure !== undefined) report.failed(failure);
              else if (isWorking(result)) report.ok();
            } catch {
              // Telling is best effort: the verdict stays the guard's.
            }
            return result;
          },
        };
  return { guard: () => guard, state: "ok" };
}

/** The seed a NEW session may carry (R5.4): `guarded` only where it can be held. */
export function seedMode<M extends "off" | "on" | "guarded">(mode: M, canGuard: boolean) {
  return mode === "guarded" && !canGuard ? ("off" as const) : mode;
}
