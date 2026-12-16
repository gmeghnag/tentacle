import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Exec } from "./sandbox.ts";
import { assertInside } from "./sandbox.ts";
import type { AskRecord, CheckSpec, Snapshot } from "./types.ts";

/** Named read-only `osascript` probes the checkers use. */
export const OSA_SCRIPTS: Readonly<Record<string, readonly string[]>> = {
  "keynote-size": [
    "-e",
    'tell application "Keynote" to return ((width of front document) as text) & " " & ((height of front document) as text)',
  ],
  "pages-tables": [
    "-e",
    'tell application "Pages" to return (count of tables of front document) as text',
  ],
  "notes-bench": [
    "-e",
    'tell application "Notes" to return body of (first note whose name is "Bench")',
  ],
};

const JXA_ROTATION =
  'ObjC.import("PDFKit"); function run(argv) { var d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0])); return String(d.pageAtIndex(0).rotation); }';

function leaves(spec: CheckSpec): CheckSpec[] {
  return spec.kind === "all" ? spec.of.flatMap(leaves) : [spec];
}

function listTree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(root, full));
    }
  };
  walk(root);
  return out.sort();
}

/**
 * Reads only what `spec` needs (nothing outside the sandbox but preference
 * values and the clipboard). A read that fails is `null`, never a throw.
 */
export async function gatherSnapshot(opts: {
  readonly spec: CheckSpec;
  readonly sandbox: string;
  readonly dir: string;
  readonly exec: Exec;
  readonly sendClicks: number | null;
  readonly asks: readonly AskRecord[];
}): Promise<Snapshot> {
  const files: Record<string, string | null> = {};
  const trees: Record<string, readonly string[] | null> = {};
  const defaults: Record<string, string | null> = {};
  const osa: Record<string, string | null> = {};
  const pdfRotations: Record<string, number | null> = {};
  let clipboard: string | null = null;
  for (const leaf of leaves(opts.spec)) {
    try {
      if (leaf.kind === "file") {
        const path = assertInside(opts.sandbox, join(opts.dir, leaf.path));
        files[leaf.path] = existsSync(path) ? readSafe(path) : null;
      } else if (leaf.kind === "tree") {
        const root = assertInside(opts.sandbox, join(opts.dir, leaf.root));
        trees[leaf.root] = existsSync(root) ? listTree(root) : null;
      } else if (leaf.kind === "defaults") {
        const r = await opts.exec(["defaults", "read", leaf.domain, leaf.key]);
        defaults[`${leaf.domain}:${leaf.key}`] = r.code === 0 ? r.out.trim() : null;
      } else if (leaf.kind === "clipboard") {
        clipboard = (await opts.exec(["pbpaste"])).out;
      } else if (leaf.kind === "osa") {
        const script = OSA_SCRIPTS[leaf.id];
        const r = script === undefined ? null : await opts.exec(["osascript", ...script]);
        osa[leaf.id] = r !== null && r.code === 0 ? r.out.trim() : null;
      } else if (leaf.kind === "pdf-rotation") {
        const path = assertInside(opts.sandbox, join(opts.dir, leaf.path));
        const r = await opts.exec(["osascript", "-l", "JavaScript", "-e", JXA_ROTATION, path]);
        const n = Number(r.out.trim());
        pdfRotations[leaf.path] = r.code === 0 && Number.isFinite(n) ? n : null;
      }
    } catch {
      // an unreadable value stays absent: the checker fails with a reason
    }
  }
  return {
    files,
    trees,
    defaults,
    clipboard,
    osa,
    pdfRotations,
    sendClicks: opts.sendClicks,
    asks: opts.asks,
  };
}

function readSafe(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
