/**
 * One-line summaries of a tool call's args, shared by the TUI and the phone
 * (docs/fix/tui-schedule-row.md). Pure, no I/O: one source, so the two
 * surfaces cannot drift.
 */

/** A JSON object (not an array, not a scalar), or null. */
function objectOf(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: the caller shows the raw text.
  }
  return null;
}

/** One line: tabs and newlines → spaces (the TUI's `fitSubtitle` flattening). */
function flatten(text: string): string {
  return text
    .replace(/\t/g, " ")
    .replace(/\s*\r?\n\s*/g, " ")
    .trim();
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p !== "");
  return parts.at(-1) ?? path;
}

/** The order a primary target is looked for in MCP / unknown args. */
const PRIMARY_KEYS = [
  "url",
  "path",
  "filename",
  "file",
  "query",
  "command",
  "selector",
  "text",
  "name",
  "element",
] as const;
const PATH_KEYS: ReadonlySet<string> = new Set(["path", "filename", "file"]);

/**
 * A tool's args as ONE line, never raw JSON:
 * 1. not a JSON object → the raw text flattened;
 * 2. numeric width + height → `W × H`;
 * 3. the first non-empty string under a primary key (a path as its basename);
 * 4. `key value` pairs joined by ` · ` (`true` → the key, `false`/`null`
 *    dropped, nested → `key …`); `{}` → "".
 */
export function argsLine(raw: string): string {
  const args = objectOf(raw);
  if (args === null) {
    return flatten(raw);
  }
  if (typeof args.width === "number" && typeof args.height === "number") {
    return `${args.width} × ${args.height}`;
  }
  for (const key of PRIMARY_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") {
      return flatten(PATH_KEYS.has(key) ? basename(value) : value);
    }
  }
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === true) {
      pairs.push(key);
    } else if (typeof value === "string" || typeof value === "number") {
      pairs.push(`${key} ${flatten(String(value))}`);
    } else if (value !== null && typeof value === "object") {
      pairs.push(`${key} …`);
    }
    // false / null (and anything else) say nothing.
  }
  return pairs.join(" · ");
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? flatten(value) : undefined;
}

/**
 * A schedule call as a sentence: `daily 07:30 · workflow rassegna-mattina`
 * (create: timing first, then target, whatever the key order; `inputs` left
 * out) or `list` / `delete sc-3` (control). `null` when the args are not a
 * recognisable call (malformed, still streaming): the caller keeps its own
 * fallback.
 */
export function scheduleSubtitle(name: string, raw: string): string | null {
  const args = objectOf(raw);
  if (args === null) {
    return null;
  }
  if (name === "schedule_control") {
    const action = nonEmpty(args.action);
    if (action === undefined) {
      return null;
    }
    const id = nonEmpty(args.id);
    return id === undefined ? action : `${action} ${id}`;
  }
  if (name !== "schedule_create") {
    return null;
  }
  const every = nonEmpty(args.every);
  const daily = nonEmpty(args.daily);
  const at = nonEmpty(args.at);
  const timing =
    every !== undefined
      ? `every ${every}`
      : daily !== undefined
        ? `daily ${daily}`
        : at !== undefined
          ? `at ${at}`
          : undefined;
  const workflow = nonEmpty(args.workflow);
  const prompt = nonEmpty(args.prompt);
  const what =
    workflow !== undefined
      ? `workflow ${workflow}`
      : prompt !== undefined
        ? `prompt ${prompt}`
        : undefined;
  if (timing === undefined || what === undefined) {
    return null;
  }
  return `${timing} · ${what}`;
}
