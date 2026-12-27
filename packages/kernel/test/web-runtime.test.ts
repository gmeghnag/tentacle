/**
 * `@tentacle/kernel` is Web-runtime clean and standalone
 * (docs/feat/tentacle-devkit.md S1; the S0 guard re-pointed at the kernel):
 * its entry reaches only its own files (no `@tentacle/*`, no `node:`/`bun:`,
 * no Zod or any other package), no `Buffer`/`process`/`Bun.` in that code, and it
 * bundles for a browser from exactly those files. Both entries: the public
 * façade (`index.ts`) and tentacle's `internal.ts` (S3a).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../src");
const ENTRIES = [resolve(SRC, "index.ts"), resolve(SRC, "internal.ts")] as const;
const transpiler = new Bun.Transpiler({ loader: "ts" });

function walk(entry: string): { files: Set<string>; specifiers: Map<string, string[]> } {
  const files = new Set<string>();
  const specifiers = new Map<string, string[]>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || files.has(file)) {
      continue;
    }
    files.add(file);
    const specs = transpiler.scanImports(readFileSync(file, "utf8")).map((i) => i.path);
    specifiers.set(file, specs);
    for (const spec of specs) {
      const target = spec.startsWith(".") ? resolve(dirname(file), spec) : undefined;
      if (target !== undefined && existsSync(target)) {
        queue.push(target);
      }
    }
  }
  return { files, specifiers };
}

for (const ENTRY of ENTRIES) {
  describe(`kernel entry ${ENTRY.slice(SRC.length)} — static import graph`, () => {
    const { files, specifiers } = walk(ENTRY);

    test("the walk reaches both providers", () => {
      const list = [...files];
      expect(list.some((f) => f.endsWith("/kernel/src/providers/openai.ts"))).toBe(true);
      expect(list.some((f) => f.endsWith("/kernel/src/providers/anthropic.ts"))).toBe(true);
    });

    test("every specifier is a relative path inside the kernel (no package at all)", () => {
      const bad: string[] = [];
      for (const [file, specs] of specifiers) {
        for (const spec of specs) {
          const inside = spec.startsWith(".") && resolve(dirname(file), spec).startsWith(SRC);
          if (!inside) {
            bad.push(`${file.slice(SRC.length)} → ${spec}`);
          }
        }
      }
      expect(bad).toEqual([]);
    });

    test("every file's raw specifiers — type-only and import() included — stay inside the kernel", () => {
      // `scanImports` drops `import type` / `export type`: a type dependency on
      // `@tentacle/*` would type-check through the monorepo `paths` and still leave
      // the kernel's types unable to stand alone (S1 review finding 1).
      const allowed: Record<string, readonly string[]> = { "/zod.ts": ["zod/v4/core"] };
      const bad: string[] = [];
      for (const rel of readdirSync(SRC, { recursive: true }) as string[]) {
        if (!rel.endsWith(".ts")) {
          continue;
        }
        const file = resolve(SRC, rel);
        const code = readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "");
        for (const m of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)) {
          const spec = m[1] ?? "";
          const inside = spec.startsWith(".") && resolve(dirname(file), spec).startsWith(SRC);
          if (!inside && !(allowed[file.slice(SRC.length)] ?? []).includes(spec)) {
            bad.push(`${file.slice(SRC.length)} → ${spec}`);
          }
        }
      }
      expect(bad).toEqual([]);
    });

    test("no Buffer / process / Bun identifier in the graph's code", () => {
      const bad: string[] = [];
      for (const file of files) {
        const code = readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "")
          .replace(/\bglobalThis\./g, "");
        for (const m of code.matchAll(/(?<![\w.$"'`])(Buffer|process|Bun(?=\.\w))\b(?!["'`])/g)) {
          bad.push(`${file.slice(SRC.length)}: ${m[1]}`);
        }
      }
      expect(bad).toEqual([]);
    });
  });

  describe(`kernel entry ${ENTRY.slice(SRC.length)} — bundles for a browser`, () => {
    test("Bun.build target browser: exactly the scanned files, nothing from node_modules", async () => {
      const result = await Bun.build({
        entrypoints: [ENTRY],
        target: "browser",
        metafile: true,
        write: false,
      } as Parameters<typeof Bun.build>[0]);
      expect(result.success).toBe(true);
      const inputs = Object.keys(
        (result as unknown as { metafile?: { inputs: Record<string, unknown> } }).metafile
          ?.inputs ?? {},
      );
      expect(inputs.length).toBeGreaterThan(0);
      expect(inputs.filter((i) => i.startsWith("node:") || i.includes("node_modules/"))).toEqual(
        [],
      );
      const bundled = new Set(inputs.map((i) => resolve(process.cwd(), i)));
      const scanned = walk(ENTRY).files;
      expect([...bundled].filter((f) => !scanned.has(f))).toEqual([]);
      expect([...scanned].filter((f) => !bundled.has(f))).toEqual([]);
    });
  });
}
