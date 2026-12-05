/**
 * A pre-parse structural scan of one JSON text. A pod is not trusted: both
 * `JSON.parse` and zod 3 (GHSA-mrhx-c7xc-m3w5, no 3.x fix) allocate in
 * proportion to the number of values in a frame, so `RpcPeer` bounds that
 * number on the TEXT, before either runs. Design: docs/fix/zod-untrusted-caps.md.
 */

/** Cap on the values of one inbound frame. */
export const MAX_INBOUND_JSON_VALUES = 1_000_000;
/** Cap on the object/array nesting of one inbound frame. */
export const MAX_INBOUND_JSON_DEPTH = 512;

export interface JsonShapeLimits {
  readonly maxValues: number;
  readonly maxDepth: number;
}

export type JsonShapeVerdict =
  | { readonly ok: true; readonly values: number; readonly depth: number }
  | {
      readonly ok: false;
      readonly reason: "values" | "depth";
      readonly limit: number;
      readonly offset: number;
    };

const QUOTE = 0x22;
const COMMA = 0x2c;
const OPEN_BRACKET = 0x5b;
const BACKSLASH = 0x5c;
const CLOSE_BRACKET = 0x5d;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;

/**
 * Upper bound on the values / nesting of a JSON text, scanned before
 * `JSON.parse`: every value is the root, the first member of a container, or
 * follows a comma, so `1 + #"[" + #"{" + #","` outside strings bounds them.
 * Allocation-free, and it stops at the first unit past a limit. `depth` in an
 * `ok` verdict is the deepest nesting seen. Invalid JSON may be miscounted:
 * `JSON.parse` rejects it afterwards.
 */
export function scanJsonShape(text: string, limits: JsonShapeLimits): JsonShapeVerdict {
  const { maxValues, maxDepth } = limits;
  let values = 1;
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (inString) {
      if (unit === BACKSLASH) {
        i++;
      } else if (unit === QUOTE) {
        inString = false;
      }
      continue;
    }
    if (unit === QUOTE) {
      inString = true;
    } else if (unit === OPEN_BRACKET || unit === OPEN_BRACE) {
      values++;
      depth++;
      if (values > maxValues) {
        return { ok: false, reason: "values", limit: maxValues, offset: i };
      }
      if (depth > maxDepth) {
        return { ok: false, reason: "depth", limit: maxDepth, offset: i };
      }
      if (depth > deepest) {
        deepest = depth;
      }
    } else if (unit === CLOSE_BRACKET || unit === CLOSE_BRACE) {
      depth--;
    } else if (unit === COMMA) {
      values++;
      if (values > maxValues) {
        return { ok: false, reason: "values", limit: maxValues, offset: i };
      }
    }
  }
  return { ok: true, values, depth: deepest };
}
