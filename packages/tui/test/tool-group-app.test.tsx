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

// docs/feat/mobile-tool-group-live.md D6: the TUI must NOT feed the plumbed ask
// id into its projection, so an ask inside a run never splits the group — the
// frames stay exactly as today (the owner: «la TUI la lascerei come è oggi»).
// Mutation: feed `options.toolCallId` as `askedCallId` (App.tsx's two feeds) →
// that member goes `solo`, the run splits, `Read f1` appears → red.
describe("an ask never splits a group on the TUI (mobile-tool-group-live D6)", () => {
  test("an ask carrying a member's toolCallId leaves the open group as ONE row", async () => {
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
    // The live slot: the running call's own row, the first call collapsed into it.
    expect(frame()).toContain("Read f2");
    expect(frame()).not.toContain("Read f1");
    void permissions.request(ASK, { turnId: "own-1", toolCallId: "g1" });
    await delay(80);
    // The dialog is up, and the run is STILL one group row.
    expect(frame()).toContain("curl x");
    expect(frame()).not.toContain("Read f1");
    expect(frame()).not.toContain("Ran 1 tool");
    app.unmount();
  });
});
