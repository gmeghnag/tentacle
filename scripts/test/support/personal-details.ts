/**
 * Pure scan for private details in a file: addresses of a home LAN (192.168/16)
 * or a tailnet (100.64/10), plus words from a private denylist. The values are
 * never echoed by the test that uses this; callers print `file:line` and
 * `kind`/`entry` only. Sample values in this file are built with `join`, so the
 * file does not match itself.
 */

export type Finding = {
  /** 1-based line; 0 when the match is in the file path. */
  line: number;
  kind: "address" | "denylist";
  /** The matched text. Never print it. */
  value: string;
  /** 1-based denylist entry number, for kind "denylist". */
  entry?: number;
};

const ADDRESS =
  /(?<![\d.])(?:192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?!\d|\.\d)/g;

function wordPattern(word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i");
}

/** Findings of one file: its path counts as text too (line 0). */
export function scan(path: string, text: string, words: readonly string[]): Finding[] {
  const out: Finding[] = [];
  const patterns = words.map((w) => wordPattern(w));
  const lines = [path, ...text.split("\n")];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (i > 0) {
      for (const m of line.matchAll(ADDRESS)) {
        // A range name (`.0.0`) cannot be a host.
        if (m[0].endsWith(".0.0")) continue;
        out.push({ line: i, kind: "address", value: m[0] });
      }
    }
    patterns.forEach((p, n) => {
      const m = p.exec(line);
      if (m !== null) {
        out.push({ line: i, kind: "denylist", value: m[0], entry: n + 1 });
      }
    });
  }
  return out;
}

export type DenylistLoad =
  | { state: "skip" }
  | { state: "fail"; reason: string }
  | { state: "ok"; words: string[] };

/** Read the private denylist. A missing file skips; an empty or unreadable one fails. */
export function loadDenylist(path: string, read: (p: string) => string | undefined): DenylistLoad {
  let raw: string | undefined;
  try {
    raw = read(path);
  } catch {
    return { state: "fail", reason: "the denylist file exists but cannot be read" };
  }
  if (raw === undefined) {
    return { state: "skip" };
  }
  const words = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (words.length === 0) {
    return { state: "fail", reason: "the denylist file is empty" };
  }
  return { state: "ok", words };
}
