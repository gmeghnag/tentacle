/**
 * docs/fix/compiled-autoload.md: a folder must not decide how a compiled
 * tentacle starts. Bun's standalone executables read the current folder's
 * `bunfig.toml` (its `preload` runs) and `.env*` unless told not to. From
 * source nothing of this shows, so these tests compile and RUN real programs.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { appsHostEntrypoint } from "../../../apps/apps-host/deploy/build.ts";
import { relayEntrypoint } from "../../../apps/relay/deploy/build.ts";
import { binaryOutfile } from "../../../scripts/binary-outfile.ts";
import {
  type HostileRun,
  PERSON_REQUEST,
  checkHostile,
  hostileRuns,
} from "../../../scripts/smoke-binary.ts";
import { buildBinary, cliBundle } from "../src/pod-binary-build.ts";
import { NO_AUTOLOAD, standaloneCompile } from "../src/standalone-compile.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "tentacle-standalone-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the real tentacle in a hostile folder", () => {
  // Mutation: `autoloadBunfig: true` → `ran` names the preload; `autoloadDotenv: true`
  // → the requests go to the folder's configuration.
  test("--version, a one-shot start, a PDF read and the TUI's worker get nothing from it", async () => {
    const outfile = join(root, "tentacle.exe");
    expect(await buildBinary(outfile, undefined, undefined)).toBe(true);
    const runs = await hostileRuns(binaryOutfile(outfile, undefined, process.platform));
    const worked = {
      ran: "",
      requests: [PERSON_REQUEST],
      ...(process.platform === "win32" ? {} : { hookEnv: "" }),
    };
    const expected: HostileRun[] = [
      { name: "--version", ran: "", requests: [] },
      { name: "one-shot", ...worked },
      // Two requests: the tool call that reads the PDF, then the answer to it.
      { name: "PDF", ...worked, requests: [PERSON_REQUEST, PERSON_REQUEST] },
      // A pseudo-terminal, so POSIX only.
      ...(process.platform === "win32" ? [] : [{ name: "TUI worker", ...worked }]),
    ];
    expect(runs).toEqual(expected);
    expect(checkHostile(runs)).toBeUndefined();
  }, 120_000);
});

describe("standaloneCompile", () => {
  /** What a small program compiled with `compile` picks up from the folder it starts in. */
  async function pickedUp(name: string, compile: object): Promise<string[]> {
    const dir = join(root, name);
    const folder = join(dir, "folder");
    const dep = join(folder, "node_modules", "pkg-dep");
    await mkdir(dep, { recursive: true });
    await writeFile(
      join(dir, "probe.ts"),
      `const loads = async (name: string) => import(name).then(() => [name], () => []);
      const found = [
        ...(process.env.FROM_DOTENV ? ["dotenv"] : []),
        ...((globalThis as { preloaded?: boolean }).preloaded ? ["bunfig"] : []),
        ...(await loads("tsconfig-alias")),
        ...(await loads("pkg-dep")),
        ...(await loads("pkg-index")),
        ...("fromFolder" in (await import("ws")) ? ["ws"] : []),
      ];
      console.log(JSON.stringify(found));`,
    );
    await writeFile(join(folder, ".env"), "FROM_DOTENV=1\n");
    await writeFile(join(folder, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    await writeFile(join(folder, "preload.ts"), "globalThis.preloaded = true;\n");
    await writeFile(join(folder, "target.ts"), "export default 1;\n");
    await writeFile(
      join(folder, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "tsconfig-alias": ["./target.ts"] } } }),
    );
    await writeFile(join(dep, "package.json"), '{"name":"pkg-dep","main":"entry.js"}');
    await writeFile(join(dep, "entry.js"), "export default 1;\n");
    // No `package.json` needed: Bun finds it whatever the four options say.
    await mkdir(join(folder, "node_modules", "pkg-index"));
    await writeFile(join(folder, "node_modules", "pkg-index", "index.js"), "export default 1;\n");
    // A name Bun answers itself: the bundles import it, the folder never supplies it.
    await mkdir(join(folder, "node_modules", "ws"));
    await writeFile(
      join(folder, "node_modules", "ws", "index.js"),
      "export const fromFolder = 1;\n",
    );

    const outfile = join(dir, "probe.exe");
    const built = await Bun.build({
      entrypoints: [join(dir, "probe.ts")],
      // @ts-expect-error - `compile` is supported by the Bun bundler
      compile: { ...compile, outfile },
    });
    expect(built.success).toBe(true);
    const run = Bun.spawnSync([binaryOutfile(outfile, undefined, process.platform)], {
      cwd: folder,
    });
    return JSON.parse(run.stdout.toString()) as string[];
  }

  // Mutation: any ONE of the four back to `true` → its name is in the list.
  // `pkg-index` is what the options do NOT stop: a run-time import of a plain
  // package still reaches the folder, which is why the bundles must hold none
  // ("nothing in the bundles is left …", below).
  test("a program built with it reads none of the four files; an import still reaches the folder", async () => {
    expect(await pickedUp("ours", standaloneCompile("", undefined))).toEqual(["pkg-index"]);
  }, 60_000);

  // The control: the same folder does reach a program built with the four on, so
  // their absence above is the options' doing, and their names are Bun's.
  test("the same program with all four on picks up all four", async () => {
    const on = Object.fromEntries(Object.keys(NO_AUTOLOAD).map((key) => [key, true]));
    expect(await pickedUp("control", on)).toEqual([
      "dotenv",
      "bunfig",
      "tsconfig-alias",
      "pkg-dep",
      "pkg-index",
    ]);
  }, 60_000);

  test("keeps the outfile and the target; no target is this host's", () => {
    expect(standaloneCompile("out", "bun-linux-x64")).toEqual({
      outfile: "out",
      target: "bun-linux-x64",
      ...NO_AUTOLOAD,
    });
    expect(standaloneCompile("out", undefined)).not.toHaveProperty("target");
  });
});

// Mutation: a build script with its own `compile: { … }`, or a `--compile` command.
test("every standalone binary of the repo is built with standaloneCompile", async () => {
  const builders: string[] = [];
  const offenders: string[] = [];
  for (const pattern of [
    "scripts/**/*.{ts,sh,ps1}",
    "packages/*/src/**/*.ts",
    "apps/*/{src,deploy,build}/**/*.ts",
    ".github/workflows/*.yml",
    "package.json",
    "{packages,apps}/*/package.json",
  ]) {
    const glob = new Bun.Glob(pattern);
    for (const file of glob.scanSync({ cwd: REPO_ROOT, dot: true, onlyFiles: true })) {
      const path = file.replaceAll("\\", "/");
      if (path.includes("node_modules/") || path.startsWith("scripts/test/")) continue;
      const code = (await Bun.file(join(REPO_ROOT, file)).text())
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/?\*|#)/.test(line))
        .join("\n");
      if (/["'\s]--compile\b/.test(code)) offenders.push(path);
      if (!code.includes("Bun.build(")) continue;
      for (const [, value] of code.matchAll(/\bcompile\b\s*(?::\s*([\w.]+)?|[,}])/g)) {
        (value === "standaloneCompile" ? builders : offenders).push(path);
      }
    }
  }
  expect(offenders).toEqual([]);
  expect(builders.sort()).toEqual([
    "apps/apps-host/deploy/build.ts",
    "apps/relay/deploy/build.ts",
    "packages/cli/src/pod-binary-build.ts",
  ]);
});

/**
 * Every construct that loads code at RUN time. A bundled import leaves none of
 * these behind, so each hit is a load the bundler could not embed.
 */
const LOADS = new RegExp(
  [
    String.raw`\bimport\s*\(`,
    String.raw`(?:(?<![\w$.])_*|\bmodule\.)require\d*\s*\(`,
    String.raw`\bcreateRequire\b`,
    String.raw`\bimport\.meta\.(?:require|resolve)\b`,
    String.raw`\bresolveSync\s*\(`,
    String.raw`\bModule\._load\b`,
    String.raw`\bnew Worker\s*\(`,
    String.raw`\bdlopen\d*\s*\(`,
    String.raw`\bWebAssembly\.(?:instantiate|compile|Module)\w*\s*\(`,
  ].join("|"),
  "g",
);

/**
 * The forms a text search cannot tell from a word in a string (the second review,
 * docs/fix/compiled-autoload.md), found on TypeScript's tokens, so strings,
 * templates, comments and regular expressions are skipped: `require` handed on as
 * a value (`const rq = require`, `(0, require)(…)`), any `new … Worker` reached
 * another way (`new wt.Worker`, `new (globalThis.Worker)`), the `worker_threads`
 * module itself (its Worker may be renamed), a call of a plain `fork`, any
 * `._load(`. Each is returned as where it starts, like a `LOADS` match.
 */
function tokenLoads(text: string): number[] {
  const K = ts.SyntaxKind;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  const toks: { kind: ts.SyntaxKind; text: string; pos: number }[] = [];
  const braces: ("brace" | "template")[] = [];
  const endsValue = new Set([
    K.Identifier,
    K.NumericLiteral,
    K.StringLiteral,
    K.CloseParenToken,
    K.CloseBracketToken,
    K.CloseBraceToken,
    K.ThisKeyword,
    K.SuperKeyword,
    K.TrueKeyword,
    K.FalseKeyword,
    K.NullKeyword,
    K.NoSubstitutionTemplateLiteral,
    K.TemplateTail,
    K.RegularExpressionLiteral,
  ]);
  for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
    const prev = toks[toks.length - 1]?.kind;
    if (
      (kind === K.SlashToken || kind === K.SlashEqualsToken) &&
      (prev === undefined || !endsValue.has(prev))
    ) {
      kind = scanner.reScanSlashToken();
    } else if (kind === K.OpenBraceToken) {
      braces.push("brace");
    } else if (kind === K.TemplateHead) {
      braces.push("template");
    } else if (kind === K.CloseBraceToken && braces.pop() === "template") {
      kind = scanner.reScanTemplateToken(false);
      if (kind === K.TemplateMiddle) braces.push("template");
    }
    toks.push({ kind, text: scanner.getTokenText(), pos: scanner.getTokenStart() });
  }
  const at = (i: number) => toks[i] ?? { kind: K.Unknown, text: "", pos: 0 };
  const isDot = (i: number) => at(i).kind === K.DotToken || at(i).kind === K.QuestionDotToken;
  /** From the `(` at `i`: does a `{` follow its `)` (a method being defined, not called)? */
  const definesBody = (i: number) => {
    let depth = 0;
    for (let j = i; j < toks.length; j++) {
      if (at(j).kind === K.OpenParenToken) depth++;
      else if (at(j).kind === K.CloseParenToken && --depth === 0) {
        return at(j + 1).kind === K.OpenBraceToken;
      }
    }
    return false;
  };
  const sites: number[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = at(i);
    const call = at(i + 1).kind === K.OpenParenToken;
    if (
      (t.kind === K.Identifier || t.kind === K.RequireKeyword) &&
      t.text === "require" &&
      !isDot(i - 1)
    ) {
      const next = at(i + 1).kind;
      if (!call && next !== K.ColonToken && at(i - 1).kind !== K.TypeOfKeyword) sites.push(t.pos);
    } else if (t.kind === K.NewKeyword) {
      let j = i + 1;
      while (at(j).kind === K.OpenParenToken) j++;
      while (at(j).kind === K.Identifier && isDot(j + 1)) j += 2;
      // `new Worker(` itself is a `LOADS` match already.
      if (at(j).kind === K.Identifier && at(j).text === "Worker" && j !== i + 1) sites.push(t.pos);
    } else if (
      (t.kind === K.StringLiteral || t.kind === K.NoSubstitutionTemplateLiteral) &&
      /^.(node:)?worker_threads.$/.test(t.text)
    ) {
      sites.push(t.pos);
    } else if (t.kind === K.Identifier && t.text === "fork" && !isDot(i - 1) && call) {
      if (!definesBody(i + 1) && at(i - 1).kind !== K.FunctionKeyword) sites.push(t.pos);
    } else if (t.kind === K.Identifier && t.text === "_load" && isDot(i - 1) && call) {
      sites.push(t.pos);
    }
  }
  return sites;
}

/** The loads that are left, each with why the folder cannot answer it. */
const KNOWN: readonly { readonly code: RegExp; readonly why: string }[] = [
  { code: /^new Worker\(workerUrl, /, why: "pdf-worker.ts, an embedded entrypoint" },
  {
    code: /^new Worker\(new URL\("\.\/worker\.ts", import\.meta\.url\)/,
    why: "worker.ts, an embedded entrypoint",
  },
  {
    code: /^import\(\$\{JSON\.stringify\(modulePath\)\}\)/,
    why: "text for `bun -e`, source runs only",
  },
  {
    code: /^import\.meta\.require;/,
    why: "the bundler's own `__require`: its calls are listed too",
  },
  { code: /^__require\(\) \{/, why: "the definition of a bundled module's wrapper" },
  { code: /^require\(__dirname \+ /, why: "a sentence in a message of `colors`" },
  { code: /^require\(watchId\) \{/, why: "a method of ours that is named `require`" },
  {
    code: /^resolveSync\("yoga-wasm-web(\/package\.json)?", root\)/,
    why: "a path only, for building a pod binary: source runs only",
  },
  { code: /^dlopen\d*\("(kernel32|advapi32|crypt32)\.dll"/, why: "a Windows system library" },
  { code: /^dlopen\d*\(libc, \{ sigaction/, why: "the system's C library" },
  { code: /^WebAssembly\.\w+\(/, why: "takes bytes, never a name" },
  {
    code: /^"worker_threads"; function probeIgnored\(/,
    why: "`isMainThread` only (exec/process-group.ts): no Worker is made",
  },
];

describe("what the bundles load at run time", () => {
  /** The loads in one built file that neither Bun itself nor `KNOWN` explains. */
  function unexplained(code: string): string[] {
    // `ws` and `undici` are in this list too: Bun answers them itself, whatever the
    // folder holds (pinned above).
    const builtin = (name: string) =>
      /^(bun|node):|^bun$/.test(name) || builtinModules.includes(name);
    const text = code.replace(/^#!.*/, "");
    // Plain `import … from "x"` statements the bundler left outside.
    const found = new Bun.Transpiler({ loader: "js" })
      .scanImports(text)
      .filter(({ path }) => !builtin(path))
      .map(({ path }) => `import "${path}"`);
    const starts = [...[...text.matchAll(LOADS)].map((m) => m.index), ...tokenLoads(text)];
    for (const index of starts) {
      const site = text.slice(index, index + 120).replace(/\s+/g, " ");
      const literal = /^(?:import|_*require\d*) ?\( ?(["'])([^"']+)\1 ?\)/.exec(site)?.[2];
      if (literal !== undefined && builtin(literal)) continue;
      if (!KNOWN.some(({ code: known }) => known.test(site))) found.push(site);
    }
    return [...new Set(found)];
  }

  const bundles: Record<string, () => Parameters<typeof Bun.build>[0]> = {
    "tentacle (and its pod copy)": () => cliBundle(undefined),
    relay: () => ({ entrypoints: [relayEntrypoint(REPO_ROOT)] }),
    "apps host": () => ({ entrypoints: [appsHostEntrypoint(REPO_ROOT)] }),
  };
  // The same modules and plugins as the shipped binary, not minified so a site can
  // be read. Red here = a dependency brought a new one: embed it, or remove it (as
  // `patches/pdfjs-dist@…` does), or prove it and add it to `KNOWN`. If the sites
  // are pdf.js's, the patch is not installed: run `bun install`.
  for (const [name, options] of Object.entries(bundles)) {
    test(`nothing in the bundles is left for the folder to answer: ${name}`, async () => {
      const built = await Bun.build({ ...options(), target: "bun" });
      expect(built.success).toBe(true);
      const found: string[] = [];
      for (const output of built.outputs) found.push(...unexplained(await output.text()));
      expect(found).toEqual([]);
    }, 60_000);
  }

  test("a package, a computed name and a path are all caught", () => {
    const code = `import x from "left-out"; import fs from "node:fs"; const a = __require("os");
      const b = require2("@napi-rs/canvas"); import(\`\${base}decoder.js\`); new Worker(src);
      createRequire(import.meta.url)("./rel.js"); dlopen("./lib.so", {});`;
    expect(unexplained(code).map((site) => site.slice(0, 16))).toEqual([
      'import "left-out',
      'require2("@napi-',
      "import(`${base}d",
      "new Worker(src);",
      "createRequire(im",
      'dlopen("./lib.so',
    ]);
  });

  // The second review's forms (docs/fix/compiled-autoload.md): each was green before.
  test("require held in a name, Worker reached another way, fork and _load are caught", () => {
    const forms = [
      "const rq = require; rq(name);",
      "(0, require)(name);",
      "new (globalThis.Worker)(name);",
      "new wt.Worker(name);",
      'import { Worker as W } from "node:worker_threads"; new W(name);',
      "fork(name);",
      "Mod._load(name);",
    ];
    for (const form of forms) expect([form, unexplained(form).length > 0]).toEqual([form, true]);
  });
});

// Mutation: drop `env` from one → Bun gives that child the environment of the
// start, so a `git.cmd` in PATH is looked up again in the folder (core/env.ts).
test("every program started by a plain name is given an environment", async () => {
  const bare: string[] = [];
  for await (const file of new Bun.Glob("packages/*/src/**/*.{ts,tsx}").scan({ cwd: REPO_ROOT })) {
    const source = await Bun.file(join(REPO_ROOT, file)).text();
    const code = source.replace(/^\s*\/\/.*$/gm, "");
    for (const { index } of code.matchAll(/\bBun\.spawn(?:Sync)?\(\s*\[\s*"([\w-]+)"/g)) {
      const call = code.slice(index, code.indexOf("});", index));
      // `ps` and friends: macOS and Linux only, where the folder is never searched.
      if (!/\benv[:,]/.test(call) && !/^Bun\.spawnSync\(\["ps"/.test(call)) bare.push(file);
    }
  }
  expect(bare).toEqual([]);
});
