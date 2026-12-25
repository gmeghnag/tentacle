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
  contentChars: 4096,
  contentHead: 3072,
  contentTail: 1024,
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
 * `undefined` members dropped. Reads only own enumerable data (a getter that
 * throws propagates: callers wrap this in `try`).
 */
function copy(
  v: unknown,
  cap: (s: string) => string,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof v === "string") return cap(v);
  if (typeof v === "boolean" || v === null) return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "object") return null;
  if (depth >= DEPTH || seen.has(v)) return null;
  seen.add(v);
  try {
    if (Array.isArray(v))
      return v.map((x) => (x === undefined ? null : copy(x, cap, depth + 1, seen)));
    const out: Plain = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) continue;
      out[k] = copy(x, cap, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(v);
  }
}

const WIRE_CAPS = [ACTION_LIMITS.wireString, 8192, 4096, 2048, 1024, 512, 256] as const;

/**
 * The daemon's (and the laptop's) bound for a plain tool ask's arguments:
 * each string head+tail to 16 KB, the whole to 32 KB of JSON, shrunk evenly
 * when over. `undefined` (omit the field) for a non-object root, or anything
 * that cannot be made to fit, or any error. Never throws.
 */
export function wireArgs(value: unknown): Plain | undefined {
  try {
    if (!isPlain(value)) return undefined;
    for (const max of WIRE_CAPS) {
      const out = copy(value, (s) => capString(s, max));
      if (!isPlain(out)) return undefined;
      if (bytesOf(JSON.stringify(out)) <= ACTION_LIMITS.wireBytes) return out;
    }
    return undefined;
  } catch {
    return undefined;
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

/** A command at `cap`: whole, else the legend, else head + tail. */
function boundCommand(
  command: string,
  cap: number,
): { command: string; legend?: Record<string, string> } {
  if (command.length <= cap) return { command };
  const shrunk = pathLegend(command);
  const head = Math.round((cap * ACTION_LIMITS.commandHead) / ACTION_LIMITS.commandChars);
  return { ...shrunk, command: headTail(shrunk.command, cap, head, cap - head) };
}

const str = (o: Plain, k: string): string | undefined =>
  typeof o[k] === "string" ? (o[k] as string) : undefined;

function linesOf(s: string): number {
  if (s === "") return 0;
  const breaks = s.split("\n").length - 1;
  return s.endsWith("\n") ? breaks : breaks + 1;
}

/** The per-tool view at one pair of caps (D3). */
function view(tool: string, a: Plain, contentCap: number, commandCap: number): Plain {
  const content = (s: string | undefined): string | undefined =>
    s === undefined
      ? undefined
      : headTail(
          s,
          contentCap,
          Math.round((contentCap * ACTION_LIMITS.contentHead) / ACTION_LIMITS.contentChars),
          Math.round((contentCap * ACTION_LIMITS.contentTail) / ACTION_LIMITS.contentChars),
        );
  const pick = (o: Plain): Plain =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  switch (tool) {
    case "shell": {
      const command = str(a, "command");
      const c = command === undefined ? undefined : boundCommand(command, commandCap);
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
      const c = command === undefined ? undefined : boundCommand(command, commandCap);
      return pick({
        action: str(a, "action"),
        target: copy(a.target, (s) => capString(s, 512)),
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
      return copy(a, (s) => content(s) ?? s) as Plain;
  }
}

const CONTENT_CAPS = [ACTION_LIMITS.contentChars, 2048, 1024, 512, 256] as const;
const COMMAND_CAPS = [ACTION_LIMITS.commandChars, 4096, 2048, 1024] as const;

/**
 * The guard's view of one tool call's arguments (D3), within `actionBytes`:
 * content-like strings shrink first, the command last. `truncated` when any
 * marker was inserted. Throws only if reading `args` throws (a getter): the
 * caller (`shapeAction`) is total.
 */
export function guardArgsOf(tool: string, args: unknown): { value: unknown; truncated: boolean } {
  if (!isPlain(args)) return { value: {}, truncated: false };
  let last: Plain = {};
  for (const commandCap of COMMAND_CAPS) {
    for (const contentCap of CONTENT_CAPS) {
      last = view(tool, args, contentCap, commandCap);
      const json = JSON.stringify(last);
      if (bytesOf(json) <= ACTION_LIMITS.actionBytes) {
        return { value: last, truncated: json.includes(" chars omitted]…") };
      }
    }
  }
  // Too many members to fit at any cap (an unknown tool's huge object): the
  // smallest attempt's top-level keys, each `null`, say what was there.
  const keys: Plain = {};
  for (const k of Object.keys(last)) {
    keys[k.slice(0, 64)] = null;
    if (bytesOf(JSON.stringify(keys)) > ACTION_LIMITS.actionBytes - 64) {
      delete keys[k.slice(0, 64)];
      break;
    }
  }
  return { value: keys, truncated: true };
}
