// docs/feat/cli-voice-json.md — `main` dispatch: the switch, the wrapped sink, text unchanged.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { main } from "../src/index.ts";

// The plain REPL has no test seam (a real terminal loop), so its contract is pinned on the
// source: inside the `mode === "plain"` block every stderr line goes through the wrapped `err`
// (JSON mode must never see raw text, review 1).
describe("main — plain REPL writes only through the wrapped sink", () => {
  test("no process.stderr.write inside the plain block", () => {
    const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8").split("\n");
    const at = src.findIndex((l) => l.includes('if (mode === "plain") {'));
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, at + 26).join("\n");
    expect(block).toContain("startTerminal(plain)");
    expect(block).not.toContain("process.stderr.write");
  });
});

const KEY = "TENTACLE_OUTPUT";
const saved = process.env[KEY];
afterEach(() => {
  if (saved === undefined) {
    delete process.env[KEY];
  } else {
    process.env[KEY] = saved;
  }
});

async function run(argv: string[], colour = false): Promise<{ code: number; err: string }> {
  let err = "";
  const code = await main(["bun", "tentacle", ...argv], {
    out: () => {},
    err: (t: string) => {
      err += t;
    },
    colour,
  });
  return { code, err };
}

describe("main — JSON messages", () => {
  test("lead --json + a usage refusal: ONE JSON line, usage.invalid, exit = main's return", async () => {
    const r = await run(["--json", "rm"]);
    const lines = r.err.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    const o = JSON.parse(lines[0] ?? "");
    expect(o).toMatchObject({ level: "error", code: "usage.invalid", what: "missing argument" });
    expect(o.exit).toBe(r.code);
    expect("usage" in o).toBe(false);
  });

  test("a trailing --json on a command without one is no switch: refused, in text", async () => {
    const r = await run(["rm", "--json"]);
    expect(r.err.startsWith("Error · unknown option --json\n")).toBe(true);
    // …but the env switch gives the refusal in the JSON voice.
    process.env.TENTACLE_OUTPUT = "json";
    const j = await run(["rm", "--json"]);
    expect(JSON.parse(j.err.trimEnd())).toMatchObject({
      code: "usage.invalid",
      what: "unknown option --json",
      exit: j.code,
    });
  });

  test("TENTACLE_OUTPUT=json gives the same", async () => {
    process.env.TENTACLE_OUTPUT = "json";
    const r = await run(["rm"]);
    const o = JSON.parse(r.err.trimEnd());
    expect(o).toMatchObject({ code: "usage.invalid", what: "missing argument" });
    expect(o.exit).toBe(r.code);
  });

  test("JSON ignores colour even when the caller says it takes it", async () => {
    const r = await run(["--json", "rm"], true);
    expect(r.err.includes("\x1b")).toBe(false);
  });

  test("an unknown TENTACLE_OUTPUT: a warning first, text mode, the command runs", async () => {
    process.env.TENTACLE_OUTPUT = "xml";
    const r = await run(["rm"]);
    expect(r.err.startsWith("Warning · Unknown TENTACLE_OUTPUT xml\n  ⎿ text or json\n")).toBe(
      true,
    );
    expect(r.err).toContain("Error · missing argument");
  });

  test("no switch: today's text, byte for byte", async () => {
    const r = await run(["rm"]);
    expect(r.err).toBe(
      "Error · missing argument\nusage: tentacle rm [--engine kubernetes|docker|podman] [-f|--force] <name>...\n",
    );
  });
});
