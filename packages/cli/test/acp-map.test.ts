import { expect, test } from "bun:test";
/**
 * `acp-map.ts` (acp-adapter-daemon step 5): every shape decision, table-tested
 * both directions. Pure — no SDK connection, no daemon, no clock.
 */
import { DISMISSED } from "@tentacle/core";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_IMAGE_BYTES } from "@tentacle/protocol";
import {
  activityLine,
  agentInfo,
  diffBlocks,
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
  promptParts,
  sessionInfoOf,
  stopReasonOf,
} from "../src/acp-map.ts";

test("agentInfo advertises v1 with no load, images yes, audio no", () => {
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
    image: true,
    audio: false,
    embeddedContext: true,
  });
  expect(info.authMethods).toEqual([]);
});

test("agentInfo per place (acp-in-process): only --local advertises the editor's MCP", () => {
  expect(agentInfo("1", "daemon").agentCapabilities?.mcpCapabilities).toBeUndefined();
  expect(agentInfo("1").agentCapabilities?.mcpCapabilities).toBeUndefined();
  // The image capability does not depend on the place.
  expect(agentInfo("1", "local").agentCapabilities?.promptCapabilities?.image).toBe(true);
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

test("promptParts flattens text and an embedded resource, keeping a prompt's images", () => {
  expect(promptParts([{ type: "text", text: "hello" }])).toEqual({
    ok: true,
    text: "hello",
    images: [],
  });
  expect(
    promptParts([
      { type: "text", text: "look:" },
      {
        type: "resource",
        resource: { uri: "file:///a.md", text: "# a", mimeType: "text/markdown" },
      },
    ]),
  ).toEqual({ ok: true, text: "look:\n# a", images: [] });
  // A leading `/name` is the skill, and it is not part of the words.
  expect(promptParts([{ type: "text", text: "/review the diff" }])).toEqual({
    ok: true,
    text: "the diff",
    skill: "review",
    images: [],
  });
  expect(promptParts([])).toEqual({ ok: false, what: "an empty prompt" });
});

// acp-images: an `image` block's bytes, checked in the pure module — a refusal
// costs the daemon zero frames (mutation: drop the mime check or the size
// estimate → the matching case below turns green-but-wrong/red).
test("promptParts decodes an image and keeps the text beside it", () => {
  const parsed = promptParts([
    { type: "text", text: "what is this?" },
    { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
  ]);
  if (!parsed.ok) {
    throw new Error(`refused: ${parsed.what}`);
  }
  expect(parsed.text).toBe("what is this?");
  expect(parsed.images).toHaveLength(1);
  expect(parsed.images[0]?.mimeType).toBe("image/png");
  expect([...(parsed.images[0]?.bytes ?? [])]).toEqual([...Buffer.from("iVBORw0KGgo=", "base64")]);
  expect(parsed.images[0]?.bytes).toHaveLength(8);
});

test("promptParts accepts an image-only prompt (no empty text block is invented)", () => {
  expect(
    promptParts([{ type: "image", mimeType: "image/jpeg", data: "iVBORw0KGgo=" }]),
  ).toMatchObject({ ok: true, text: "" });
});

test("promptParts refuses a bad image by name, and an audio/binary block as before", () => {
  const bad = (block: object): string => {
    const parsed = promptParts([block as never]);
    return parsed.ok ? "" : parsed.what;
  };
  // An unsupported type names itself and what is supported.
  expect(bad({ type: "image", mimeType: "image/bmp", data: "iVBORw0KGgo=" })).toContain(
    "an image of type image/bmp; supported: image/png, image/jpeg, image/gif, image/webp",
  );
  // Not base64: a bad alphabet, and a length that is not whole 4-character groups.
  expect(bad({ type: "image", mimeType: "image/png", data: "AA*A" })).toContain("not base64");
  expect(bad({ type: "image", mimeType: "image/png", data: "iVBORw0KGgo" })).toContain(
    "not base64",
  );
  // No bytes at all is not an empty prompt: it names the image.
  expect(bad({ type: "image", mimeType: "image/png", data: "" })).toContain(
    "an empty image/png image",
  );
  // The size comes from the base64 LENGTH, before any decode.
  const huge = "A".repeat(Math.ceil(((MAX_IMAGE_BYTES + 3) * 4) / 3 / 4) * 4);
  expect(bad({ type: "image", mimeType: "image/png", data: huge })).toContain(
    "over the 15 MB limit",
  );
  // One image too many: refused as a count, naming the cap.
  const six = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 1 }, () => ({
    type: "image" as const,
    mimeType: "image/png",
    data: "iVBORw0KGgo=",
  }));
  expect(promptParts(six)).toEqual({
    ok: false,
    what: "6 images (at most 5 per prompt)",
  });
  expect(promptParts([{ type: "audio", mimeType: "audio/wav", data: "AAA" }])).toEqual({
    ok: false,
    what: "an audio block",
  });
  expect(
    promptParts([
      {
        type: "resource",
        resource: { uri: "file:///a.png", blob: "AAA", mimeType: "image/png" },
      },
    ]),
  ).toEqual({ ok: false, what: "a binary resource" });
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

// ---- acp-diffs: `oldText`/`newText` rebuilt from the patch hunks ------------

const HDR =
  "Index: a.ts\n===================================================================\n--- a.ts\t\n+++ a.ts\t\n";
const diffResult = (patch: string, path = "a.ts") => ({
  type: "tool_result" as const,
  id: "t1",
  name: "fs_edit",
  result: {
    content: "edited",
    details: { kind: "diff" as const, path, patch, added: 1, removed: 1 },
  },
});
const MOD = `${HDR}@@ -1,3 +1,3 @@\n x\n-y\n+Y\n z\n`;
const contentOf = (u: unknown): unknown[] => (u as { content: unknown[] }).content;

test("tool_result with diff details: diff block first, text block last", () => {
  const out = eventToUpdates(diffResult(MOD), newMapState(false, undefined));
  const content = contentOf(out[0]);
  expect(content[0]).toEqual({
    type: "diff",
    path: "a.ts",
    oldText: "x\ny\nz\n",
    newText: "x\nY\nz\n",
  });
  expect(content[content.length - 1]).toEqual({
    type: "content",
    content: { type: "text", text: "edited" },
  });
  expect(content.length).toBe(2);
});

test("diffBlocks: modification hunk gives the exact old/new regions", () => {
  expect(diffBlocks("a.ts", MOD)).toEqual([
    { type: "diff", path: "a.ts", oldText: "x\ny\nz\n", newText: "x\nY\nz\n" },
  ]);
});

test("diffBlocks: two hunks are two blocks, in order", () => {
  const patch = `${HDR}@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -10,2 +10,2 @@\n c\n-d\n+D\n`;
  expect(diffBlocks("a.ts", patch)).toEqual([
    { type: "diff", path: "a.ts", oldText: "a\nb\n", newText: "A\nb\n" },
    { type: "diff", path: "a.ts", oldText: "c\nd\n", newText: "c\nD\n" },
  ]);
});

test("diffBlocks: create omits oldText; delete-only has empty newText", () => {
  const create = diffBlocks("a.ts", `${HDR}@@ -0,0 +1,2 @@\n+one\n+two\n`);
  expect(create).toEqual([{ type: "diff", path: "a.ts", newText: "one\ntwo\n" }]);
  expect("oldText" in (create[0] ?? {})).toBe(false);
  expect(diffBlocks("a.ts", `${HDR}@@ -1,2 +0,0 @@\n-one\n-two\n`)).toEqual([
    { type: "diff", path: "a.ts", oldText: "one\ntwo\n", newText: "" },
  ]);
});

test("diffBlocks: no-newline-at-EOF markers strip the side they follow", () => {
  const newSide = `${HDR}@@ -1,3 +1,4 @@\n x\n-y\n+Y\n z\n+w\n\\ No newline at end of file\n`;
  expect(diffBlocks("a.ts", newSide)).toEqual([
    { type: "diff", path: "a.ts", oldText: "x\ny\nz\n", newText: "x\nY\nz\nw" },
  ]);
  const oldSide = `${HDR}@@ -1,2 +1,2 @@\n x\n-y\n\\ No newline at end of file\n+y\n`;
  expect(diffBlocks("a.ts", oldSide)).toEqual([
    { type: "diff", path: "a.ts", oldText: "x\ny", newText: "x\ny\n" },
  ]);
  const both = `${HDR}@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n`;
  expect(diffBlocks("a.ts", both)).toEqual([
    { type: "diff", path: "a.ts", oldText: "a", newText: "b" },
  ]);
  const ctx = `${HDR}@@ -1,1 +1,1 @@\n z\n\\ No newline at end of file\n`;
  expect(diffBlocks("a.ts", ctx)).toEqual([
    { type: "diff", path: "a.ts", oldText: "z", newText: "z" },
  ]);
});

test("diffBlocks: CRLF keeps the carriage returns", () => {
  expect(diffBlocks("a.ts", `${HDR}@@ -1,2 +1,2 @@\n x\r\n-y\r\n+Y\r\n`)).toEqual([
    { type: "diff", path: "a.ts", oldText: "x\r\ny\r\n", newText: "x\r\nY\r\n" },
  ]);
});

test("diffBlocks: a content line that looks like a header is content (counts bound the walk)", () => {
  const patch = `${HDR}@@ -1,2 +1,2 @@\n-++ b\n+++ c\n k\n`;
  expect(diffBlocks("a.ts", patch)).toEqual([
    { type: "diff", path: "a.ts", oldText: "++ b\nk\n", newText: "++ c\nk\n" },
  ]);
});

test("diffBlocks: patches it cannot parse give no block", () => {
  for (const bad of [
    "",
    "not a patch\n",
    `${HDR}`,
    `${HDR}@@ nonsense @@\n x\n`,
    `${HDR}@@ -1,3 +1,3 @@\n x\n-y\n`,
    `${HDR}@@ -1,2 +1,2 @@\n x\n?y\n`,
    `${HDR}@@ -a,b +c,d @@\n x\n`,
  ]) {
    expect(diffBlocks("a.ts", bad)).toEqual([]);
  }
  const out = eventToUpdates(diffResult("garbage"), newMapState(false, undefined));
  expect(contentOf(out[0])).toEqual([
    { type: "content", content: { type: "text", text: "edited" } },
  ]);
});

test("diff over the size cap: no blocks, the text block says so", () => {
  const big = "x".repeat(300 * 1024);
  const out = eventToUpdates(
    diffResult(`${HDR}@@ -0,0 +1,1 @@\n+${big}\n`),
    newMapState(false, undefined),
  );
  const content = contentOf(out[0]) as { type: string; content?: { text: string } }[];
  expect(content.some((b) => b.type === "diff")).toBe(false);
  expect(content[content.length - 1]?.content?.text).toContain("diff omitted (");
  expect(content[content.length - 1]?.content?.text.startsWith("edited")).toBe(true);
});

test("results without diff details map exactly as before", () => {
  const plain = eventToUpdates(
    { type: "tool_result", id: "t1", name: "x", result: { content: "ok" } },
    newMapState(false, undefined),
  );
  expect(contentOf(plain[0])).toEqual([{ type: "content", content: { type: "text", text: "ok" } }]);
});

test("the diff's path is sanitised like every daemon-sourced string", () => {
  const out = eventToUpdates(diffResult(MOD, "a\u001b[31m.ts"), newMapState(false, undefined));
  const first = contentOf(out[0])[0] as { path: string };
  expect(first.path).not.toContain("\u001b");
});
