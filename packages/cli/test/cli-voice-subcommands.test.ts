// docs/feat/cli-voice-subcommands.md Tests: the subcommands speak through say.ts, at the
// boundary (`main`), in text and in JSON. Each case pins the observable a script or a
// person reads: the first line, the code, and that the JSON `exit` is the real exit.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

const NO_TERMINAL = { stdin: false, stdout: false };

let configDir: string;
const saved = process.env.TENTACLE_CONFIG_DIR;

beforeEach(() => {
  configDir = join(mkdtempSync(join(tmpdir(), "tentacle-voice-sub-")), "cfg");
  process.env.TENTACLE_CONFIG_DIR = configDir;
});

afterEach(() => {
  const key = "TENTACLE_CONFIG_DIR";
  if (saved === undefined) delete process.env[key];
  else process.env.TENTACLE_CONFIG_DIR = saved;
});

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** stderr as lines (without the trailing newline). */
  readonly lines: string[];
}

async function run(
  args: readonly string[],
  io: { ask?: (prompt: string) => Promise<string> } = {},
): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    terminal: NO_TERMINAL,
    ...(io.ask !== undefined ? { ask: io.ask } : {}),
  });
  const text = err.join("");
  return { code, out: out.join(""), err: text, lines: text.split("\n").filter((l) => l !== "") };
}

const json = (line: string | undefined): Record<string, unknown> => JSON.parse(line ?? "null");

describe("one voice for the subcommands: text", () => {
  test("rm of a name that is not kept: Error · what, ⎿ why, the dim command; exit 1", async () => {
    const r = await run(["rm", "nosuch"]);
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      "Error · Couldn't remove nosuch\n  ⎿ no kept container or pod by that name\ntentacle ps\n",
    );
  });

  test("explain and config say the SAME thing about an unknown key; exit 2", async () => {
    const explain = await run(["explain", "nosuchkey"]);
    const config = await run(["config", "get", "nosuchkey"]);
    expect(explain.code).toBe(2);
    expect(config.code).toBe(2);
    expect(explain.lines[0]).toBe("Error · Unknown config key nosuchkey");
    expect(config.lines[0]).toBe("Error · Unknown config key nosuchkey");
  });

  test("`config list` with no file is NOT an error: a grey line, exit 0", async () => {
    const r = await run(["config", "list"]);
    expect(r.code).toBe(0);
    expect(r.err).not.toContain("Error");
    expect(r.err).toContain("No config file at");
  });

  test("usage errors are `Error ·` plus a usage line, exit 2 — never a bare `usage:`", async () => {
    for (const args of [
      ["voice", "bogus"],
      ["desktop", "bogus"],
      ["hooks"],
      ["package", "bogus"],
    ]) {
      const r = await run(args);
      expect(r.code).toBe(2);
      expect(r.lines[0]?.startsWith("Error · ")).toBe(true);
      expect(r.lines.some((l) => l.startsWith("usage: "))).toBe(true);
      expect(r.err).not.toContain("packages:");
    }
  });

  test("logs with a bad id: logs.bad_id, exit 2", async () => {
    const r = await run(["logs", "zz!"]);
    expect(r.code).toBe(2);
    expect(r.lines[0]).toBe('Error · "zz!" is not a valid session id');
  });

  test("a «no» is one grey line with no full stop, exit 130", async () => {
    const r = await run(["devices", "reset"], { ask: async () => "n" });
    expect(r.code).toBe(130);
    expect(r.err).toBe("Not reset\n");
  });

  test("a hostile word cannot forge a second `Error ·` line or carry an escape", async () => {
    const r = await run(["devices", "revoke", "a\x1b[31m\nError · forged"]);
    expect(r.code).toBe(1);
    expect(r.lines.filter((l) => l.includes("Error ·"))).toHaveLength(1);
    expect(r.err).not.toContain("\x1b");
  });
});

describe("one voice for the subcommands: --json", () => {
  test("--json rm nosuch: exactly ONE line, code rm.not_found (not cli.text), exit = the real exit", async () => {
    const r = await run(["--json", "rm", "nosuch"]);
    expect(r.lines).toHaveLength(1);
    const m = json(r.lines[0]);
    expect(m.code).toBe("rm.not_found");
    expect(m.exit).toBe(r.code);
    expect(r.code).toBe(1);
  });

  test("--json config get nosuch.key: config.unknown_key, exit 2", async () => {
    const r = await run(["--json", "config", "get", "nosuch.key"]);
    expect(r.lines).toHaveLength(1);
    const m = json(r.lines[0]);
    expect(m.code).toBe("config.unknown_key");
    expect(m.exit).toBe(2);
    expect(r.code).toBe(2);
  });

  test("--json devices reset with no terminal: confirm.needs_yes, exit 2, nothing written", async () => {
    // In JSON mode stderr is never a terminal, so no question can be asked (cli-voice-json D4):
    // the confirm takes the `needs --yes` road.
    const r = await run(["--json", "devices", "reset"]);
    expect(r.lines).toHaveLength(1);
    const m = json(r.lines[0]);
    expect(m.code).toBe("confirm.needs_yes");
    expect(m.exit).toBe(2);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
  });

  test("--json explain nosuch: the same code as config", async () => {
    const r = await run(["--json", "explain", "nosuchkey"]);
    expect(json(r.lines[0]).code).toBe("config.unknown_key");
    expect(r.code).toBe(2);
  });
});
