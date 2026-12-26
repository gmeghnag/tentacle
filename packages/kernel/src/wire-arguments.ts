/**
 * The arguments a tool call is SENT with (docs/feat/history-validity-invariant.md):
 * moved from `@tentacle/core`'s `history-validity.ts` (docs/feat/tentacle-devkit.md
 * S1), which re-exports it. Pure.
 */
const encoder = new TextEncoder();

/**
 * What stands in for arguments that are not a JSON object (owner Q1 (b)): a
 * plain JSON object, so the repaired request is valid and the repair is
 * idempotent. Key order is fixed — `_invalid_arguments`, then `bytes`.
 */
export function invalidArgumentsMarker(bytes: number): string {
  return JSON.stringify({ _invalid_arguments: true, bytes });
}

export type ArgumentsClass =
  | { readonly kind: "ok"; readonly wire: string }
  | { readonly kind: "empty"; readonly wire: string }
  | { readonly kind: "invalid"; readonly wire: string; readonly bytes: number };

/** `raw` kept, `"{}"` for an empty string, or the marker. */
export function classifyArguments(raw: string): ArgumentsClass {
  if (raw.trim() === "") {
    return { kind: "empty", wire: "{}" };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { kind: "ok", wire: raw };
    }
  } catch {
    // Not JSON at all: the marker below.
  }
  const bytes = encoder.encode(raw).length;
  return { kind: "invalid", wire: invalidArgumentsMarker(bytes), bytes };
}

/**
 * The arguments actually sent for a call: `raw` when it is a JSON object, `"{}"`
 * when it is empty (the registry and the Anthropic provider already read it that
 * way), the marker otherwise. Idempotent: the marker is a plain object, so
 * `wireArguments(wireArguments(x)) === wireArguments(x)`.
 */
export function wireArguments(raw: string): string {
  return classifyArguments(raw).wire;
}
