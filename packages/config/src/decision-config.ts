/**
 * The decision guard's config (docs/feat/decision-guard.md D4), resolved from the
 * file's top-level `decision` / `guard` blocks. PURE: `load.ts` runs the key
 * command and judges the config's origin.
 *
 * A repo can never choose the guard: the keys have no env override, no `${NAME}`
 * substitution (Bun loads the folder's `.env`), and count only in the person's
 * own config file. Every refusal is fail-closed: no guard client, so a
 * `guarded` session asks the person.
 */
import type { RefusedConfigKey } from "./own-config.ts";
import type { FileConfig } from "./schema.ts";

/** `guard.allowAt`'s floor: with two labels, a lower bar allows near-undecided. */
export const GUARD_ALLOW_AT_FLOOR = 0.8;

export interface DecisionConfig {
  readonly url: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly timeoutMs: number;
  readonly allowAt: number;
  readonly maxConcurrent: number;
}

/** The decision blocks as set, before the key command runs. */
export interface DecisionPlan {
  /** Absent: no guard (unset, refused, or foreign). */
  readonly config?: Omit<DecisionConfig, "apiKey"> & {
    readonly apiKey?: string;
    readonly apiKeyCommand?: string;
  };
  readonly refused: readonly RefusedConfigKey[];
  /** Why a set guard is not usable (the status bar's «guardrail unavailable (…)»). */
  readonly unavailable?: "foreign" | "invalid";
}

/** Whether any `decision.*` / `guard.*` key is set (the foreign check runs only then). */
export function decisionKeysSet(file: Pick<FileConfig, "decision" | "guard">): boolean {
  const set = (block: object | undefined): boolean =>
    block !== undefined && Object.values(block).some((v) => v !== undefined);
  return set(file.decision) || set(file.guard);
}

function setPaths(file: Pick<FileConfig, "decision" | "guard">): string[] {
  const out: string[] = [];
  for (const [block, value] of [
    ["decision", file.decision],
    ["guard", file.guard],
  ] as const) {
    for (const [k, v] of Object.entries(value ?? {})) {
      if (v !== undefined) out.push(`${block}.${k}`);
    }
  }
  return out;
}

/** `http:` to a host that is not this computer: a key would cross the network in clear. */
export function cleartextRemote(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  return !(host === "localhost" || host === "::1" || /^127\./.test(host));
}

export function planDecision(
  file: Pick<FileConfig, "decision" | "guard">,
  configPath: string,
  foreign: string | undefined,
): DecisionPlan {
  if (!decisionKeysSet(file)) return { refused: [] };
  if (foreign !== undefined) {
    return {
      refused: setPaths(file).map((path) => ({ path, file: configPath, reason: foreign })),
      unavailable: "foreign",
    };
  }
  const refused: RefusedConfigKey[] = [];
  const decision = file.decision ?? {};
  const guard = file.guard ?? {};
  if (decision.apiKey !== undefined && decision.apiKeyCommand !== undefined) {
    refused.push({
      path: "decision.apiKey",
      file: configPath,
      reason: "`apiKey` beside `apiKeyCommand` (set one)",
    });
  }
  const hasKey = decision.apiKey !== undefined || decision.apiKeyCommand !== undefined;
  if (hasKey && decision.url !== undefined && cleartextRemote(decision.url)) {
    refused.push({
      path: "decision.url",
      file: configPath,
      reason: "a key goes only over https (or to this computer)",
    });
  }
  const allowAt = guard.allowAt ?? 0.9;
  if (!Number.isFinite(allowAt) || allowAt < GUARD_ALLOW_AT_FLOOR || allowAt > 1) {
    refused.push({
      path: "guard.allowAt",
      file: configPath,
      reason: `must be between ${GUARD_ALLOW_AT_FLOOR} and 1`,
    });
  }
  if (decision.url === undefined) {
    return { refused, ...(refused.length > 0 ? { unavailable: "invalid" as const } : {}) };
  }
  if (refused.length > 0) return { refused, unavailable: "invalid" };
  return {
    refused,
    config: {
      url: decision.url,
      ...(decision.apiKey !== undefined ? { apiKey: decision.apiKey } : {}),
      ...(decision.apiKeyCommand !== undefined ? { apiKeyCommand: decision.apiKeyCommand } : {}),
      ...(decision.model !== undefined ? { model: decision.model } : {}),
      timeoutMs: decision.timeoutMs ?? 2000,
      allowAt,
      maxConcurrent: guard.maxConcurrent ?? 4,
    },
  };
}
