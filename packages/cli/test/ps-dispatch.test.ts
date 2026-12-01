/**
 * The `ps` / `daemon stop` DISPATCH (docs/feat/tentacle-ps.md Design 5/6, T7):
 * which command a word runs, and that the flags a command does not own are
 * refused instead of silently ignored.
 *
 * Mutation: drop the `!parsed.bools.has("workloads")` guard → `ps` always lists
 * sessions (the workload table is unreachable); drop the `--engine`/`--all`
 * refusal → they are accepted and mean nothing; leave `daemon stop` out of
 * `flags.ts`'s mode list → it is an extra positional again.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

const NO_TERMINAL = { stdin: false, stdout: false };
const SESSION_HEADER = "ID";
const WORKLOAD_HEADER = "NAME";

let dir: string;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tentacle-ps-dispatch-"));
  for (const key of ["TENTACLE_CONFIG_DIR", "TENTACLE_CWD", "TENTACLE_MODEL_API_KEY"]) {
    saved[key] = process.env[key];
  }
  // A fresh config dir: no daemon record, no terminal, no kept run — so the
  // listing is the header only and nothing dials anything.
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
  process.env.TENTACLE_MODEL_API_KEY = undefined;
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

/** Run `tentacle <args>`, capturing both streams (the CLI's own IO seams). */
async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    terminal: NO_TERMINAL,
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("tentacle ps = the SESSION list", () => {
  test("`ps` prints the session table (header only with nothing live), exit 0", async () => {
    const { code, out, err } = await run(["ps"]);
    expect(code).toBe(0);
    const header = out.split("\n")[0] ?? "";
    expect(header.startsWith(SESSION_HEADER)).toBe(true);
    expect(header).toContain("SESSION");
    expect(header).toContain("WHERE");
    expect(header).toContain("STATE");
    expect(header).toContain("CLIENTS");
    // The workload table's columns are NOT here (they moved to --workloads).
    expect(header).not.toContain("ENGINE");
    expect(err).toBe("");
  });

  test("`ps --workloads` runs the engine-verified WORKLOAD table, unchanged", async () => {
    const { code, out } = await run(["ps", "--workloads"]);
    expect(code).toBe(0);
    const header = out.split("\n")[0] ?? "";
    expect(header.startsWith(WORKLOAD_HEADER)).toBe(true);
    expect(header).toContain("ENGINE");
    expect(header).toContain("MOUNT");
  });

  test("`-q` prints ids only: nothing live ⇒ nothing at all, still exit 0", async () => {
    const { code, out } = await run(["ps", "-q"]);
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  test("`-v` prints the verbose blocks: nothing live ⇒ nothing at all", async () => {
    const { code, out } = await run(["ps", "-v"]);
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  test("`ps --engine docker` without `--workloads` is a USAGE ERROR (never silently ignored)", async () => {
    // Mutation: accept and ignore the flag → the user's filter quietly does
    // nothing and they read a session list as if it were workloads.
    const { code, out, err } = await run(["ps", "--engine", "docker"]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("--engine and --all filter workloads: use tentacle ps --workloads");
    expect(err).toContain("usage: tentacle ps");
  });

  test("`ps --all` without `--workloads` is refused the same way", async () => {
    const { code, err } = await run(["ps", "-a"]);
    expect(code).toBe(1);
    expect(err).toContain("use tentacle ps --workloads");
  });
});

describe("tentacle daemon stop", () => {
  test("no daemon for this folder ⇒ exit 0, nothing signalled", async () => {
    const { code, err } = await run(["daemon", "stop"]);
    expect(code).toBe(0);
    expect(err).toContain("no tentacle daemon runs for");
  });

  test("`--path <missing>` is refused before anything", async () => {
    // Mutation: resolve `--path` leniently → a typo'd folder silently stops
    // the cwd's daemon instead.
    const { code, out, err } = await run(["daemon", "stop", "--path", join(dir, "no-such-folder")]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("no-such-folder");
  });

  test("`daemon stop extra` is refused: the command takes no positional", async () => {
    const { code, err } = await run(["daemon", "stop", "extra"]);
    expect(code).toBe(1);
    expect(err).toContain("extra");
  });
});
