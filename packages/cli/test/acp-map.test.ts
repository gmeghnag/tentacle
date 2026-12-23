import { expect, test } from "bun:test";
/**
 * `acp-map.ts` (acp-adapter-daemon step 5): every shape decision, table-tested
 * both directions. Pure — no SDK connection, no daemon, no clock.
 */
import {
  type AskView,
  DISMISSED,
  type PermissionRequest,
  standardOptions,
  wireOption,
} from "@tentacle/core";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_IMAGE_BYTES,
  type ModelsResult,
} from "@tentacle/protocol";
import {
  activityLine,
  agentInfo,
  childSessionId,
  childStopReason,
  childUpdates,
  configOptions,
  diffBlocks,
  editorOptions,
  eventToUpdates,
  historyUpdates,
  kindOf,
  localSessionInfoOf,
  locationsOf,
  mcpServersOf,
  modeOf,
  modeState,
  modelPickOf,
  newMapState,
  noticesAdvertised,
  outOfTurn,
  permissionOutcome,
  permissionRequest,
  promptParts,
  sessionInfoOf,
  settleChildren,
  stopReasonOf,
  subagentsAdvertised,
} from "../src/acp-map.ts";

test("agentInfo advertises v1 with load, images yes, audio no", () => {
  const info = agentInfo("1.2.3");
  expect(info.protocolVersion).toBe(1);
  expect(info.agentInfo?.name).toBe("tentacle");
  expect(info.agentInfo?.version).toBe("1.2.3");
  // v2e: `session/load` replays the transcript before its answer (this SDK
  // declares it through `loadSession`; it has no `load` session capability).
  expect(info.agentCapabilities?.loadSession).toBe(true);
  // v1b: list/resume/close, each `{}` = supported.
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

const viewOf = (request: PermissionRequest): AskView => ({
  options: standardOptions(request).map(wireOption),
  undrawn: 0,
});
const chosen = (optionId: string) => ({ outcome: { outcome: "selected" as const, optionId } });
const drawnOf = (view: AskView) =>
  editorOptions(view).options.map((o) => [o.optionId, o.name, o.kind]);
const WRITE: PermissionRequest = {
  tool: "fs_write",
  level: "ask",
  title: "write a.txt",
  input: { path: "a.txt" },
};

test("the frame carries the options it is given, and its own tool call", () => {
  const view = viewOf(WRITE);
  const frame = permissionRequest(
    "acp-1",
    WRITE,
    "acp-1-ask-1",
    new Map(),
    editorOptions(view).options,
  );
  expect(frame.sessionId).toBe("acp-1");
  expect(frame.options.map((o) => o.optionId)).toEqual([
    "allow_once",
    "allow_always",
    "reject_once",
  ]);
  // An ask no tool_start announced is self-contained: its own tool call, with words.
  expect(frame.toolCall).toMatchObject({
    toolCallId: "acp-1-ask-1",
    title: "write a.txt",
    kind: "other",
  });
});

test("every standard set: the daemon's ids and words, ACP kinds, no reply", () => {
  expect(drawnOf(viewOf(WRITE))).toEqual([
    ["allow_once", "Allow once", "allow_once"],
    ["allow_always", "Allow for the rest of this session", "allow_always"],
    ["reject_once", "Deny", "reject_once"],
  ]);
  expect(drawnOf(viewOf({ ...WRITE, kind: "container_share" }))).toEqual([
    ["share_link", "Share with a secret link", "allow_once"],
    ["share_public", "Share PUBLICLY: anyone with the address", "allow_once"],
    ["reject_once", "Deny", "reject_once"],
  ]);
  expect(drawnOf(viewOf({ ...WRITE, kind: "desktop_action", desktopLease: true }))).toEqual([
    ["allow_once", "Allow once", "allow_once"],
    ["desktop_lease", "Allow 10 min", "allow_once"],
    ["reject_once", "Deny", "reject_once"],
  ]);
  expect(drawnOf(viewOf({ ...WRITE, kind: "app_publish", appSync: true }))).toEqual([
    ["allow_once", "Allow once", "allow_once"],
    ["app_sync", "Allow & keep updated", "allow_always"],
    ["reject_once", "Deny", "reject_once"],
  ]);
  // No tool-supplied options (a pod's raw ask): any tool ask's set (browser-asks-simplify D2).
  expect(drawnOf(viewOf({ ...WRITE, kind: "browser_action" }))).toEqual([
    ["allow_once", "Allow once", "allow_once"],
    ["allow_always", "Allow for the rest of this session", "allow_always"],
    ["reject_once", "Deny", "reject_once"],
  ]);
});

test("the quick allow is listed first; danger is left out and said", () => {
  const view: AskView = {
    options: [
      { optionId: "wide", name: "Wide", role: "allow" },
      { optionId: "never", name: "Never", role: "deny", lasting: true },
      { optionId: "risk", name: "Risk", role: "allow", danger: { risk: "r" } },
      { optionId: "narrow", name: "Narrow", role: "allow", quick: true },
    ],
    undrawn: 0,
  };
  expect(drawnOf(view)).toEqual([
    ["narrow", "Narrow", "allow_once"],
    ["wide", "Wide", "allow_once"],
    ["never", "Never", "reject_always"],
  ]);
  expect(editorOptions(view).risky).toBe(true);
  expect(editorOptions(viewOf(WRITE)).risky).toBe(false);
});

test("hostile labels are cleaned, bounded and numbered", () => {
  const name = `\u001b[2J\u202e${"x".repeat(200)}`;
  const names = editorOptions({
    options: [
      { optionId: "a", name, role: "allow" },
      { optionId: "b", name, role: "allow" },
    ],
    undrawn: 0,
  }).options.map((o) => o.name);
  expect(new Set(names).size).toBe(2);
  for (const n of names) {
    expect(n.length).toBeLessThanOrEqual(80);
    expect(n).not.toContain("\u001b");
    expect(n).not.toContain("\u202e");
  }
  expect(names[1]?.endsWith(" (2)")).toBe(true);
});

test("an editor's answer: the listed id by role; anything else refuses", () => {
  const view = viewOf({ ...WRITE, kind: "container_share" });
  expect(permissionOutcome(view, chosen("share_public"))).toEqual({
    allowed: true,
    scope: "once",
    optionId: "share_public",
  });
  expect(permissionOutcome(view, chosen("reject_once"))).toEqual({
    allowed: false,
    optionId: "reject_once",
  });
  // Not listed: the reply (not drawn) and an id nobody offered.
  expect(permissionOutcome(view, chosen("reply"))).toEqual({ allowed: false });
  expect(permissionOutcome(view, chosen("session"))).toEqual({ allowed: false });
  expect(permissionOutcome(view, { outcome: { outcome: "cancelled" } })).toEqual(DISMISSED);
});

test("nothing to list: a reply and a danger allow only", () => {
  const view: AskView = {
    options: [
      { optionId: "risk", name: "Risk", role: "allow", danger: { risk: "r" } },
      { optionId: "reply", name: "Talk", role: "reply" },
    ],
    undrawn: 0,
  };
  expect(editorOptions(view)).toEqual({ options: [], risky: true });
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

// ---------------------------------------------------------------------------
// v2d — sub-agents as ACP child sessions (only for a client that declared
// `subagents`; the flag off is pinned by the tests above).
// ---------------------------------------------------------------------------
test("v2d: a declared client's child is announced, then referenced by a session block", () => {
  const state = newMapState(false, undefined, true, "s1");
  expect(
    eventToUpdates(
      { type: "subagent_start", id: "c1", agentType: "explore", description: "find x" },
      state,
    ),
  ).toEqual([
    {
      sessionUpdate: "subagent_update",
      sessionId: "s1.sa.c1",
      title: "explore",
      description: "find x",
      state: { state: "running" },
    },
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      content: [{ type: "session", sessionId: "s1.sa.c1" }],
    },
  ]);
});

const startEvent = {
  type: "subagent_start",
  id: "c1",
  agentType: "explore",
  description: "find x",
} as const;

test("v2d: the capability is declared-only (never a null/absent one)", () => {
  expect(subagentsAdvertised(undefined)).toBe(false);
  expect(subagentsAdvertised({})).toBe(false);
  expect(subagentsAdvertised({ subagents: null })).toBe(false);
  expect(subagentsAdvertised({ subagents: {} })).toBe(true);
});

test("v2d off: the four sub-agent events keep today's v1 shapes, byte for byte", () => {
  const state = newMapState(false);
  expect(eventToUpdates(startEvent, state)).toEqual([]);
  expect(eventToUpdates({ type: "subagent_tool", id: "c1", label: "fs_read a.ts" }, state)).toEqual(
    [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "fs_read a.ts" } }],
      },
    ],
  );
  expect(
    eventToUpdates({ type: "subagent_end", id: "c1", toolUses: 1, stopReason: "end_turn" }, state),
  ).toEqual([
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      content: [
        {
          type: "content",
          content: { type: "text", text: "sub-agent ended (end_turn) · 1 tool use" },
        },
      ],
    },
  ]);
  expect(childUpdates({ type: "subagent_tool", id: "c1", label: "x" }, state)).toEqual([]);
  expect(settleChildren(state, "end_turn")).toEqual([]);
  expect(state.children.size).toBe(0);
});

test("v2d: the parent call turns in_progress while the label goes to the child session", () => {
  const state = newMapState(false, undefined, true, "s1");
  eventToUpdates(startEvent, state);
  const tool = { type: "subagent_tool", id: "c1", label: "fs_read a.ts" } as const;
  expect(eventToUpdates(tool, state)).toEqual([
    { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress" },
  ]);
  expect(childUpdates(tool, state)).toEqual([
    {
      sessionId: "s1.sa.c1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "fs_read a.ts\n" },
      },
    },
  ]);
});

test("v2d: every child stop reason maps to ACP's own vocabulary", () => {
  expect(childStopReason("end_turn")).toBe("end_turn");
  expect(childStopReason("cancelled")).toBe("cancelled");
  expect(childStopReason("max_iterations")).toBe("max_turn_requests");
  expect(childStopReason("max_token_budget")).toBe("max_tokens");
  expect(childStopReason("error")).toEqual({ stopReason: "error" });
  expect(childStopReason("weird")).toBe("weird");

  for (const reason of ["end_turn", "cancelled", "max_iterations", "max_token_budget", "error"]) {
    const state = newMapState(false, undefined, true, "s1");
    eventToUpdates(startEvent, state);
    const out = eventToUpdates(
      { type: "subagent_end", id: "c1", toolUses: 2, stopReason: reason },
      state,
    );
    expect(out[0]).toMatchObject({
      sessionUpdate: "subagent_update",
      sessionId: "s1.sa.c1",
      state: { state: "idle", stopReason: childStopReason(reason) },
    });
    // The v1 summary line stays on the parent call, untouched.
    expect(out[1]).toMatchObject({ sessionUpdate: "tool_call_update", toolCallId: "c1" });
    expect(JSON.stringify(out[1])).toContain(`sub-agent ended (${reason}) · 2 tool uses`);
  }
});

test("v2d: a child moved to the background stays running until its own exit", () => {
  const state = newMapState(false, undefined, true, "s1");
  eventToUpdates(startEvent, state);
  expect(
    eventToUpdates(
      { type: "subagent_end", id: "c1", toolUses: 1, stopReason: "end_turn", agentId: "sa-1" },
      state,
    ),
  ).toHaveLength(1);
  expect(state.children.get("c1")?.background).toBe("sa-1");
  expect(state.byAgentId.get("sa-1")).toBe("c1");
  // A settled foreground child would be idled here; a backgrounded one is not.
  expect(settleChildren(state, "cancelled")).toEqual([]);

  const exit = eventToUpdates(
    {
      type: "background_exit",
      jobId: "sa-1",
      command: "",
      status: "done",
      exitCode: 0,
      agent: { stopReason: "end_turn", toolUses: 1 },
    },
    state,
  );
  expect(exit[0]).toMatchObject({
    sessionUpdate: "subagent_update",
    sessionId: "s1.sa.c1",
    state: { state: "idle", stopReason: "end_turn" },
  });
  // F12: the out-of-turn line is kept (a message without `notices`).
  expect(exit[1]).toMatchObject({ sessionUpdate: "agent_message_chunk" });
  expect(state.byAgentId.has("sa-1")).toBe(false);
});

test("v2d: an end/exit for an unknown id is the v1 line only, never a throw", () => {
  const state = newMapState(false, undefined, true, "s1");
  expect(
    eventToUpdates(
      { type: "subagent_end", id: "ghost", toolUses: 0, stopReason: "end_turn" },
      state,
    ),
  ).toHaveLength(1);
  expect(
    eventToUpdates(
      { type: "background_exit", jobId: "sa-9", command: "", status: "done", exitCode: 0 },
      state,
    ),
  ).toHaveLength(1);
  expect(childUpdates({ type: "subagent_tool", id: "ghost", label: "x" }, state)).toEqual([]);
});

test("v2d: a duplicate start is an upsert with the same child id", () => {
  const state = newMapState(false, undefined, true, "s1");
  eventToUpdates(startEvent, state);
  const second = eventToUpdates(startEvent, state);
  expect(second).toHaveLength(2);
  expect(second[0]).toMatchObject({ sessionUpdate: "subagent_update", sessionId: "s1.sa.c1" });
  expect(state.children.size).toBe(1);
});

test("v2d: hostile agentType/description/label are made one line before the wire", () => {
  const state = newMapState(false, undefined, true, "s1");
  const out = eventToUpdates(
    {
      type: "subagent_start",
      id: "c1",
      agentType: "explore\n\u001b[31mevil",
      description: "find \u202ex",
    },
    state,
  );
  const update = out[0] as { title?: string; description?: string };
  expect(update.title).not.toContain("\n");
  expect(update.title).not.toContain("\u001b");
  expect(update.description).not.toContain("\u202e");
  const child = childUpdates({ type: "subagent_tool", id: "c1", label: "a\nb\u001b" }, state);
  const text = (child[0]?.update as { content?: { text?: string } }).content?.text ?? "";
  expect(text).toBe("a b\n");
});

test("v2d: the child map is bounded at 64, evicting the oldest settled child", () => {
  const state = newMapState(false, undefined, true, "s1");
  for (let i = 1; i <= 64; i++) {
    eventToUpdates({ ...startEvent, id: `c${i}` }, state);
  }
  expect(state.children.size).toBe(64);
  eventToUpdates({ type: "subagent_end", id: "c1", toolUses: 0, stopReason: "end_turn" }, state);
  eventToUpdates({ ...startEvent, id: "c65" }, state);
  expect(state.children.size).toBe(64);
  expect(state.children.has("c1")).toBe(false);
  expect(state.children.has("c65")).toBe(true);
});

test("v2d: a child id can never be mistaken for a tentacle uid and is never announced", () => {
  const uid = crypto.randomUUID();
  const state = newMapState(false, undefined, true, uid);
  eventToUpdates(startEvent, state);
  const child = childSessionId(state, "c1");
  expect(child).toBe(`${uid}.sa.c1`);
  expect(child).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  expect(state.announced.has(child)).toBe(false);
});

test("v2d: settleChildren idles only the open foreground children, once", () => {
  const state = newMapState(false, undefined, true, "s1");
  eventToUpdates({ ...startEvent, id: "c1" }, state);
  eventToUpdates({ ...startEvent, id: "c2" }, state);
  // c2 moved to the background: the turn's end must not idle it.
  eventToUpdates(
    { type: "subagent_end", id: "c2", toolUses: 0, stopReason: "end_turn", agentId: "sa-2" },
    state,
  );
  const settled = settleChildren(state, "cancelled");
  expect(settled).toHaveLength(1);
  expect(settled[0]).toMatchObject({
    sessionId: "s1.sa.c1",
    update: { sessionUpdate: "subagent_update", state: { state: "idle", stopReason: "cancelled" } },
  });
  expect(settleChildren(state, "cancelled")).toEqual([]);
});

test("v2e: the switch is two modes (OD1) and back", () => {
  expect(modeState(false)).toMatchObject({
    currentModeId: "default",
    availableModes: [{ id: "default" }, { id: "auto-accept" }],
  });
  expect(modeState(true).currentModeId).toBe("auto-accept");
  expect(modeOf("default")).toBe(false);
  expect(modeOf("auto-accept")).toBe(true);
  expect(modeOf("plan")).toBeUndefined();
});

const catalogue = {
  start: { model: "gpt-x", contextWindow: 128000 },
  entries: [{ name: "fast", model: "gpt-x", contextWindow: 32000 }],
  active: null,
  groups: [
    {
      state: "ok" as const,
      provider: "acme",
      local: false as const,
      models: [{ id: "m1" }, { id: "m2", alias: "big" }],
    },
  ],
  activeTarget: { provider: "acme", id: "m1" },
} satisfies ModelsResult;

test("v2e OD2: configOptions carries the switch and (daemon only) the model", () => {
  const daemon = configOptions(true, catalogue);
  expect(daemon[0]).toMatchObject({
    id: "mode",
    category: "mode",
    type: "select",
    currentValue: "auto-accept",
  });
  const model = daemon[1] as {
    id: string;
    currentValue: string;
    options: readonly { group?: string; value?: string; options?: readonly { value: string }[] }[];
  };
  expect(model.id).toBe("model");
  // currentValue follows activeTarget.
  expect(model.currentValue).toBe("acme/m1");
  const configured = model.options[0]?.options ?? [];
  expect(configured.map((o) => o.value)).toEqual(["default", "fast"]);
  expect(model.options[1]).toMatchObject({
    group: "acme",
    options: [{ value: "acme/m1" }, { value: "acme/m2", name: "big (m2)" }],
  });
  // OD4: the local place advertises no model option.
  expect(configOptions(false, undefined).map((o) => o.id)).toEqual(["mode"]);
});

test("v2e: a selected model value the list does not carry is ADDED, never unlisted", () => {
  const models = { ...catalogue, activeTarget: { provider: "acme", id: "gone" } } as ModelsResult;
  const model = configOptions(false, models)[1] as {
    currentValue: string;
    options: readonly { options?: readonly { value: string }[] }[];
  };
  expect(model.currentValue).toBe("acme/gone");
  expect(model.options[0]?.options?.map((o) => o.value)).toContain("acme/gone");
});

test("v2e: currentValue follows the ACTIVE entry, not the start (Review round 1)", () => {
  // Switched to an entry, on a session whose start is a discovered id: the
  // active entry wins (the design: currentValue follows `active`/`activeTarget`).
  const models = {
    ...catalogue,
    active: "fast",
    activeTarget: undefined,
    startTarget: { provider: "acme", id: "m1" },
  } as ModelsResult;
  const model = configOptions(false, models)[1] as { currentValue: string };
  expect(model.currentValue).toBe("fast");
  // A null active keeps the start (the entry it names), as before.
  const startEntry = {
    ...catalogue,
    active: null,
    activeTarget: undefined,
    start: { model: "gpt-x", contextWindow: 128000, entry: "fast" },
  } as ModelsResult;
  expect((configOptions(false, startEntry)[1] as { currentValue: string }).currentValue).toBe(
    "fast",
  );
});

test("v2e: modelPickOf maps every listed shape, and nothing else", () => {
  expect(modelPickOf("default", catalogue)).toBeNull();
  expect(modelPickOf("fast", catalogue)).toBe("fast");
  expect(modelPickOf("acme/m2", catalogue)).toEqual({ provider: "acme", id: "m2" });
  expect(modelPickOf("other/m2", catalogue)).toBeUndefined();
  expect(modelPickOf("default", undefined)).toBeNull();
  expect(modelPickOf("fast", undefined)).toBeUndefined();
});

test("v2e: the replay is the same table as the live turn - one shape", () => {
  const state = newMapState(false);
  const updates = historyUpdates(
    [
      { role: "system", content: "the scaffold" },
      {
        role: "user",
        content: "hello",
        attachments: [{ id: "a1", mimeType: "image/png", size: 3 }],
      },
      {
        role: "assistant",
        content: "checking",
        reasoning: {
          source: "openai",
          body: { format: "openai", field: "reasoning", text: "think" },
        },
        toolCalls: [{ id: "c1", name: "fs_read", arguments: '{"path":"a.ts"}' }],
      },
      { role: "tool", content: "the file", toolCallId: "c1" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c2", name: "fs_write", arguments: "{}" }],
      },
      { role: "tool", content: "boom", toolCallId: "c2", isError: true },
    ],
    state,
  );
  expect(updates.map((u) => (u as { sessionUpdate: string }).sessionUpdate)).toEqual([
    "user_message_chunk",
    "agent_thought_chunk",
    "agent_message_chunk",
    "tool_call",
    "tool_call_update",
    "tool_call",
    "tool_call_update",
  ]);
  const user = updates[0] as { content: { text: string } };
  expect(user.content.text).toContain("hello");
  expect(user.content.text).toContain("[1 image attached]");
  const call = updates[3] as { sessionUpdate: string; toolCallId: string; name: string };
  expect(call.toolCallId).toBe("c1");
  expect(call.name).toBe("fs_read");
  // The replay's own calls are announced: an ask that cites one finds it.
  expect(state.announced.has("c1")).toBe(true);
  const failed = updates[6] as { status: string; rawOutput?: { tool?: string; isError?: boolean } };
  expect(failed.status).toBe("failed");
  expect(failed.rawOutput).toMatchObject({ tool: "fs_write", isError: true });
});

const chunkTexts = (updates: unknown[]): string =>
  updates.map((u) => (u as { content: { text: string } }).content.text).join("");

test("streamed text and reasoning keep their spaces and newlines across deltas", () => {
  const deltas = ["Ecco", " cosa", " vedo\n\n", "**Cartelle:**"];
  const state = newMapState(false);
  const text = deltas.flatMap((delta) => eventToUpdates({ type: "text", delta }, state));
  expect(chunkTexts(text)).toBe("Ecco cosa vedo\n\n**Cartelle:**");
  const thought = deltas.flatMap((delta) => eventToUpdates({ type: "reasoning", delta }, state));
  expect(thought.every((u) => u.sessionUpdate === "agent_thought_chunk")).toBe(true);
  expect(chunkTexts(thought)).toBe("Ecco cosa vedo\n\n**Cartelle:**");
});

test("streamed text drops control and bidi characters but keeps newline and tab", () => {
  const out = eventToUpdates(
    { type: "text", delta: "a‮b​c\u001bd\u0085e\rf\u007fg\nh\ti" },
    newMapState(false),
  );
  expect(chunkTexts(out)).toBe("abcdefg\nh\ti");
});

test("a delta of only a bidi character emits nothing; a long delta is whole", () => {
  const state = newMapState(false);
  expect(eventToUpdates({ type: "text", delta: "‮" }, state)).toEqual([]);
  expect(eventToUpdates({ type: "reasoning", delta: "​" }, state)).toEqual([]);
  const long = "x".repeat(5000);
  expect(chunkTexts(eventToUpdates({ type: "text", delta: long }, newMapState(false)))).toBe(long);
});

test("history replay keeps newlines of user and assistant messages", () => {
  const out = historyUpdates(
    [
      { role: "user", content: "one\ntwo" },
      { role: "assistant", content: "a\n\nb" },
    ],
    newMapState(false),
  );
  const user = out.find((u) => u.sessionUpdate === "user_message_chunk");
  expect(user).toMatchObject({ content: { text: "one\ntwo" } });
  const assistant = out.find((u) => u.sessionUpdate === "agent_message_chunk");
  expect(assistant).toMatchObject({ content: { text: "a\n\nb" } });
});

test("out-of-turn text and the context note stay one capped line", () => {
  const long = `a\nb ${"y".repeat(2000)}`;
  const update = outOfTurn(long, newMapState(false)) as { content: { text: string } };
  expect(update.content.text).not.toContain("\n");
  expect(update.content.text.length).toBeLessThanOrEqual(1000);
  const note = eventToUpdates({ type: "context_note", text: long } as never, newMapState(false));
  expect(chunkTexts(note)).not.toContain("\n");
  expect(chunkTexts(note).length).toBeLessThanOrEqual(1000);
});
