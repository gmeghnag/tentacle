import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

/** Piped stdin and stdout, whatever terminal runs the suite (CliIO.terminal). */
const NO_TERMINAL = { stdin: false, stdout: false };

let dir: string;
let configDir: string;
const savedConfigDir = process.env.TENTACLE_CONFIG_DIR;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tentacle-explain-"));
  configDir = join(dir, "cfg");
  mkdirSync(configDir, { recursive: true });
  // A deliberately BROKEN config: `explain` must never read it.
  writeFileSync(join(configDir, "config.jsonc"), '{ "model": { "provider": }\n');
  process.env.TENTACLE_CONFIG_DIR = configDir;
});

afterEach(() => {
  const key = "TENTACLE_CONFIG_DIR";
  if (savedConfigDir === undefined) delete process.env[key];
  else process.env.TENTACLE_CONFIG_DIR = savedConfigDir;
});

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function run(args: string[], io: { columns?: number } = {}): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", "explain", ...args], {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    terminal: NO_TERMINAL,
    ...(io.columns !== undefined ? { columns: io.columns } : {}),
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("tentacle explain", () => {
  test("no argument lists the top-level keys on STDOUT, exit 0", async () => {
    const { code, out, err } = await run([]);
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("model");
    expect(out).toContain("sub-keys");
    // Never a section's children at the top level.
    expect(out).not.toContain("model.provider");
  });

  test("a section lists its direct children, and works with a BROKEN config file", async () => {
    // The file above does not parse. A command that read it would exit 1 with
    // a `[config error]`; `explain` is static and does not (eval Q8 = (a)).
    const { code, out, err } = await run(["subagents"]);
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("subagents.maxParallel");
    expect(out).not.toContain("config error");
  });

  test("a leaf prints its card", async () => {
    const { code, out } = await run(["subagents.maxParallel"]);
    expect(code).toBe(0);
    expect(out).toContain("At most this many sub-agents");
    expect(out).toContain("TENTACLE_SUBAGENT_MAX_PARALLEL");
    expect(out).toContain("default");
  });

  test("a typo is an error on STDERR with suggestions, exit 2, nothing on STDOUT", async () => {
    const { code, out, err } = await run(["modle"]);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("modle");
    expect(err).toContain("model");
    expect(err.startsWith("Error · Unknown config key modle")).toBe(true);
  });

  test("--all is the flat leaf list on STDOUT", async () => {
    const { code, out, err } = await run(["--all"]);
    expect(code).toBe(0);
    expect(err).toBe("");
    const rows = out.trimEnd().split("\n");
    // Flat, sorted, one canonical path per line — no profiles mirror.
    expect(rows).toEqual([...rows].sort());
    expect(rows).toContain("tools.maxParallel");
    expect(rows.every((row) => !row.startsWith("profiles."))).toBe(true);
    expect(rows.length).toBeGreaterThan(20);
  });

  test("--json prints the same answer as JSON", async () => {
    const { code, out, err } = await run(["subagents.maxParallel", "--json"]);
    expect(code).toBe(0);
    expect(err).toBe("");
    const parsed = JSON.parse(out) as { level: string; entries: { path: string }[] };
    expect(parsed.level).toBe("leaf");
    expect(parsed.entries[0]?.path).toBe("subagents.maxParallel");
  });

  test("--json with a typo still exits 2 and keeps STDOUT empty-ish", async () => {
    const { code, err } = await run(["modle", "--json"]);
    expect(code).toBe(2);
    expect(err).toContain("modle");
  });

  test("--all with a key is refused", async () => {
    const { code, out, err } = await run(["model", "--all"]);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("--all");
  });

  test("an unknown flag is still an argument error", async () => {
    const { code, err } = await run(["--nope"]);
    expect(code).toBe(2);
    expect(err).toContain("unknown option --nope");
    expect(err).toContain("usage:");
  });

  test("two positionals are refused", async () => {
    const { code, err } = await run(["model", "tools"]);
    expect(code).toBe(2);
    expect(err).toContain("usage:");
  });

  test("a multi-word argument says exactly how to send it as a prompt (O1)", async () => {
    // `explain` is a subcommand now, so `tentacle explain how …` is an
    // argument error — and the error must not leave the user stuck.
    const { code, out, err } = await run(["how", "config", "works"]);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("to send this as a prompt, use: tentacle -- explain how config works");
    // The ordinary suggestion hint is not printed on top of it.
    expect(err).not.toContain("did you mean");
  });

  test("a multi-word KEY (one quoted argument) gets the same way back", async () => {
    // The argv as typed, the flag dropped: exactly the prompt the old build
    // would have sent.
    const { code, err } = await run(["how does X work", "--json"]);
    expect(code).toBe(2);
    // `--json` is the command's own flag, so the refusal is ONE JSON object (cli-voice-json).
    expect(JSON.parse(err)).toMatchObject({
      code: "config.unknown_key",
      next: "tentacle -- explain how does X work",
      exit: 2,
    });
    expect(err).not.toContain("--json\n");
  });

  test("a single stray word still gets the argument error and the usage line", async () => {
    const { code, err } = await run(["model", "tools"]);
    expect(code).toBe(2);
    expect(err).toContain('unexpected argument "tools"');
    expect(err).toContain("usage: tentacle explain");
  });

  test("the output fits the terminal width it is given (LOW 6)", async () => {
    for (const args of [[], ["model"], ["tools.writableDirs"], ["mcpServers"]]) {
      const { code, out } = await run(args, { columns: 80 });
      expect(code).toBe(0);
      const over = out
        .trimEnd()
        .split("\n")
        .filter((line) => line.length > 80);
      expect({ args, over }).toEqual({ args, over: [] });
    }
  });

  test("with no terminal width it assumes 80", async () => {
    const { out } = await run([]);
    const over = out
      .trimEnd()
      .split("\n")
      .filter((line) => line.length > 80);
    expect(over).toEqual([]);
  });

  test("$schema is listed last, not first (O2)", async () => {
    const { out } = await run([], { columns: 200 });
    const rows = out.trimEnd().split("\n");
    const head = (path: string): number =>
      rows.findIndex((row) => row.trimStart().startsWith(`${path} `));
    expect(head("$schema")).toBeGreaterThan(head("model"));
    expect(head("$schema")).toBe(rows.length - 1);
  });

  test("--help says how to send a prompt that starts with a subcommand word", async () => {
    const out: string[] = [];
    const code = await main(["bun", "cli", "--help"], {
      out: (t) => out.push(t),
      terminal: NO_TERMINAL,
    });
    expect(code).toBe(0);
    const help = out.join("");
    expect(help).toContain("tentacle -- <prompt...>");
    expect(help).toContain("subcommand word");
  });

  test("it is listed in --help", async () => {
    const out: string[] = [];
    const code = await main(["bun", "cli", "--help"], {
      out: (t) => out.push(t),
      terminal: NO_TERMINAL,
    });
    expect(code).toBe(0);
    expect(out.join("")).toContain("tentacle explain");
  });
});
