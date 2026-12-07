/**
 * Which lines a ranged `fs_read` row actually served (docs/feat/tui-read-range.md),
 * read from the header the tool writes — `[<path> lines A-B of N]` — never from
 * the args, which may ask past the end of the file. Pure: both frontends use it.
 */

/** The first words of the line a hook's input rewrite prepends to a result. */
const HOOK_NOTE = "[hook] input modified by hook ";

/** The `path:start[:end]` suffix `fs_read` takes when given no offset/limit. */
const PATH_RANGE = /^(.+?):\d+(?::\d+)?$/;

export function servedReadRange(row: {
  name: string;
  args: string;
  status: string;
  output?: string;
  spill?: { head: string };
}): { path: string; label: string; headerLine: number | null } | null {
  if (row.name !== "fs_read" || row.status !== "ok") {
    return null;
  }
  const input = parseInput(row.args);
  // A spilled result starts with the banner: the tool's own head is in `spill`.
  const text = row.spill ? row.spill.head : row.output;
  if (input === null || text === undefined) {
    return null;
  }
  const lines = text.split("\n", 2);
  const hooked = lines[0]?.startsWith(HOOK_NOTE) === true;
  const header = lines[hooked ? 1 : 0];
  if (header === undefined) {
    return null;
  }
  const bare = PATH_RANGE.exec(input.path)?.[1];
  let candidates: string[];
  if (hooked) {
    // What ran is not what the args say: accept the file they name, only it.
    candidates = bare === undefined ? [input.path] : [input.path, bare];
  } else if (input.explicit) {
    candidates = [input.path];
  } else if (bare !== undefined) {
    candidates = [bare];
  } else {
    // A whole read: a first line that looks like a header is the file's own.
    return null;
  }
  for (const path of candidates) {
    const prefix = `[${path} lines `;
    if (!header.startsWith(prefix)) {
      continue;
    }
    const match = /^(\d+)-(\d+) of (\d+)\]$/.exec(header.slice(prefix.length));
    if (match && Number(match[2]) >= Number(match[1])) {
      return {
        path,
        label: `lines ${match[1]}–${match[2]} of ${match[3]}`,
        // Which line of `output` is the header: none when it sits in `spill.head`.
        headerLine: row.spill ? null : hooked ? 1 : 0,
      };
    }
  }
  return null;
}

/** The target and whether `offset`/`limit` ask for a range, or null. */
function parseInput(args: string): { path: string; explicit: boolean } | null {
  try {
    const parsed: unknown = JSON.parse(args);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const { path, offset, limit } = parsed as Record<string, unknown>;
    return typeof path === "string"
      ? { path, explicit: offset !== undefined || limit !== undefined }
      : null;
  } catch {
    return null;
  }
}
