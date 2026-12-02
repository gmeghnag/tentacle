/**
 * `tentacle config docs [key|providers]` (docs/feat/model-providers-s3b.md S3-D):
 * what `explain` prints, before `loadConfig`, so it works on a broken file.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS_PAGE, topLevelKeys } from "@tentacle/config";
import { main } from "../src/index.ts";

const saved: Record<string, string | undefined> = {};
let dir = "";

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

async function cli(args: readonly string[], file = "{ this is not json") {
  dir = await mkdtemp(join(tmpdir(), "tentacle-config-docs-"));
  const cfg = join(dir, "cfg");
  await mkdir(cfg, { recursive: true });
  await writeFile(join(cfg, "config.jsonc"), file);
  for (const key of ["TENTACLE_CONFIG_DIR", "HOME"]) {
    if (!(key in saved)) saved[key] = process.env[key];
  }
  process.env.TENTACLE_CONFIG_DIR = cfg;
  process.env.HOME = join(dir, "home");
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    terminal: { stdin: false, stdout: false },
    columns: 100,
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("config docs", () => {
  test("works on a BROKEN config file, and prints the top-level keys", async () => {
    const result = await cli(["config", "docs"]);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    for (const key of topLevelKeys().slice(0, 3)) expect(result.out).toContain(key);
  });

  test("a key prints what explain prints", async () => {
    const docs = await cli(["config", "docs", "model"]);
    const explain = await cli(["explain", "model"]);
    expect(docs.code).toBe(0);
    expect(docs.out).toBe(explain.out);
  });

  test("providers prints the page FIRST, then the key's own docs", async () => {
    const result = await cli(["config", "docs", "providers"]);
    const explain = await cli(["explain", "providers"]);
    expect(result.code).toBe(0);
    expect(result.out.startsWith(PROVIDERS_PAGE)).toBe(true);
    expect(result.out.endsWith(explain.out)).toBe(true);
    for (const port of ["11434", "8080", "1234", "8000", "30000"]) {
      expect(PROVIDERS_PAGE).toContain(port);
    }
    expect(PROVIDERS_PAGE).toContain("one request at a");
  });

  test("--json prints explain's JSON plus the page; it parses", async () => {
    const result = await cli(["config", "docs", "providers", "--json"]);
    const explain = JSON.parse((await cli(["explain", "providers", "--json"])).out) as object;
    const parsed = JSON.parse(result.out) as { page?: string };
    expect(parsed.page).toBe(PROVIDERS_PAGE);
    const { page: _page, ...rest } = parsed;
    expect(rest).toEqual(explain);
  });

  test("an unknown key is an error; --profile, --yes and --set are refused", async () => {
    expect((await cli(["config", "docs", "nope.nothing"])).code).toBe(1);
    for (const flag of [["--profile", "x"], ["--yes"], ["--set"]]) {
      const result = await cli(["config", "docs", "model", ...flag]);
      expect(result.code).toBe(1);
    }
  });

  test("a sentence is not a prompt hint for docs", async () => {
    const result = await cli(["config", "docs", "model", "extra"]);
    expect(result.code).toBe(1);
    expect(result.err).not.toContain("to send this as a prompt");
  });
});
