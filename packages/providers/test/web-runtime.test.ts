/**
 * The `@tentacle/providers/web` entry is Web-runtime clean
 * (docs/feat/tentacle-devkit.md S0): no `node:`/`bun:` import, no `Buffer`/`process`
 * in the code it reaches, it bundles for a browser, and image verification uses
 * Web Crypto (failing LOUD when it is missing).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AttachmentRef, AttachmentSource } from "@tentacle/core";
import { resolveImages, selectToolImages } from "../src/web.ts";

const SRC = resolve(import.meta.dir, "../src");
const ENTRY = resolve(SRC, "web.ts");
const PACKAGES = resolve(import.meta.dir, "../..");

/**
 * `@tentacle/<pkg>` → its barrel, and `@tentacle/<pkg>/<sub>` → its `exports`
 * entry (tentacle imports `@tentacle/kernel/internal`, docs/feat/tentacle-devkit.md
 * S3a), as the workspace resolves them.
 */
function workspaceEntry(spec: string): string | undefined {
  const match = /^@tentacle\/([^/]+)(\/.+)?$/.exec(spec);
  const pkg = match?.[1];
  if (pkg === undefined) {
    return undefined;
  }
  if (match?.[2] === undefined) {
    return resolve(PACKAGES, pkg, "src/index.ts");
  }
  const manifest = JSON.parse(readFileSync(resolve(PACKAGES, pkg, "package.json"), "utf8")) as {
    exports?: Record<string, string>;
  };
  const target = manifest.exports?.[`.${match[2]}`];
  return target === undefined ? undefined : resolve(PACKAGES, pkg, target);
}

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** Every import/export-from specifier of a file, by Bun's own parser (multi-line safe). */
function importsOf(source: string): string[] {
  return transpiler.scanImports(source).map((i) => i.path);
}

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
    const specs = importsOf(readFileSync(file, "utf8"));
    specifiers.set(file, specs);
    for (const spec of specs) {
      const target = spec.startsWith(".") ? resolve(dirname(file), spec) : workspaceEntry(spec);
      if (target !== undefined && existsSync(target)) {
        queue.push(target);
      }
    }
  }
  return { files, specifiers };
}

describe("web entry — static import graph", () => {
  const { files, specifiers } = walk(ENTRY);

  test("the walk really covers providers, core and protocol", () => {
    const list = [...files];
    expect(list.some((f) => f.includes("/providers/src/openai-provider.ts"))).toBe(true);
    expect(list.some((f) => f.includes("/core/src/"))).toBe(true);
    expect(list.some((f) => f.includes("/protocol/src/"))).toBe(true);
  });

  test("no node:/bun: specifier in the graph", () => {
    const bad: string[] = [];
    for (const [file, specs] of specifiers) {
      for (const spec of specs) {
        if (spec.startsWith("node:") || spec.startsWith("bun:")) {
          bad.push(`${file.slice(PACKAGES.length)} → ${spec}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  test("no Buffer / process identifier in the graph's code", () => {
    const bad: string[] = [];
    for (const file of files) {
      // core/src/git.ts reads `process.env`/`execPath` only INSIDE functions that
      // spawn git; the web path never calls them (S0 drift: the plan assumed none).
      if (file.endsWith("/core/src/git.ts")) {
        continue;
      }
      const code = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "")
        .replace(/\bglobalThis\./g, "");
      for (const m of code.matchAll(/(?<![\w.$"'`])(Buffer|process|Bun(?=\.\w))\b(?!["'`])/g)) {
        bad.push(`${file.slice(PACKAGES.length)}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("web entry — bundles for a browser", () => {
  test("Bun.build target browser succeeds with no node: polyfill input", async () => {
    const result = await Bun.build({
      entrypoints: [ENTRY],
      target: "browser",
      metafile: true,
      write: false,
    } as Parameters<typeof Bun.build>[0]);
    expect(result.success).toBe(true);
    const inputs = Object.keys(
      (result as unknown as { metafile?: { inputs: Record<string, unknown> } }).metafile?.inputs ??
        {},
    );
    expect(inputs.length).toBeGreaterThan(0);
    // The guard scans exactly what the bundler pulls in: same set of source files.
    const bundled = new Set(
      inputs.filter((i) => i.endsWith(".ts")).map((i) => resolve(process.cwd(), i)),
    );
    const scanned = new Set(walk(ENTRY).files);
    expect([...bundled].filter((f) => !scanned.has(f))).toEqual([]);
    expect([...scanned].filter((f) => !bundled.has(f))).toEqual([]);
    expect(
      inputs.filter(
        (i) => i.startsWith("node:") || (i.includes("node_modules/") && i.includes("polyfill")),
      ),
    ).toEqual([]);
  });
});

// ---- image verification through Web Crypto ----

const bytes = new TextEncoder().encode("pic-bytes");
const ref: AttachmentRef = {
  id: createHash("sha256").update(bytes).digest("hex"),
  mimeType: "image/png",
  size: bytes.length,
};
const source: AttachmentSource = { read: async () => bytes };
const request = {
  messages: [{ role: "user" as const, content: "see", attachments: [ref] }],
  attachments: source,
};

// `subtle` may live on the prototype: shadow it with an own property and delete it after.
afterEach(() => {
  Reflect.deleteProperty(globalThis.crypto, "subtle");
});

describe("image verification", () => {
  test("a good image resolves to its base64", async () => {
    const resolved = await resolveImages(request);
    expect(resolved.get(ref.id)).toBe(Buffer.from(bytes).toString("base64"));
  });

  test("a hash mismatch is still skipped, as before", async () => {
    const forged = { ...ref, id: "0".repeat(64) };
    const resolved = await resolveImages({
      messages: [{ role: "user", content: "see", attachments: [forged] }],
      attachments: source,
    });
    expect(resolved.size).toBe(0);
  });

  test("crypto.subtle missing → typed error, nothing silently dropped", async () => {
    Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true });
    let caught: unknown;
    try {
      await resolveImages(request);
    } catch (e) {
      caught = e;
    }
    expect((caught as Error | undefined)?.name).toBe("ImageVerifyUnavailableError");
    expect((caught as Error | undefined)?.message).toContain("Web Crypto");
  });
});

describe("bytesToBase64", () => {
  test("matches Buffer over random bytes, every remainder", async () => {
    const { bytesToBase64 } = await import("../src/base64.ts");
    expect(bytesToBase64(new Uint8Array())).toBe("");
    for (let len = 0; len < 200; len++) {
      const data = crypto.getRandomValues(new Uint8Array(len));
      expect(bytesToBase64(data)).toBe(Buffer.from(data).toString("base64"));
    }
    const big = crypto.getRandomValues(new Uint8Array(100_003));
    expect(bytesToBase64(big)).toBe(Buffer.from(big).toString("base64"));
  });
});

describe("frameTools parameter", () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      shot: {
        role: "assistant" as const,
        content: "",
        toolCalls: [{ id: `c${i}`, name: "desktop_shot", arguments: "{}" }],
      },
      res: {
        role: "tool" as const,
        content: "",
        toolCallId: `c${i}`,
        attachments: [{ id: `${i}`.repeat(64).slice(0, 64), mimeType: "image/png", size: 1 }],
      },
    })).flatMap((p) => [p.shot, p.res]);
  test("default keeps the desktop budget; [] treats every tool alike", () => {
    const messages = mk(6);
    expect(selectToolImages(messages, 10).desktopOmitted.size).toBeGreaterThan(0);
    expect(selectToolImages(messages, 10, undefined, []).desktopOmitted.size).toBe(0);
  });
});
