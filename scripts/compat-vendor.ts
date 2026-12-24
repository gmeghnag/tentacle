/**
 * `bun scripts/compat-vendor.ts <tag> [--out <dir>]` — a frozen snapshot of the
 * CLIENT code a released tentacle shipped, for the N-1 journey
 * (docs/feat/protocol-n-minus-1.md, J1 rev 3): the daemon is tested against the
 * deployed phone code itself, not against our reading of it.
 *
 * It copies, from `git show <tag>:<path>`, the transitive closure of the entry
 * files below — only what is needed at RUN time — into
 * `packages/daemon/test/compat/<tag>/`, keeping each file's repo path. The one
 * rewrite is the import lines: a type-only import (or specifier) is dropped (the
 * snapshot is never typechecked, so its types need no target), and a
 * `@tentacle/<pkg>` import is pointed at the vendored file that DECLARES each
 * imported name (never at the package index, which would drag in the whole
 * package, React Native included). Every other byte is the tag's. A
 * `MANIFEST.json` records the tag, its commit and a sha256 per written file; a
 * gate test re-hashes the folder against it, so the snapshot is never edited by
 * hand. Pruned with the compat steps when `MIN_PROTOCOL_VERSION` rises.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

/** The client modules J1 drives (the 0.16 phone's auto-accept + ask path). */
export const ENTRIES: readonly string[] = [
  "packages/client/src/remote-client.ts",
  "packages/client/src/auto-accept-link.ts",
  "packages/client/src/permission-router.ts",
  "packages/client/src/version-mismatch.ts",
  "apps/mobile/src/permission-sheet.ts",
  "apps/mobile/src/session-info-controller.ts",
  // The 0.16 schemas J1 parses every received frame with.
  "packages/protocol/src/methods.ts",
  "packages/protocol/src/updates.ts",
  "packages/protocol/src/version.ts",
];

export interface ManifestFile {
  readonly path: string;
  readonly sha256: string;
}
export interface Manifest {
  readonly tag: string;
  readonly commit: string;
  readonly entries: readonly string[];
  readonly files: readonly ManifestFile[];
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A read of the tag's tree: `path → text`, or undefined when absent. */
export type TreeRead = (path: string) => string | undefined;

/** One top-level import/export-from statement of a module. */
interface ImportStmt {
  readonly start: number;
  readonly end: number;
  readonly kind: "import" | "export";
  readonly typeOnly: boolean;
  /** The clause between the keyword and `from`; `undefined` for a side-effect import. */
  readonly clause: string | undefined;
  readonly spec: string;
}

const STMT = /^(import|export)\s+(type\s+)?(?:([\s\S]*?)\s+from\s+)?"([^"\n]+)";?[ \t]*$/gm;

export function importsOf(src: string): ImportStmt[] {
  const out: ImportStmt[] = [];
  for (const m of src.matchAll(STMT)) {
    const kind = m[1] as "import" | "export";
    const clause = m[3];
    // `export const x = "a";` style lines never match (no `from`), but a bare
    // `export "x"` is not TS: only an `import "x"` side-effect has no clause.
    if (kind === "export" && clause === undefined) continue;
    out.push({
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
      kind,
      typeOnly: m[2] !== undefined,
      clause,
      spec: m[4] ?? "",
    });
  }
  return out;
}

interface Specifier {
  readonly imported: string;
  readonly local: string;
  readonly type: boolean;
}

/** `{ a, type B, c as d }` → its specifiers; undefined for a default/namespace clause. */
export function namedSpecifiers(clause: string): Specifier[] | undefined {
  const t = clause.trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return undefined;
  return t
    .slice(1, -1)
    .split(",")
    .map((s) => s.replace(/\/\/.*$/gm, "").trim())
    .filter((s) => s.length > 0)
    .map((s) => {
      const type = s.startsWith("type ");
      const body = type ? s.slice(5).trim() : s;
      const [imported, local] = body.split(/\s+as\s+/);
      return { imported: imported ?? body, local: local ?? imported ?? body, type };
    });
}

/** Names a module itself declares as VALUE exports (types are erased, never needed). */
export function declaredValues(src: string): Set<string> {
  const names = new Set<string>();
  const decl =
    /^export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:const\s+enum|const|let|var|function\*?|class|enum)\s+([A-Za-z0-9_$]+)/gm;
  for (const m of src.matchAll(decl)) if (m[1]) names.add(m[1]);
  // `export { a, b as c };` (local re-export, no `from`)
  for (const m of src.matchAll(/^export\s+\{([^}]*)\}\s*;?\s*$/gm)) {
    for (const s of namedSpecifiers(`{${m[1] ?? ""}}`) ?? []) if (!s.type) names.add(s.local);
  }
  return names;
}

function pkgEntry(read: TreeRead, spec: string): string {
  const [, pkg, ...rest] = spec.split("/");
  const json = read(`packages/${pkg}/package.json`);
  if (json === undefined) throw new Error(`no package for ${spec}`);
  const exportsMap = (JSON.parse(json) as { exports?: Record<string, string> }).exports ?? {
    ".": "./src/index.ts",
  };
  const key = rest.length > 0 ? `./${rest.join("/")}` : ".";
  const target = exportsMap[key];
  if (target === undefined) throw new Error(`no export ${key} in ${spec}`);
  return normalize(join(`packages/${pkg}`, target));
}

/**
 * Which file DECLARES value `name`, starting at module `file` and following its
 * `export … from` re-exports (the package index's shape).
 */
export function declarer(
  read: TreeRead,
  file: string,
  name: string,
  seen = new Set<string>(),
): string | undefined {
  if (seen.has(file)) return undefined;
  seen.add(file);
  const src = read(file);
  if (src === undefined) return undefined;
  if (declaredValues(src).has(name)) return file;
  for (const stmt of importsOf(src)) {
    const local = stmt.spec.startsWith(".");
    if (
      stmt.kind !== "export" ||
      stmt.typeOnly ||
      (!local && !stmt.spec.startsWith("@tentacle/"))
    ) {
      continue;
    }
    const target = local ? normalize(join(dirname(file), stmt.spec)) : pkgEntry(read, stmt.spec);
    const clause = stmt.clause?.trim() ?? "";
    if (clause === "*") {
      const found = declarer(read, target, name, seen);
      if (found) return found;
      continue;
    }
    for (const s of namedSpecifiers(clause) ?? []) {
      if (!s.type && s.local === name) return declarer(read, target, s.imported, seen) ?? target;
    }
  }
  return undefined;
}

const relSpec = (from: string, to: string): string => {
  const r = relative(dirname(from), to);
  return r.startsWith(".") ? r : `./${r}`;
};

/** Rewrite one module's import lines; returns the new text and the files it now needs. */
export function rewriteModule(
  read: TreeRead,
  file: string,
  src: string,
): { text: string; needs: string[] } {
  const needs: string[] = [];
  let out = "";
  let at = 0;
  for (const stmt of importsOf(src)) {
    out += src.slice(at, stmt.start);
    at = stmt.end;
    const original = src.slice(stmt.start, stmt.end);
    if (stmt.typeOnly) {
      out += "// [compat-vendor] type-only import dropped";
      continue;
    }
    const isLocal = stmt.spec.startsWith(".");
    const isWorkspace = stmt.spec.startsWith("@tentacle/");
    if (!isLocal && !isWorkspace) {
      out += original; // node:*, zod, … resolved by the runtime as before
      continue;
    }
    const specs = stmt.clause === undefined ? undefined : namedSpecifiers(stmt.clause);
    if (specs !== undefined) {
      const values = specs.filter((s) => !s.type);
      if (values.length === 0) {
        out += "// [compat-vendor] type-only import dropped";
        continue;
      }
      if (isLocal) {
        const target = normalize(join(dirname(file), stmt.spec));
        needs.push(target);
        const list = values.map((s) =>
          s.imported === s.local ? s.imported : `${s.imported} as ${s.local}`,
        );
        out += `${stmt.kind} { ${list.join(", ")} } from "${stmt.spec}";`;
        continue;
      }
      // `@tentacle/<pkg>`: one import per declaring file.
      const entry = pkgEntry(read, stmt.spec);
      const byFile = new Map<string, Specifier[]>();
      for (const s of values) {
        const where = declarer(read, entry, s.imported);
        if (where === undefined)
          throw new Error(`${file}: ${s.imported} not found in ${stmt.spec}`);
        byFile.set(where, [...(byFile.get(where) ?? []), s]);
      }
      const lines: string[] = [];
      for (const [where, list] of byFile) {
        needs.push(where);
        const names = list.map((s) =>
          s.imported === s.local ? s.imported : `${s.imported} as ${s.local}`,
        );
        lines.push(`${stmt.kind} { ${names.join(", ")} } from "${relSpec(file, where)}";`);
      }
      out += lines.join("\n");
      continue;
    }
    // A namespace / default / side-effect import or `export *`: the whole target.
    const target = isLocal ? normalize(join(dirname(file), stmt.spec)) : pkgEntry(read, stmt.spec);
    needs.push(target);
    out += original.replace(`"${stmt.spec}"`, `"${isLocal ? stmt.spec : relSpec(file, target)}"`);
  }
  out += src.slice(at);
  return { text: out, needs };
}

/** The whole snapshot: `path → rewritten text`, entries and their run-time closure. */
export function vendor(read: TreeRead, entries: readonly string[]): Map<string, string> {
  const done = new Map<string, string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || done.has(file)) continue;
    const src = read(file);
    if (src === undefined) throw new Error(`missing at the tag: ${file}`);
    const { text, needs } = rewriteModule(read, file, src);
    done.set(file, text);
    queue.push(...needs);
  }
  return done;
}

export const BANNER = (tag: string) =>
  `// GENERATED by scripts/compat-vendor.ts from ${tag} — do not edit (MANIFEST.json pins every byte).\n`;

function main(argv: readonly string[]): void {
  const tag = argv[0];
  if (tag === undefined) {
    console.error("usage: bun scripts/compat-vendor.ts <tag> [--out <dir>]");
    process.exit(2);
  }
  const outIx = argv.indexOf("--out");
  const root = join(import.meta.dir, "..");
  const out = outIx >= 0 ? (argv[outIx + 1] ?? "") : join(root, "packages/daemon/test/compat", tag);
  const cache = new Map<string, string | undefined>();
  const read: TreeRead = (path) => {
    if (!cache.has(path)) {
      try {
        cache.set(
          path,
          execFileSync("git", ["show", `${tag}:${path}`], {
            cwd: root,
            encoding: "utf8",
            maxBuffer: 1 << 26,
            stdio: ["ignore", "pipe", "ignore"],
          }),
        );
      } catch {
        cache.set(path, undefined);
      }
    }
    return cache.get(path);
  };
  const commit = execFileSync("git", ["rev-list", "-n", "1", tag], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const files = vendor(read, ENTRIES);
  rmSync(out, { recursive: true, force: true });
  const manifest: ManifestFile[] = [];
  for (const [path, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const body = BANNER(tag) + text;
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), body);
    manifest.push({ path, sha256: sha256(body) });
  }
  const m: Manifest = { tag, commit, entries: ENTRIES, files: manifest };
  writeFileSync(join(out, "MANIFEST.json"), `${JSON.stringify(m, null, 2)}\n`);
  console.log(
    `${manifest.length} files from ${tag} (${commit.slice(0, 9)}) → ${relative(root, out)}`,
  );
}

if (import.meta.main) main(process.argv.slice(2));
