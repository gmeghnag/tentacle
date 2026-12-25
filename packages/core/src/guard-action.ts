/**
 * The action the decision guard is shown, whole and bounded
 * (docs/fix/guard-sees-full-action.md D2, D3). Pure, React-free, total: no
 * function here throws on any input.
 *
 * - `wireArgs`: the bytes a daemon puts on the wire (and the laptop re-bounds)
 *   for a plain tool ask. `undefined` means "omit the field".
 * - `guardArgsOf`: the per-tool view the guard reads — the command, the file
 *   content, the edit strings; never the model's own `description`.
 */

/** The bounds (measured: real args JSON p90 ≤ 6 KB, max 5 969 B). */
export const ACTION_LIMITS = {
  commandChars: 8192,
  commandHead: 6144,
  commandTail: 2048,
  contentChars: 8192,
  contentHead: 6144,
  contentTail: 2048,
  actionBytes: 12288,
  wireString: 16384,
  wireBytes: 32768,
} as const;

const DEPTH = 16;
const encoder = new TextEncoder();
const bytesOf = (s: string): number => encoder.encode(s).length;

type Plain = Record<string, unknown>;
function isPlain(v: unknown): v is Plain {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * The marker of an omission: `headTail`'s `…[N chars omitted]…`, or the
 * placeholder's `…[arguments omitted]…` (code review round 2, F2). A string
 * carrying it was cut, here or on the wire.
 */
const OMITTED = /…\[(?:\d+ chars|arguments) omitted\]…/;

/** Was `s` already cut (a marker from `headTail` or the `wireArgs` placeholder)? */
export function hasOmittedMarker(s: string): boolean {
  return OMITTED.test(s);
}

/** Whether a plain tool needs arguments, from its own schema (`inputSchema.safeParse({})`). */
export type ToolArgumentsNeed = "none" | "required" | "unknown";

/**
 * What stands for arguments that could not travel whole (F2): one member
 * carrying the omission marker, so every reader (the shaper's marker scan)
 * takes it as a cut — the person decides, never the guard on `{}`.
 */
export function omittedArgs(chars?: number): Plain {
  return { omitted: chars === undefined ? "…[arguments omitted]…" : `…[${chars} chars omitted]…` };
}

/** Does any string in `v` carry the omission marker? Too deep, a cycle → true. */
function anyMarker(v: unknown, depth = 0, seen = new WeakSet<object>()): boolean {
  if (typeof v === "string") return hasOmittedMarker(v);
  if (v === null || typeof v !== "object") return false;
  if (depth >= DEPTH || seen.has(v)) return true;
  seen.add(v);
  try {
    const values = Array.isArray(v) ? v : Object.values(v);
    return values.some((x) => anyMarker(x, depth + 1, seen));
  } finally {
    seen.delete(v);
  }
}

/** `s` whole up to `max` chars; above, `head` + an omitted marker + `tail`. */
export function headTail(s: string, max: number, head: number, tail: number): string {
  if (s.length <= max) return s;
  const h = Math.min(head, max);
  const t = Math.min(tail, Math.max(0, max - h));
  return `${s.slice(0, h)}…[${s.length - h - t} chars omitted]…${t > 0 ? s.slice(-t) : ""}`;
}

/** Proportional head/tail for a string cap (3/4 head, 1/4 tail). */
function capString(s: string, cap: number): string {
  return headTail(s, cap, Math.ceil((cap * 3) / 4), Math.floor(cap / 4));
}

/**
 * A JSON-safe copy of `v`: strings capped by `cap`, depth > 16 and cycles →
 * `null`, numbers non-finite → `null`, `bigint`/`symbol`/`function` → `null`,
 * `undefined` members dropped. Every such LOSS sets `lossy.any` (the copy is
 * then not the action). Reads only own enumerable data (a getter that throws
 * propagates: callers wrap this in `try`).
 */
function copy(
  v: unknown,
  cap: (s: string) => string,
  lossy: { any: boolean },
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof v === "string") return cap(v);
  if (typeof v === "boolean" || v === null) return v;
  if (typeof v === "number") {
    if (Number.isFinite(v)) return v;
    lossy.any = true;
    return null;
  }
  if (typeof v !== "object") {
    lossy.any = true;
    return null;
  }
  if (depth >= DEPTH || seen.has(v)) {
    lossy.any = true;
    return null;
  }
  seen.add(v);
  try {
    if (Array.isArray(v))
      return v.map((x) => (x === undefined ? null : copy(x, cap, lossy, depth + 1, seen)));
    const out: Plain = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) continue;
      out[k] = copy(x, cap, lossy, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(v);
  }
}

const WIRE_CAPS = [ACTION_LIMITS.wireString, 8192, 4096, 2048, 1024, 512, 256] as const;

/**
 * The daemon's (and the laptop's) bound for a plain tool ask's arguments:
 * each string head+tail to 16 KB (a cut string keeps its marker), the whole to
 * 32 KB of JSON, the strings shrunk when over. Anything that cannot travel
 * WHOLE in shape — a non-object root, a loss (cycle, too deep, a non-JSON
 * value), too big even at the smallest cap, any error — is the marked
 * placeholder (`omittedArgs`), never `undefined` (code review round 2, F2): the
 * laptop then sees a cut and the person decides. Never throws.
 */
export function wireArgs(value: unknown): Plain {
  try {
    if (!isPlain(value)) return omittedArgs();
    let size = 0;
    for (const max of WIRE_CAPS) {
      const lossy = { any: false };
      const out = copy(value, (s) => capString(s, max), lossy);
      if (lossy.any || !isPlain(out)) return omittedArgs();
      size = bytesOf(JSON.stringify(out));
      if (size <= ACTION_LIMITS.wireBytes) return out;
    }
    return omittedArgs(size);
  } catch {
    return omittedArgs();
  }
}

/**
 * The lossless path legend (D3), applied only to a command over budget: the
 * path prefix (cut at a `/`, ≥ 40 chars) that saves the most by repeating is
 * replaced by `{P1}`, up to three times.
 */
function pathLegend(command: string): { command: string; legend?: Record<string, string> } {
  let text = command;
  const legend: Record<string, string> = {};
  for (let n = 1; n <= 3; n++) {
    const counts = new Map<string, number>();
    for (const token of text.match(/[^\s'"`;|&()<>=]{40,}/g) ?? []) {
      for (let i = token.indexOf("/", 1); i !== -1; i = token.indexOf("/", i + 1)) {
        if (i >= 40) counts.set(token.slice(0, i), 0);
      }
    }
    let best: string | undefined;
    let gain = 0;
    for (const prefix of counts.keys()) {
      const count = text.split(prefix).length - 1;
      const saves = (count - 1) * prefix.length - count * 4;
      if (count >= 2 && saves > gain) {
        best = prefix;
        gain = saves;
      }
    }
    if (best === undefined) break;
    legend[`P${n}`] = best;
    text = text.split(best).join(`{P${n}}`);
  }
  return Object.keys(legend).length > 0 ? { command: text, legend } : { command };
}

/** Records whether the view had to cut anything (code review round 1, F1). */
interface Cuts {
  any: boolean;
}

/**
 * A command: whole up to `commandChars`; above, the lossless path legend; if
 * it still does not fit, head + tail — a CUT (the guard will not decide it).
 */
function boundCommand(
  command: string,
  cuts: Cuts,
): { command: string; legend?: Record<string, string> } {
  if (hasOmittedMarker(command)) cuts.any = true;
  const cap = ACTION_LIMITS.commandChars;
  if (command.length <= cap) return { command };
  const shrunk = pathLegend(command);
  if (shrunk.command.length <= cap) return shrunk;
  cuts.any = true;
  return {
    ...shrunk,
    command: headTail(shrunk.command, cap, ACTION_LIMITS.commandHead, ACTION_LIMITS.commandTail),
  };
}

/** A content-like string: whole up to `contentChars`, else head + tail — a CUT. */
function boundContent(s: string, cuts: Cuts): string {
  if (hasOmittedMarker(s) || s.length > ACTION_LIMITS.contentChars) cuts.any = true;
  return headTail(
    s,
    ACTION_LIMITS.contentChars,
    ACTION_LIMITS.contentHead,
    ACTION_LIMITS.contentTail,
  );
}

const str = (o: Plain, k: string): string | undefined =>
  typeof o[k] === "string" ? (o[k] as string) : undefined;

function linesOf(s: string): number {
  if (s === "") return 0;
  const breaks = s.split("\n").length - 1;
  return s.endsWith("\n") ? breaks : breaks + 1;
}

/** The per-tool view (D3); every cut is recorded in `cuts`. */
function view(tool: string, a: Plain, cuts: Cuts): Plain {
  const content = (s: string | undefined): string | undefined =>
    s === undefined ? undefined : boundContent(s, cuts);
  const pick = (o: Plain): Plain =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  switch (tool) {
    case "shell": {
      const command = str(a, "command");
      const c = command === undefined ? undefined : boundCommand(command, cuts);
      return pick({
        command: c?.command,
        ...(c?.legend ? { pathLegend: c.legend } : {}),
        cwd: str(a, "cwd"),
        run_in_background:
          typeof a.run_in_background === "boolean" ? a.run_in_background : undefined,
      });
    }
    case "workload_shell": {
      const command = str(a, "command");
      const c = command === undefined ? undefined : boundCommand(command, cuts);
      return pick({
        action: str(a, "action"),
        target: copy(
          a.target,
          (s) => {
            if (s.length > 512 || hasOmittedMarker(s)) cuts.any = true;
            return capString(s, 512);
          },
          cuts,
        ),
        command: c?.command,
        ...(c?.legend ? { pathLegend: c.legend } : {}),
      });
    }
    case "fs_write": {
      const body = str(a, "content");
      return pick({
        path: str(a, "path"),
        bytes: body === undefined ? undefined : bytesOf(body),
        lines: body === undefined ? undefined : linesOf(body),
        content: content(body),
      });
    }
    case "fs_edit":
      return pick({
        path: str(a, "path"),
        old_string: content(str(a, "old_string")),
        new_string: content(str(a, "new_string")),
        replace_all: typeof a.replace_all === "boolean" ? a.replace_all : undefined,
      });
    case "fs_multi_edit": {
      const edits = Array.isArray(a.edits) ? a.edits : [];
      return pick({
        path: str(a, "path"),
        edits: edits.map((e) =>
          isPlain(e)
            ? pick({
                old_string: content(str(e, "old_string")),
                new_string: content(str(e, "new_string")),
                replace_all: typeof e.replace_all === "boolean" ? e.replace_all : undefined,
              })
            : null,
        ),
      });
    }
    default:
      return copy(a, (s) => content(s) ?? s, cuts) as Plain;
  }
}

/**
 * The guard's view of one tool call's arguments (D3). `truncated` is computed
 * from this function's OWN cuts (a command over the limit after the lossless
 * legend, a content string over its limit, a target string over 512), from a
 * string that arrives already cut (its omitted marker: a spoofed marker only
 * sends the ask to the person), and from the whole view over `actionBytes`.
 * A `truncated` view is never the guard's to decide (code review round 1, F1):
 * the callers build no question → `too-large` → the person. Throws only if
 * reading `args` throws (a getter): the caller (`shapeAction`) is total.
 */
export function guardArgsOf(tool: string, args: unknown): { value: unknown; truncated: boolean } {
  if (!isPlain(args)) return { value: {}, truncated: false };
  // A marker ANYWHERE (a cut that arrived, the wire's placeholder), even under
  // a key this tool's view does not read, is a cut (F2).
  const cuts: Cuts = { any: anyMarker(args) };
  const value = view(tool, args, cuts);
  if (bytesOf(JSON.stringify(value)) > ACTION_LIMITS.actionBytes) {
    return { value: {}, truncated: true };
  }
  return { value, truncated: cuts.any };
}
