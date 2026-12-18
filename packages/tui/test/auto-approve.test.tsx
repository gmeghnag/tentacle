import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ExecutionEnvironment, type ModelProvider, PermissionBroker } from "@tentacle/core";
import type { ChatRequest } from "@tentacle/core";
import { ToolRegistry, shellTool } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import { WRITES_NOTE } from "../src/permission-ui.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "hi", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Shift+Tab as a terminal sends the back-tab sequence; Ink maps it to tab+shift.
const SHIFT_TAB = "\x1b[Z";

/** Calls the `shell` tool (permission "ask") on round 1, then replies on round 2. */
class ToolThenReplyProvider implements ModelProvider {
  readonly id = "tool-then-reply";
  turn = 0;
  async *stream(_req: ChatRequest) {
    this.turn++;
    if (this.turn === 1) {
      yield {
        type: "tool_call",
        toolCall: { id: "t1", name: "shell", arguments: '{"command":"echo hi"}' },
      } as const;
      yield { type: "done" } as const;
    } else {
      yield { type: "text", delta: "all done" } as const;
      yield { type: "done" } as const;
    }
  }
}

function buildApp() {
  const model = new ToolThenReplyProvider();
  const permissions = new PermissionBroker();
  const tools = new ToolRegistry().register(shellTool);
  const agent = new Agent({
    model,
    tools,
    env: noopEnv,
    requestPermission: (req) => permissions.request(req),
  });
  return { model, permissions, agent };
}

describe("auto-accept mode (Shift+Tab)", () => {
  test("without auto-accept, an ask tool shows a permission prompt", async () => {
    const { permissions, agent } = buildApp();
    const { stdin, lastFrame, unmount } = render(
      <App agent={agent} permissions={permissions} model="qwen3" cwd="/tmp/work" />,
    );
    await delay(30);
    stdin.write("go");
    await delay(10);
    stdin.write("\r");
    await delay(60);

    // The turn is parked on the permission dialog (its options are visible).
    expect(lastFrame() ?? "").toContain("Deny");
    // The status bar always shows the mode; here it is the OFF hint, which also
    // advertises the keybind so it is discoverable.
    expect(lastFrame() ?? "").toContain("auto-accept off (shift+tab)");
    unmount();
  });

  test("Shift+Tab enables auto-accept: the tool runs with no prompt", async () => {
    const { model, permissions, agent } = buildApp();
    const { stdin, frames, lastFrame, unmount } = render(
      <App agent={agent} permissions={permissions} model="qwen3" cwd="/tmp/work" />,
    );
    await delay(30);
    stdin.write(SHIFT_TAB); // turn auto-accept on
    await delay(20);
    expect(lastFrame() ?? "").toContain("auto-accept on");

    stdin.write("go");
    await delay(10);
    stdin.write("\r");
    await delay(120); // round 1 (tool, auto-approved) + round 2 (reply)

    const all = frames.join("\n");
    // No permission dialog was shown, and the whole turn completed.
    expect(all).not.toContain("don't ask again");
    expect(model.turn).toBeGreaterThanOrEqual(2);
    expect(lastFrame() ?? "").toContain("all done");
    unmount();
  });

  test("Shift+Tab twice returns to asking", async () => {
    const { permissions, agent } = buildApp();
    const { stdin, lastFrame, unmount } = render(
      <App agent={agent} permissions={permissions} model="qwen3" cwd="/tmp/work" />,
    );
    await delay(30);
    stdin.write(SHIFT_TAB);
    await delay(20);
    expect(lastFrame() ?? "").toContain("auto-accept on");
    stdin.write(SHIFT_TAB);
    await delay(20);
    expect(lastFrame() ?? "").toContain("auto-accept off");
    unmount();
  });
});

describe("auto-accept never answers a hooks trust request (docs/feat/hooks-project-trust.md)", () => {
  const trustReq = (storeBacked: boolean) =>
    ({
      kind: "hooks_trust",
      tool: "hooks",
      level: "ask",
      title: "Trust the hooks of this project?",
      detail: "/repo\nturn_start → ./a.sh",
      input: { storeBacked },
      // As the laptop declares them (`cli/hooks-trust.ts`), the words drawn here.
      options: [
        {
          id: "trust_once",
          label: "Trust for this session",
          role: "allow",
          quick: true,
          response: { allowed: true, scope: "once" },
        },
        {
          id: "dont_trust",
          label: "Don't trust",
          role: "deny",
          quick: true,
          response: { allowed: false },
        },
        ...(storeBacked
          ? ([
              {
                id: "trust_always",
                label: "Always trust this project",
                role: "allow",
                lasting: true,
                response: { allowed: true, scope: "session" },
              },
              {
                id: "never_project",
                label: "Never for this project",
                role: "deny",
                lasting: true,
                response: { allowed: false, scope: "session" },
              },
            ] as const)
          : []),
      ],
    }) as const;

  test("with auto-accept ON, a trust request still prompts (and stays pending)", async () => {
    const { permissions, agent } = buildApp();
    const { stdin, lastFrame, unmount } = render(
      <App agent={agent} permissions={permissions} model="qwen3" cwd="/tmp/work" />,
    );
    await delay(30);
    stdin.write(SHIFT_TAB);
    await delay(20);
    expect(lastFrame() ?? "").toContain("auto-accept on");
    let answered: unknown = null;
    void permissions.request(trustReq(true)).then((r) => {
      answered = r;
    });
    await delay(30);
    expect(answered).toBeNull();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Always trust this project");
    expect(frame).toContain("Never for this project");
    expect(frame).toContain("turn_start → ./a.sh");
    // Not a tool call: no cwd row (docs/feat/write-tmpdir.md: its note changed).
    expect(frame).not.toContain(WRITES_NOTE);
    expect(frame).not.toContain("writes confined here");
    unmount();
  });

  test("turning auto-accept on while a trust prompt is on screen does not grant it", async () => {
    const { permissions, agent } = buildApp();
    const { stdin, lastFrame, unmount } = render(
      <App agent={agent} permissions={permissions} model="qwen3" cwd="/tmp/work" />,
    );
    await delay(30);
    let answered: unknown = null;
    void permissions.request(trustReq(false)).then((r) => {
      answered = r;
    });
    await delay(30);
    expect(lastFrame() ?? "").toContain("Trust for this session");
    stdin.write(SHIFT_TAB);
    await delay(30);
    expect(answered).toBeNull();
    // The store-less menu (pod, connect): no "always"/"never".
    expect(lastFrame() ?? "").not.toContain("Always trust");
    unmount();
  });
});
