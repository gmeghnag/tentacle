/**
 * The tool-groups hint (docs/fix/prompt-tool-groups-hint.md): the request's system
 * head names the default-off groups that are on, recomputed per request.
 */
import { describe, expect, test } from "bun:test";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  NO_CAPABILITIES,
  type SessionCapabilities,
  type StreamEvent,
  TOOL_GROUPS,
  type Tool,
} from "@tentacle/core";
import { BROWSER_TOOL_NAMES, ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import { Agent, type AgentConfig } from "../src/agent.ts";
import { Session } from "../src/session.ts";
import { renderToolGroupsHint } from "../src/tool-groups-hint.ts";

const browser = TOOL_GROUPS.browser ?? [];
const desktop = TOOL_GROUPS.desktop ?? [];
const sensors = TOOL_GROUPS.sensors ?? [];
const all = (): boolean => true;
const none = (): boolean => false;
const off = (names: readonly string[]): SessionCapabilities => ({
  ...NO_CAPABILITIES,
  disabledTools: [...names],
});

describe("renderToolGroupsHint (pure)", () => {
  test("1. a group that is registered and on: one line with every member", () => {
    const hint = renderToolGroupsHint(all, NO_CAPABILITIES);
    const lines = hint.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]?.startsWith("Browser tools are on")).toBe(true);
    expect(lines[1]?.startsWith("Desktop tools are on")).toBe(true);
    expect(lines[2]?.startsWith("Sensors tools are on")).toBe(true);
    for (const n of browser) {
      expect(lines[0]).toContain(n);
    }
    for (const n of desktop) {
      expect(lines[1]).toContain(n);
    }
    const onlyBrowser = renderToolGroupsHint((n) => browser.includes(n), NO_CAPABILITIES);
    expect(onlyBrowser.split("\n")).toHaveLength(1);
    expect(onlyBrowser).not.toContain("desktop_");
  });

  test("2. off or not registered: nothing; partly on: only the on names", () => {
    expect(renderToolGroupsHint(none, NO_CAPABILITIES)).toBe("");
    expect(renderToolGroupsHint(all, off([...browser, ...desktop, ...sensors]))).toBe("");
    const partly = renderToolGroupsHint(all, off([...browser.slice(1), ...desktop, ...sensors]));
    expect(partly).toContain(browser[0] ?? "?");
    expect(partly.split("\n")).toHaveLength(1);
    for (const n of browser.slice(1)) {
      expect(partly).not.toContain(n);
    }
  });

  test("4. the table matches the real browser tool names", () => {
    expect([...BROWSER_TOOL_NAMES].sort()).toEqual([...browser].sort());
  });

  // D5 (fix/desktop-browser-routing): the routing line. Mutation: drop a suffix
  // (or always emit the browser-tools wording) → red.
  test("6. the routing lines: desktop → browser tools only while the browser group is on", () => {
    const line = (hint: string, start: string): string =>
      hint.split("\n").find((l) => l.startsWith(start)) ?? "";
    const both = renderToolGroupsHint(all, NO_CAPABILITIES);
    expect(line(both, "Desktop tools are on")).toContain("use the browser tools");
    expect(line(both, "Browser tools are on")).toContain("never with desktop clicks or typing");
    // The desktop group alone: the notice does not promise the browser tools.
    const desktopOnly = renderToolGroupsHint((n) => desktop.includes(n), NO_CAPABILITIES);
    expect(desktopOnly).not.toContain("use the browser tools");
    expect(desktopOnly).toContain("acting on its page asks the person every time");
  });
});

class Scripted implements ModelProvider {
  readonly id = "scripted";
  readonly requests: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone({ ...request, signal: undefined }));
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

function fakeTool(name: string): Tool<Record<string, never>> {
  return {
    name,
    description: name,
    inputSchema: z.object({}),
    permission: "none",
    async execute() {
      return { content: "" };
    },
  };
}

function agentWith(model: ModelProvider, environment: AgentConfig["environment"]): Agent {
  const tools = new ToolRegistry();
  for (const n of browser) {
    tools.register(fakeTool(n));
  }
  return new Agent({
    model,
    tools,
    env: noopEnv,
    systemPrompt: "You are an agent.\n",
    environment,
    capabilities: NO_CAPABILITIES,
  });
}

async function send(session: Session, text: string): Promise<void> {
  for await (const _ of session.send(text)) {
    // drain
  }
}

const head = (r: ChatRequest | undefined): string => {
  const m = r?.messages.find((x) => x.role === "system");
  return typeof m?.content === "string" ? m.content : "";
};

const stored = (s: Session): string => {
  const m = s.messages[0];
  return typeof m?.content === "string" ? m.content : "";
};

describe("tool-groups hint in the agent loop", () => {
  const ENV = { cwd: "/work/repo", platform: "linux" };

  test("3. on → line; toggled off → none; on again → line back", async () => {
    const model = new Scripted();
    const agent = agentWith(model, ENV);
    const session = new Session(agent, "s1");
    await send(session, "one");
    expect(head(model.requests[0])).toContain("Browser tools are on");
    agent.setCapabilities(off(browser));
    await send(session, "two");
    expect(head(model.requests[1])).not.toContain("browser_");
    agent.setCapabilities(NO_CAPABILITIES);
    await send(session, "three");
    expect(head(model.requests[2])).toBe(head(model.requests[0]));
    expect(head(model.requests[2])).toContain("browser_tabs");
  });

  test("5. environment undefined: no line, and the stored head is untouched", async () => {
    const model = new Scripted();
    const session = new Session(agentWith(model, undefined), "s1");
    await send(session, "one");
    expect(head(model.requests[0])).not.toContain("browser_");
    expect(stored(session)).not.toContain("browser_");
  });

  test("5b. with the block on, the stored history never holds the line", async () => {
    const model = new Scripted();
    const session = new Session(agentWith(model, ENV), "s1");
    await send(session, "one");
    expect(head(model.requests[0])).toContain("browser_tabs");
    expect(stored(session)).not.toContain("browser_");
  });
});
