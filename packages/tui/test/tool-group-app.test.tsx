import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@tentacle/agent";
import { PermissionBroker } from "@tentacle/core";
import type { PermissionRequest } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import { stripAnsi } from "../src/render-lines.ts";
import { inertSession } from "./session-stub.ts";

// docs/feat/tool-group.md: consecutive calls collapse into one group row.
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const press = (x: number, y: number): string => `\u001B[<0;${x};${y}M`;
const release = (x: number, y: number): string => `\u001B[<0;${x};${y}m`;
const rows = (f: string): string[] => f.split("\n").map(stripAnsi);
// `AgentEvent` is the exported union; these two are its members.
type ToolStartEvent = Extract<AgentEvent, { type: "tool_start" }>;
type ToolResultEvent = Extract<AgentEvent, { type: "tool_result" }>;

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

/** Two calls, the second still running: one OPEN group whose live row is `g2`. */
const openRunSession = () => ({
  ...inertSession(),
  async *send() {
    yield {
      type: "tool_start",
      id: "g1",
      name: "fs_read",
      arguments: '{"path":"f1"}',
    } as ToolStartEvent;
    yield {
      type: "tool_result",
      id: "g1",
      name: "fs_read",
      result: { content: "ok", isError: false },
      durationMs: 100,
    } as ToolResultEvent;
    yield {
      type: "tool_start",
      id: "g2",
      name: "fs_read",
      arguments: '{"path":"f2"}',
    } as ToolStartEvent;
    // The turn stays live: no result, no turn_end.
    await new Promise(() => {});
  },
});

const ASK: PermissionRequest = {
  tool: "shell",
  level: "ask",
  title: "Run a shell command",
  detail: "curl x",
  input: { command: "curl x" },
};

// docs/feat/tui-group-step-preview.md: the call a pending ask is about is drawn
// alone, never folded into its run (restores tool-group D3 on the TUI).
// Mutation: drop `askedCallId` from App.tsx's feed → the asked call stays the
// folded current step of the open group, its own row is gone → red.
describe("an asked call is drawn alone (tui-group-step-preview)", () => {
  test("an ask carrying the running call's toolCallId splits it out of the open group", async () => {
    const permissions = new PermissionBroker();
    const app = render(
      <App createSession={openRunSession} permissions={permissions} model="m" cwd="/tmp/work" />,
    );
    await delay(40);
    Object.defineProperty(app.stdout, "columns", { value: 120, configurable: true });
    app.stdout.emit("resize");
    await delay(60);
    app.stdin.write("go");
    await delay(20);
    app.stdin.write("\r");
    await delay(200);
    const frame = (): string => app.lastFrame() ?? "";
    // Before the ask: ONE open group whose live row is the running call.
    expect(frame()).toContain("Read f2");
    expect(frame()).not.toContain("Read f1");
    expect(frame()).not.toContain("Ran 1 tool");
    void permissions.request(ASK, { turnId: "own-1", toolCallId: "g2" });
    await delay(80);
    // The dialog is up: the first call closed into a group above the asked call's own row.
    expect(frame()).toContain("curl x");
    const r = rows(frame());
    const group = r.findIndex((x) => x.startsWith("❯ Ran 1 tool"));
    const asked = r.findIndex((x) => x.includes("Read f2"));
    expect(group).toBeGreaterThan(-1);
    expect(asked).toBeGreaterThan(group);
    expect(frame()).not.toContain("Read f1");
    app.unmount();
  });
});

describe("a lone call folds (tui-group-step-preview C1)", () => {
  test("one Read then text: `❯ Ran 1 tool`, no preview; a click opens it", async () => {
    const lone = () => ({
      ...inertSession(),
      async *send() {
        yield {
          type: "tool_start",
          id: "g1",
          name: "fs_read",
          arguments: '{"path":"f1"}',
        } as ToolStartEvent;
        yield {
          type: "tool_result",
          id: "g1",
          name: "fs_read",
          result: { content: "line\n".repeat(12), isError: false },
          durationMs: 100,
        } as ToolResultEvent;
        yield { type: "text" as const, delta: "all done" };
        yield { type: "turn_end" as const, reason: "end_turn" as const };
      },
    });
    const app = render(<App createSession={lone} model="m" cwd="/tmp/work" />);
    await delay(40);
    Object.defineProperty(app.stdout, "columns", { value: 120, configurable: true });
    app.stdout.emit("resize");
    await delay(60);
    app.stdin.write("go");
    await delay(20);
    app.stdin.write("\r");
    await delay(250);
    const frame = (): string => app.lastFrame() ?? "";
    const y = rows(frame()).findIndex((r) => r.startsWith("❯ Ran 1 tool")) + 1;
    expect(y).toBeGreaterThan(0);
    expect(frame()).not.toContain("ctrl+o to expand");
    expect(frame()).not.toContain("Read f1");
    app.stdin.write(press(3, y));
    app.stdin.write(release(3, y));
    await delay(80);
    expect(rows(frame()).some((r) => r.startsWith("⌄ Ran 1 tool"))).toBe(true);
    expect(frame()).toContain("Read f1");
    app.unmount();
  });

  test("a resumed session: the lone Read folds, a failed Read in a run stays visible", async () => {
    const read = (id: string, status: "ok" | "error", resultText: string) => ({
      kind: "tool" as const,
      id,
      name: "fs_read",
      args: JSON.stringify({ path: `${id}.ts` }),
      status,
      resultText,
      durationMs: 10,
    });
    const app = render(
      <App
        createSession={() => ({ ...inertSession(), async *send() {} })}
        model="m"
        cwd="/tmp/work"
        initialItems={[
          { kind: "user", text: "go" },
          read("a", "ok", "x"),
          { kind: "assistant", text: "between" },
          read("b", "ok", "x"),
          read("c", "error", "ENOENT: no such file"),
          read("d", "ok", "x"),
          { kind: "assistant", text: "finished" },
        ]}
      />,
    );
    await delay(60);
    const r = rows(app.lastFrame() ?? "");
    expect(r.filter((x) => x.startsWith("❯ Ran 1 tool")).length).toBe(3); // a, b and d (c splits the run)
    expect(r.some((x) => x.includes("Read c.ts"))).toBe(true);
    expect((app.lastFrame() ?? "").includes("ENOENT: no such file")).toBe(true);
    app.unmount();
  });
});
