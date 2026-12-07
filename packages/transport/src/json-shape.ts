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

/** Longest top-level `id` string `scanFrameEnvelope` reads (the only allocation). */
export const MAX_SCANNED_ID_LENGTH = 128;

export interface FrameEnvelope {
  /** The top-level `id` if readable (a plain string ≤ the cap, or a safe integer), else null. */
  readonly id: string | number | null;
  /** Whether the top-level object has a `method` key. */
  readonly hasMethod: boolean;
}

const UNREADABLE: FrameEnvelope = { id: null, hasMethod: false };
const COLON = 0x3a;
const MINUS = 0x2d;
const ZERO = 0x30;
const NINE = 0x39;
const CANONICAL_INTEGER = /^-?(0|[1-9][0-9]{0,15})$/;

function isJsonSpace(unit: number): boolean {
  return unit === 0x20 || unit === 0x0a || unit === 0x0d || unit === 0x09;
}

/** Every unit a JSON number token can hold: digits, `.`, `e`, `E`, `+`, `-`. */
function isNumberUnit(unit: number): boolean {
  return (
    (unit >= ZERO && unit <= NINE) ||
    unit === 0x2e ||
    unit === 0x65 ||
    unit === 0x45 ||
    unit === 0x2b ||
    unit === MINUS
  );
}

/** Index of the closing quote of the string whose first unit is `start`, or -1. */
function endOfString(text: string, start: number): { end: number; escaped: boolean } {
  let escaped = false;
  for (let j = start; j < text.length; j++) {
    const u = text.charCodeAt(j);
    if (u === BACKSLASH) {
      escaped = true;
      j++;
    } else if (u === QUOTE) {
      return { end: j, escaped };
    }
  }
  return { end: -1, escaped };
}

/**
 * The top-level `id` and whether a top-level `method` key exists, read from an
 * OVERSIZED frame without `JSON.parse`, so the request it answers can be settled
 * instead of hanging. One forward pass, O(1) state, no recursion; the same
 * string model as `scanJsonShape`. A frame it cannot fully delimit
 * (unterminated, trailing garbage, non-object) yields no id.
 * Design: docs/fix/oversized-frame-pending.md.
 */
export function scanFrameEnvelope(
  text: string,
  maxIdLength: number = MAX_SCANNED_ID_LENGTH,
): FrameEnvelope {
  const n = text.length;
  let i = 0;
  while (i < n && isJsonSpace(text.charCodeAt(i))) {
    i++;
  }
  if (i >= n || text.charCodeAt(i) !== OPEN_BRACE) {
    return UNREADABLE;
  }
  i++;
  let depth = 1;
  let expectKey = true;
  let hasMethod = false;
  let idStart = -1; // a readable string id: [idStart, idEnd)
  let idEnd = -1;
  let idNumber: number | null = null;
  for (; i < n; i++) {
    const unit = text.charCodeAt(i);
    if (unit === QUOTE) {
      const str = endOfString(text, i + 1);
      if (str.end < 0) {
        return UNREADABLE; // unterminated string
      }
      const start = i + 1;
      const length = str.end - start;
      i = str.end; // on the closing quote
      if (depth !== 1 || !expectKey) {
        continue;
      }
      expectKey = false;
      if (!str.escaped && length === 6 && text.startsWith("method", start)) {
        hasMethod = true;
        continue;
      }
      if (str.escaped || length !== 2 || !text.startsWith("id", start)) {
        continue;
      }
      // A later duplicate replaces an earlier one (JSON.parse: last wins).
      idStart = -1;
      idNumber = null;
      let k = i + 1;
      while (k < n && isJsonSpace(text.charCodeAt(k))) {
        k++;
      }
      if (k >= n || text.charCodeAt(k) !== COLON) {
        continue;
      }
      k++;
      while (k < n && isJsonSpace(text.charCodeAt(k))) {
        k++;
      }
      if (k >= n) {
        return UNREADABLE;
      }
      const first = text.charCodeAt(k);
      if (first === QUOTE) {
        const value = endOfString(text, k + 1);
        if (value.end < 0) {
          return UNREADABLE;
        }
        if (!value.escaped && value.end - (k + 1) <= maxIdLength) {
          idStart = k + 1;
          idEnd = value.end;
        }
        i = value.end;
      } else if (first === MINUS || (first >= ZERO && first <= NINE)) {
        let e = k;
        while (e < n && isNumberUnit(text.charCodeAt(e))) {
          e++;
        }
        const next = e < n ? text.charCodeAt(e) : -1;
        if (e - k <= 17 && (next === COMMA || next === CLOSE_BRACE || isJsonSpace(next))) {
          const token = text.slice(k, e);
          if (CANONICAL_INTEGER.test(token) && token !== "-0") {
            const value = Number(token);
            if (Number.isSafeInteger(value)) {
              idNumber = value;
            }
          }
        }
        i = e - 1;
      }
      // Any other value (null, true, an object…) is unreadable: the main loop
      // scans it from the key's closing quote on.
      continue;
    }
    if (unit === OPEN_BRACE || unit === OPEN_BRACKET) {
      depth++;
    } else if (unit === CLOSE_BRACE || unit === CLOSE_BRACKET) {
      depth--;
      if (depth === 0) {
        if (unit !== CLOSE_BRACE) {
          return UNREADABLE;
        }
        for (let t = i + 1; t < n; t++) {
          if (!isJsonSpace(text.charCodeAt(t))) {
            return UNREADABLE; // trailing garbage
          }
        }
        const id = idNumber !== null ? idNumber : idStart >= 0 ? text.slice(idStart, idEnd) : null;
        return { id, hasMethod };
      }
    } else if (unit === COMMA && depth === 1) {
      expectKey = true;
    }
  }
  return UNREADABLE; // unterminated container
}
