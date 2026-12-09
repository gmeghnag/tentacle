/** docs/fix/shell-inner-timeout.md: warn when a command's own `timeout N` outlasts the call's limit. */
import { describe, expect, test } from "bun:test";
import type { ExecutionEnvironment, ToolContext } from "@tentacle/core";
import { shellTool } from "../src/index.ts";
import { innerTimeoutSeconds, innerTimeoutWarning } from "../src/timeout-guard.ts";

describe("innerTimeoutSeconds", () => {
  const matched: [string, number][] = [
    ["timeout 160 chrome --headless", 160],
    ["timeout 3m x", 180],
    ["timeout 1.5h x", 5400],
    ["cd a && timeout 90 b; timeout 200 c", 200],
    ["timeout -k 5 160 x", 160],
    ["timeout --foreground 160 x", 160],
    ["timeout --preserve-status -s KILL 160 x", 160],
    ["make\ntimeout 70 x", 70],
  ];
  for (const [command, seconds] of matched) {
    test(`matches ${JSON.stringify(command)}`, () => {
      expect(innerTimeoutSeconds(command)).toBe(seconds);
    });
  }
  const unmatched = [
    "echo timeout 160",
    "docker run i timeout 160 x",
    "timeout $T x",
    "timeout 160",
    "timeout 0 x",
    "timeout abc x",
    "mytimeout 160 x",
    "timeout 1e3 x",
    "",
  ];
  for (const command of unmatched) {
    test(`ignores ${JSON.stringify(command)}`, () => {
      expect(innerTimeoutSeconds(command)).toBe(0);
    });
  }
});

describe("innerTimeoutWarning", () => {
  test("longer than the limit warns with the model's token and a suggestion", () => {
    const w = innerTimeoutWarning("timeout 160 x", 120);
    expect(w).toContain("timeout 160");
    expect(w).toContain("120 s");
    expect(w).toContain("≥ 170");
  });
  test("boundary: equal warns, one below does not", () => {
    expect(innerTimeoutWarning("timeout 120 x", 120)).toBeDefined();
    expect(innerTimeoutWarning("timeout 119 x", 120)).toBeUndefined();
  });
  test("units: 3m suggests 190", () => {
    const w = innerTimeoutWarning("timeout 3m x", 120);
    expect(w).toContain("timeout 3m");
    expect(w).toContain("≥ 190");
  });
  test("no inner timeout, no warning; huge N stays finite", () => {
    expect(innerTimeoutWarning("make", 120)).toBeUndefined();
    expect(innerTimeoutWarning("timeout 99999999d x", 120)).toContain("≥ ");
    expect(innerTimeoutWarning("timeout 99999999d x", 120)).not.toContain("Infinity");
  });
});

describe("shell appends the warning to a killed note", () => {
  function ctxWith(exitCode: number): ToolContext {
    const env: ExecutionEnvironment = {
      id: "fake",
      exec: async () => ({ stdout: "", stderr: "", exitCode }),
      readFile: () => Promise.resolve(""),
      writeFile: () => Promise.resolve(),
    };
    return { sessionId: "s", signal: new AbortController().signal, env };
  }

  test("exit 124 + inner timeout over the default limit", async () => {
    const r = await shellTool.execute({ command: "timeout 160 x" }, ctxWith(124));
    expect(r.isError).toBe(true);
    expect(r.content).toContain("[killed");
    expect(r.content).toContain("your `timeout 160` is longer");
    expect(r.content.indexOf("[killed")).toBeLessThan(r.content.indexOf("your `timeout 160`"));
  });
  test("exit 0: no warning", async () => {
    const r = await shellTool.execute({ command: "timeout 160 x" }, ctxWith(0));
    expect(r.content).not.toContain("longer than this call's limit");
  });
  test("exit 124 with a shorter inner timeout: no warning", async () => {
    const r = await shellTool.execute({ command: "timeout 60 x" }, ctxWith(124));
    expect(r.content).toContain("[killed");
    expect(r.content).not.toContain("longer than this call's limit");
  });
  test("explicit larger limit: no warning", async () => {
    const r = await shellTool.execute({ command: "timeout 160 x", timeout: 300 }, ctxWith(124));
    expect(r.content).not.toContain("longer than this call's limit");
  });
});
