import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import { stripAnsi } from "../src/render-lines.ts";
import { inertSession } from "./session-stub.ts";

// docs/feat/tool-group.md: consecutive calls collapse into one group row.
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const press = (x: number, y: number): string => `\u001B[<0;${x};${y}M`;
const release = (x: number, y: number): string => `\u001B[<0;${x};${y}m`;
const rows = (f: string): string[] => f.split("\n").map(stripAnsi);

const groupSession = () => ({
  ...inertSession(),
  async *send() {
    for (let i = 1; i <= 3; i++) {
      const id = `g${i}`;
      const shell = i > 2;
      const name = shell ? "shell" : "fs_read";
      yield {
        type: "tool_start" as const,
        id,
        name,
        arguments: JSON.stringify(shell ? { command: `cmd${i}` } : { path: `f${i}` }),
      };
      yield {
        type: "tool_result" as const,
        id,
        name,
        result: { content: "ok", isError: false },
        durationMs: 100,
      };
    }
    yield { type: "text" as const, delta: "all done" };
    yield { type: "turn_end" as const, reason: "end_turn" as const };
  },
});

describe("a run of tool calls is one group row", () => {
  test("one closed row; a click expands, a click on ⌄ collapses; ctrl+o opens it", async () => {
    const app = render(<App createSession={groupSession} model="m" cwd="/tmp/work" />);
    await delay(40);
    Object.defineProperty(app.stdout, "columns", { value: 120, configurable: true });
    app.stdout.emit("resize");
    await delay(60);
    app.stdin.write("go");
    await delay(20);
    app.stdin.write("\r");
    await delay(250);
    const frame = (): string => app.lastFrame() ?? "";
    const rowOf = (needle: string): number =>
      rows(frame()).findIndex((r) => r.startsWith(needle)) + 1;
    expect(frame()).toContain("❯ go"); // the user prefix is the input pointer
    const y = rowOf("❯ Ran 2 tools · 1 command");
    expect(y).toBeGreaterThan(0);
    expect(frame()).not.toContain("ctrl+o to expand");
    expect(frame()).not.toContain("Read f1");
    app.stdin.write(press(3, y));
    app.stdin.write(release(3, y));
    await delay(80);
    const open = rowOf("⌄ Ran 2 tools · 1 command");
    expect(open).toBe(y);
    expect(frame()).toContain("Read f1");
    expect(frame()).toContain("Read f2");
    app.stdin.write(press(3, open));
    app.stdin.write(release(3, open));
    await delay(80);
    expect(rowOf("❯ Ran 2 tools · 1 command")).toBe(y);
    expect(frame()).not.toContain("Read f1");
    app.stdin.write("\u000F"); // ctrl+o opens every group
    await delay(80);
    expect(rowOf("⌄ Ran 2 tools · 1 command")).toBeGreaterThan(0);
    expect(frame()).toContain("⎿ f1");
    app.unmount();
  });
});
