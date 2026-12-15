import { expect, test } from "bun:test";
/**
 * `acp-map.ts` (acp-adapter-daemon step 5): every shape decision, table-tested
 * both directions. Pure — no SDK connection, no daemon, no clock.
 */
import { DISMISSED } from "@tentacle/core";
import {
  activityLine,
  agentInfo,
  eventToUpdates,
  kindOf,
  localSessionInfoOf,
  locationsOf,
  mcpServersOf,
  newMapState,
  noticesAdvertised,
  outOfTurn,
  permissionOutcome,
  permissionRequest,
  promptText,
  sessionInfoOf,
  stopReasonOf,
} from "../src/acp-map.ts";

test("agentInfo advertises v1 with no load and no image/audio", () => {
  const info = agentInfo("1.2.3");
  expect(info.protocolVersion).toBe(1);
  expect(info.agentInfo?.name).toBe("tentacle");
  expect(info.agentInfo?.version).toBe("1.2.3");
  expect(info.agentCapabilities?.loadSession).toBe(false);
  // v1b: list/resume/close, each `{}` = supported. `load` (replay) stays off (v2e).
  expect(info.agentCapabilities?.sessionCapabilities).toEqual({
    list: {},
    resume: {},
    close: {},
  });
  expect(info.agentCapabilities?.promptCapabilities).toEqual({
    image: false,
    audio: false,
    embeddedContext: true,
  });
  expect(info.authMethods).toEqual([]);
});

test("agentInfo per place (acp-in-process): only --local advertises the editor's MCP", () => {
  expect(agentInfo("1", "daemon").agentCapabilities?.mcpCapabilities).toBeUndefined();
  expect(agentInfo("1").agentCapabilities?.mcpCapabilities).toBeUndefined();
  expect(agentInfo("1", "local").agentCapabilities?.mcpCapabilities).toEqual({
    http: true,
    sse: false,
  });
});

test("mcpServersOf: ACP's arrays become records; sse, a config clash and a repeat are refused", () => {
  const mapped = mcpServersOf(
    [
      {
        name: "files",
        command: "fs-mcp",
        args: ["--root", "."],
        env: [{ name: "TOKEN", value: "t" }],
        // An unknown ACP field is not carried into the config shape.
        _meta: { extra: 1 },
      },
      { name: "bare", command: "bare-mcp", args: [], env: [] },
      {
        type: "http",
        name: "web",
        url: "https://mcp.example/mcp",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
      { type: "sse", name: "old", url: "https://mcp.example/sse", headers: [] },
      { name: "mine", command: "editor-mine", args: [], env: [] },
      { name: "bare", command: "again", args: [], env: [] },
    ],
    { mine: { type: "stdio", command: "cfg" } },
  );
  expect(mapped.servers).toEqual({
    files: { type: "stdio", command: "fs-mcp", args: ["--root", "."], env: { TOKEN: "t" } },
    bare: { type: "stdio", command: "bare-mcp" },
    web: {
      type: "http",
      url: "https://mcp.example/mcp",
      headers: { Authorization: "Bearer x" },
    },
  });
  expect(mapped.refused.map((r) => r.name)).toEqual(["old", "mine", "bare"]);
  expect(mapped.refused[0]?.why).toContain("SSE");
  expect(mapped.refused[1]?.why).toContain("config");
  expect(mcpServersOf([], {})).toEqual({ servers: {}, refused: [] });
});

test("localSessionInfoOf: ISO time, a chosen or derived title, control characters stripped", () => {
  const info = localSessionInfoOf({
    id: "u1",
    cwd: "/w\u001b[2J",
    updatedAt: 0,
    title: { text: "fix\u0007 the bug" },
  });
  expect(info.sessionId).toBe("u1");
  expect(info.updatedAt).toBe("1970-01-01T00:00:00.000Z");
  expect(info.title).not.toContain("\u0007");
  expect(info.title).toContain("the bug");
  expect(info.cwd).not.toContain("\u001b");
  expect(localSessionInfoOf({ id: "u2", cwd: "/w", updatedAt: 0, title: "derived" }).title).toBe(
    "derived",
  );
  // An empty title is left out (ACP's `title` is optional), never sent as "".
  expect("title" in localSessionInfoOf({ id: "u3", cwd: "/w", updatedAt: 0, title: "" })).toBe(
    false,
  );
});

test("notices are only sent to a client that declared them (F12)", () => {
  expect(noticesAdvertised(undefined)).toBe(false);
  expect(noticesAdvertised({})).toBe(false);
  expect(noticesAdvertised({ session: { notices: {} } })).toBe(true);
});

test("promptText flattens text and an embedded resource, refusing image/audio", () => {
  expect(promptText([{ type: "text", text: "hello" }])).toEqual({ ok: true, text: "hello" });
  expect(
    promptText([
      { type: "text", text: "look:" },
      {
        type: "resource",
        resource: { uri: "file:///a.md", text: "# a", mimeType: "text/markdown" },
      },
    ]),
  ).toEqual({ ok: true, text: "look:\n# a" });
  // A leading `/name` is the skill, and it is not part of the words.
  expect(promptText([{ type: "text", text: "/review the diff" }])).toEqual({
    ok: true,
    text: "the diff",
    skill: "review",
  });
  expect(promptText([{ type: "image", mimeType: "image/png", data: "AAA" }])).toEqual({
    ok: false,
    what: "an image block",
  });
  expect(promptText([{ type: "audio", mimeType: "audio/wav", data: "AAA" }])).toEqual({
    ok: false,
    what: "an audio block",
  });
  expect(promptText([])).toEqual({ ok: false, what: "an empty prompt" });
});

test("kindOf maps the built-in tool names and defaults to other", () => {
  expect(kindOf("fs_read")).toBe("read");
  expect(kindOf("fs_write")).toBe("edit");
  expect(kindOf("fs_edit")).toBe("edit");
  expect(kindOf("shell")).toBe("execute");
  expect(kindOf("search")).toBe("search");
  expect(kindOf("web_fetch")).toBe("fetch");
  expect(kindOf("agent_task")).toBe("other");
});

test("locationsOf reads a path or paths argument", () => {
  expect(locationsOf({ path: "src/a.ts" })).toEqual([{ path: "src/a.ts" }]);
  expect(locationsOf({ paths: ["a.ts", "b.ts"] })).toEqual([{ path: "a.ts" }, { path: "b.ts" }]);
  expect(locationsOf({ command: "ls" })).toEqual([]);
});

test("a tool call is announced once; its phase and result update that id", () => {
  const state = newMapState(false, 1000);
  const start = eventToUpdates(
    {
      type: "tool_start",
      id: "tc1",
      name: "fs_write",
      arguments: JSON.stringify({ path: "a.txt", content: "x" }),
    },
    state,
  );
  expect(start).toHaveLength(1);
  expect(start[0]).toMatchObject({
    sessionUpdate: "tool_call",
    toolCallId: "tc1",
    kind: "edit",
    status: "pending",
    locations: [{ path: "a.txt" }],
  });
  // F1's record: the ask cites this call's title/kind/input.
  expect(state.announced.get("tc1")).toMatchObject({ title: "fs_write a.txt", kind: "edit" });

  expect(eventToUpdates({ type: "tool_phase", id: "tc1", phase: "running" }, state)).toEqual([
    expect.objectContaining({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc1",
      status: "in_progress",
    }),
  ]);
  const done = eventToUpdates(
    { type: "tool_result", id: "tc1", name: "fs_write", result: { content: "wrote 1 bytes" } },
    state,
  );
  expect(done[0]).toMatchObject({ sessionUpdate: "tool_call_update", status: "completed" });
  expect(JSON.stringify(done[0])).toContain("wrote 1 bytes");
});

test("text, reasoning and usage map onto their updates; no window means no usage frame", () => {
  const state = newMapState(false, 1000);
  expect(eventToUpdates({ type: "text", delta: "hi" }, state)[0]).toMatchObject({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "hi" },
  });
  expect(eventToUpdates({ type: "reasoning", delta: "hm" }, state)[0]).toMatchObject({
    sessionUpdate: "agent_thought_chunk",
  });
  expect(
    eventToUpdates({ type: "usage", usage: { promptTokens: 12, completionTokens: 3 } }, state)[0],
  ).toMatchObject({ sessionUpdate: "usage_update", used: 12, size: 1000 });
  expect(
    eventToUpdates(
      { type: "usage", usage: { promptTokens: 12, completionTokens: 0 } },
      newMapState(false),
    ),
  ).toEqual([]);
});

test("stop reasons map onto ACP's five", () => {
  expect(stopReasonOf("end_turn")).toBe("end_turn");
  expect(stopReasonOf("cancelled")).toBe("cancelled");
  expect(stopReasonOf("max_iterations")).toBe("max_turn_requests");
  expect(stopReasonOf("max_token_budget")).toBe("max_tokens");
});

test("the three permission options, and their answers", () => {
  const options = permissionRequest(
    "acp-1",
    {
      tool: "fs_write",
      level: "ask",
      title: "write a.txt",
      input: { path: "a.txt" },
    },
    "acp-1-ask-1",
    new Map(),
  );
  expect(options.sessionId).toBe("acp-1");
  expect(options.options.map((o) => o.optionId)).toEqual(["once", "session", "deny"]);
  expect(options.options.map((o) => o.kind)).toEqual(["allow_once", "allow_always", "reject_once"]);
  // An ask no tool_start announced is self-contained: its own tool call, with words.
  expect(options.toolCall).toMatchObject({
    toolCallId: "acp-1-ask-1",
    title: "write a.txt",
    kind: "other",
  });

  expect(permissionOutcome({ outcome: { outcome: "selected", optionId: "once" } })).toEqual({
    allowed: true,
    scope: "once",
  });
  expect(permissionOutcome({ outcome: { outcome: "selected", optionId: "session" } })).toEqual({
    allowed: true,
    scope: "session",
  });
  expect(permissionOutcome({ outcome: { outcome: "selected", optionId: "deny" } })).toEqual({
    allowed: false,
  });
  expect(permissionOutcome({ outcome: { outcome: "cancelled" } })).toEqual(DISMISSED);
});

test("outOfTurn is a notice only for a client that declared notices, else a message", () => {
  expect(outOfTurn("hi", newMapState(true))).toMatchObject({
    sessionUpdate: "notice",
    message: "hi",
  });
  expect(outOfTurn("hi", newMapState(false))).toMatchObject({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "hi" },
  });
});

test("sessionInfoOf: the daemon's entry in ACP's shape, untrusted-safe", () => {
  const info = sessionInfoOf({
    sessionId: "uid-1",
    title: "fix\nthe bug\u0007now",
    cwd: "/work/project",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    running: false,
    attached: 1,
    archived: false,
  });
  expect(info.sessionId).toBe("uid-1");
  expect(info.cwd).toBe("/work/project");
  expect(info.title).toBe("fix the bug now");
  expect(info.updatedAt).toBe("2023-11-14T22:13:20.000Z");
  // A session with no title yet keeps ACP's optional field absent. (The
  // daemon's own type requires a title; the adapter is untrusted-safe anyway.)
  expect(
    sessionInfoOf({
      sessionId: "uid-2",
      cwd: "/w",
      createdAt: 0,
      updatedAt: 0,
      running: false,
      attached: 0,
      archived: true,
    } as unknown as Parameters<typeof sessionInfoOf>[0]).title,
  ).toBeUndefined();
});

test("activityLine: one line per out-of-turn fact (F12)", () => {
  expect(
    activityLine({
      kind: "job_end",
      exit: {
        jobId: "j1",
        command: "npm test",
        status: "exited",
        exitCode: 2,
      },
    }),
  ).toContain("j1");
  expect(
    activityLine({
      kind: "closed",
      reason: "closed",
    }),
  ).toContain("closed");
  expect(activityLine({ kind: "closed", reason: "deleted" })).toContain("deleted");
  expect(activityLine({ kind: "closed", reason: "gone" })).toContain("gone");
});
