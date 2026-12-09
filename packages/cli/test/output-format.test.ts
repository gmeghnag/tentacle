// docs/feat/cli-voice-json.md D1 (the switch) and D5 (lines that bypass say.ts).
import { describe, expect, test } from "bun:test";
import { jsonLines, outputFormat } from "../src/output-format.ts";
import { createVoice } from "../src/say.ts";

const NO_ENV = {};

describe("outputFormat — the switch (D1)", () => {
  test("lead --json is stripped and turns JSON on", () => {
    const f = outputFormat(["--json", "rm", "x"], NO_ENV);
    expect(f.json).toBe(true);
    expect(f.rest).toEqual(["rm", "x"]);
  });

  test("--json among lead --model/--profile pairs: stripped, the pairs kept in order", () => {
    expect(outputFormat(["--model", "m", "--json", "run"], NO_ENV).rest).toEqual([
      "--model",
      "m",
      "run",
    ]);
    expect(outputFormat(["--profile=p", "--json", "--model", "m"], NO_ENV)).toMatchObject({
      json: true,
      rest: ["--profile=p", "--model", "m"],
    });
  });

  test("--json --json is idempotent", () => {
    expect(outputFormat(["--json", "--json", "ps"], NO_ENV)).toMatchObject({
      json: true,
      rest: ["ps"],
    });
  });

  test("a command's own --json keeps it for the command, and messages go JSON", () => {
    for (const cmd of ["logs", "explain", "config"]) {
      const f = outputFormat([cmd, "--json"], NO_ENV);
      expect(f.json).toBe(true);
      expect(f.rest).toEqual([cmd, "--json"]);
    }
  });

  test("a trailing --json on another command is not the switch (stays for parseArgs to refuse)", () => {
    const f = outputFormat(["run", "--json"], NO_ENV);
    expect(f.json).toBe(false);
    expect(f.rest).toEqual(["run", "--json"]);
  });

  test("after `--` and in a prompt, --json is the user's word", () => {
    expect(outputFormat(["--", "--json"], NO_ENV)).toMatchObject({
      json: false,
      rest: ["--", "--json"],
    });
    expect(outputFormat(["fix", "the", "--json", "flag"], NO_ENV)).toMatchObject({
      json: false,
      rest: ["fix", "the", "--json", "flag"],
    });
    // `logs … -- --json`: only before `--` counts.
    expect(outputFormat(["logs", "--", "--json"], NO_ENV).json).toBe(false);
  });

  test("env: json → on; text, empty, unset → off", () => {
    expect(outputFormat(["ps"], { TENTACLE_OUTPUT: "json" }).json).toBe(true);
    for (const value of ["text", "", undefined]) {
      const f = outputFormat(["ps"], { TENTACLE_OUTPUT: value });
      expect(f.json).toBe(false);
      expect(f.warning).toBeUndefined();
    }
  });

  test("env: an unknown value → text plus a warning (output.unknown_format); case counts", () => {
    for (const value of ["xml", "JSON"]) {
      const f = outputFormat(["ps"], { TENTACLE_OUTPUT: value });
      expect(f.json).toBe(false);
      expect(f.warning).toMatchObject({ level: "warning", code: "output.unknown_format" });
    }
  });

  test("the env switch never turns on a command's data --json", () => {
    expect(outputFormat(["config", "migrate"], { TENTACLE_OUTPUT: "json" }).rest).toEqual([
      "config",
      "migrate",
    ]);
  });
});

describe("jsonLines — every line is one object (D5)", () => {
  const voiceLine = createVoice({ colour: false, format: "json" }).error("run.kept", {
    what: "kept",
    exit: 1,
  });

  test("a voice object passes as is", () => {
    expect(jsonLines(voiceLine)).toBe(voiceLine);
  });

  test("a plain line, a partial line and a `{` line with an unknown code become cli.text", () => {
    const out = jsonLines('hello\nno newline at the end\n{"code":"nope.x"}\n{"code":"run.kept"');
    const lines = out.trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ level: "text", code: "cli.text", exit: null });
    }
    expect(JSON.parse(lines[0] ?? "").what).toBe("hello");
    expect(JSON.parse(lines[2] ?? "").what).toBe('{"code":"nope.x"}');
  });

  test("a write without a final newline is wrapped on its own; empty text is nothing", () => {
    expect(JSON.parse(jsonLines("partial")).what).toBe("partial");
    expect(jsonLines("")).toBe("");
  });

  test("controls (C0, C1) are stripped from a wrapped line", () => {
    const o = JSON.parse(jsonLines("a\x1b[31mb\x85c\r\n"));
    expect(o.what).toBe("abc");
  });

  test("SGR/CSI sequences leave no residue in the field (review 1)", () => {
    const o = JSON.parse(jsonLines("\x1b[1m\x1b[36mABCD-1234\x1b[0m pair code\n"));
    expect(o.what).toBe("ABCD-1234 pair code");
  });

  test("every output line JSON.parses", () => {
    for (const line of jsonLines(`x\n\n${voiceLine}y\x00\n`).trimEnd().split("\n")) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});
