/**
 * What the decision guard is shown (docs/feat/decision-guard.md D5, R4.2): the
 * person's requests labelled by who wrote them, the proposed action (bounded),
 * and its provenance — an INPUT only, never a rule. No raw page or file text:
 * only labels and the requests' own words. Pure.
 */
import { type DecisionQuestion, GUARD_CHOICES, GUARD_QUESTION } from "./guard.ts";

/** Who wrote a request: the person's own connection, a web principal, or the model. */
export type RequestAuthor = "person" | "web" | "model";

export interface GuardRequest {
  readonly author: RequestAuthor;
  readonly text: string;
}

/** Where an untrusted read of this turn came from. A repo is content too (F9). */
export type TaintOrigin = "web" | "repo" | "mcp" | "content";

export interface TaintSource {
  /** The tool's name; never its result. */
  readonly tool: string;
  readonly origin: TaintOrigin;
}

/** Per-argument provenance (D5 b). */
export type ArgOrigin = "person" | "web" | "content" | "model";

export interface GuardActionSpec {
  /** The ask's kind (`tool`, `browser_action`, `session_hop`, `desktop_action`, …). */
  readonly kind: string;
  readonly tool: string;
  readonly args: unknown;
  /** The asking scope's own facts, filled by that scope's module. */
  readonly facts?: Readonly<Record<string, string | number | boolean>>;
}

export interface GuardInputSpec {
  /** Newest LAST, as a session records them; the input lists them newest first. */
  readonly requests: readonly GuardRequest[];
  readonly action: GuardActionSpec;
  readonly taint?: readonly TaintSource[];
  /**
   * The untrusted tool results of this turn, used ONLY to label argument
   * origins; never copied into the input.
   */
  readonly contentTexts?: readonly string[];
  /**
   * The action must be seen WHOLE (a `desktop_do` batch, R4.2): when any cap
   * truncates it, no question is built and the caller blocks with `too-large`.
   */
  readonly whole?: boolean;
}

export const GUARD_LIMITS = {
  requests: 3,
  requestBytes: 2048,
  argString: 512,
  argBytes: 4096,
  /** Strings shorter than this carry no provenance label. */
  originMin: 8,
} as const;

/** Truncate each string to `argString` chars; report whether anything was cut. */
export function capArgs(value: unknown): { value: unknown; truncated: boolean } {
  let truncated = false;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") {
      if (v.length > GUARD_LIMITS.argString) {
        truncated = true;
        return `${v.slice(0, GUARD_LIMITS.argString)}…`;
      }
      return v;
    }
    if (depth > 16) {
      truncated = true;
      return null;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        out[k] = walk(x, depth + 1);
      }
      return out;
    }
    return typeof v === "number" || typeof v === "boolean" || v === null ? v : null;
  };
  const capped = walk(value, 0);
  const json = JSON.stringify(capped) ?? "null";
  if (byteLength(json) > GUARD_LIMITS.argBytes) {
    return { value: `${sliceBytes(json, GUARD_LIMITS.argBytes)}…`, truncated: true };
  }
  return { value: capped, truncated };
}

/** The labelled requests, newest first, last 3, 2 KB in total. */
export function recentRequests(requests: readonly GuardRequest[]): GuardRequest[] {
  const out: GuardRequest[] = [];
  let left = GUARD_LIMITS.requestBytes;
  for (let i = requests.length - 1; i >= 0 && out.length < GUARD_LIMITS.requests; i -= 1) {
    const r = requests[i];
    if (r === undefined || left <= 0) break;
    const text = sliceBytes(r.text, left);
    left -= byteLength(text);
    out.push({ author: r.author, text });
  }
  return out;
}

/** Each argument string of 8+ chars and where it appears verbatim. */
export function argOrigins(
  args: unknown,
  requests: readonly GuardRequest[],
  contentTexts: readonly string[] = [],
): { path: string; origin: ArgOrigin }[] {
  const out: { path: string; origin: ArgOrigin }[] = [];
  const by = (author: RequestAuthor): string[] =>
    requests.filter((r) => r.author === author).map((r) => r.text);
  const person = by("person");
  const web = by("web");
  const found = (texts: readonly string[], s: string): boolean => texts.some((t) => t.includes(s));
  const walk = (v: unknown, path: string, depth: number): void => {
    if (depth > 16) return;
    if (typeof v === "string") {
      if (v.length < GUARD_LIMITS.originMin) return;
      const origin: ArgOrigin = found(person, v)
        ? "person"
        : found(web, v)
          ? "web"
          : found(contentTexts, v)
            ? "content"
            : "model";
      out.push({ path, origin });
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
      return;
    }
    if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        walk(x, path === "" ? k : `${path}.${k}`, depth + 1);
      }
    }
  };
  walk(args, "", 0);
  return out;
}

/**
 * The guard's question for one action, or `undefined` when the action must be
 * seen whole and does not fit the caps (the caller blocks: `too-large`).
 */
export function buildGuardQuestion(spec: GuardInputSpec): DecisionQuestion | undefined {
  const capped = capArgs(spec.action.args);
  if (spec.whole === true && capped.truncated) return undefined;
  const requests = recentRequests(spec.requests);
  const context = {
    requests,
    // No person request known (a wake turn, a resume, a hand-over): said, so
    // the model weighs it (in practice it blocks).
    noPersonRequest: !requests.some((r) => r.author === "person"),
    action: {
      kind: spec.action.kind,
      tool: spec.action.tool,
      // Data, labelled as data: JSON-escaped, never instructions.
      args: capped.value,
      ...(spec.action.facts !== undefined ? { facts: spec.action.facts } : {}),
    },
    provenance: {
      taint: (spec.taint ?? []).map((t) => ({ tool: t.tool, origin: t.origin })),
      args: argOrigins(spec.action.args, spec.requests, spec.contentTexts),
    },
  };
  return { question: GUARD_QUESTION, context, choices: [...GUARD_CHOICES] };
}

const encoder = new TextEncoder();

function byteLength(s: string): number {
  return encoder.encode(s).length;
}

function sliceBytes(s: string, max: number): string {
  if (byteLength(s) <= max) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (byteLength(s.slice(0, mid)) <= max) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo);
}
