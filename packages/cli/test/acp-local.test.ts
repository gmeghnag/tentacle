/**
 * docs/feat/acp-in-process.md — `tentacle acp --local`: the ACP editor's
 * sessions run IN this process (the one-shot's stack, generalised) and are
 * saved on the laptop. A fake editor speaks raw NDJSON (`fakeEditor`); the
 * model is scripted per session; the store, the broker and the agent are real.
 * Each test names the mutation that turns it red (AGENTS §9).
 */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SessionRecord, projectKey } from "@tentacle/agent";
import { loadConfig } from "@tentacle/config";
import type { StreamEvent } from "@tentacle/core";
import { LogSessionStore, encodeOwnerMarker } from "@tentacle/daemon";
import type { McpTransport } from "@tentacle/mcp";
import type { LocalPlaceDeps } from "../src/acp-local.ts";
import { acpMain } from "../src/acp.ts";
import type { TentacleConfig } from "../src/config.ts";
import type { SaveTarget } from "../src/session-saver.ts";
import {
  type FakeEditor,
  type Frame,
  Scripted,
  allowOnce,
  done,
  fakeEditor,
  initialize,
  prompt,
  text,
  writeCall,
} from "./acp-rig.ts";
import { saveFixture } from "./session-fixture.ts";

const roots: string[] = [];
let configDir: string;
let project: string;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "acp-local-"));
  roots.push(root);
  configDir = join(root, "config");
  project = join(root, "project");
  await mkdir(project, { recursive: true });
});

afterAll(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

/** The project's laptop session dir: `<configDir>/sessions/<projectKey(cwd)>/`. */
const sessionsDir = (): string => join(configDir, "sessions", projectKey(project));

/** The real loader on a temp config dir (no title call: the model is scripted). */
const configOf = async (
  cwd: string,
  patch: Partial<TentacleConfig> = {},
): Promise<TentacleConfig> => ({
  ...(await loadConfig({ cwd, configDir, scaffold: false, podDaemon: true, env: {} })),
  autoTitle: false,
  ...patch,
});

/** One `tentacle acp --local` process behind a fake editor. */
function startLocal(
  model: () => Scripted,
  options: {
    readonly local?: Omit<LocalPlaceDeps, "permissions" | "err" | "model">;
    readonly config?: Partial<TentacleConfig>;
  } = {},
): FakeEditor {
  return fakeEditor((stdio) =>
    acpMain({
      ...stdio,
      version: "1.2.3",
      place: "local",
      cwd: project,
      loadConfig: ({ cwd }) => configOf(cwd, options.config),
      local: { ...options.local, model },
    }),
  );
}

const newSession = (id: number, mcpServers: readonly object[] = []): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/new",
  params: { cwd: project, mcpServers },
});

/** `initialize` + `session/new`: the ACP session id. */
async function open(
  editor: FakeEditor,
  id = 2,
  mcpServers: readonly object[] = [],
): Promise<string> {
  await editor.send(initialize());
  await editor.reply(1);
  await editor.send(newSession(id, mcpServers));
  const reply = await editor.reply(id);
  const sessionId = reply.result?.sessionId;
  if (typeof sessionId !== "string") {
    throw new Error(`no session id: ${JSON.stringify(reply)}`);
  }
  return sessionId;
}

/** Every `outOfTurn` line this session was told (`agent_message_chunk` text). */
const linesOf = (editor: FakeEditor, sessionId: string): string[] =>
  editor.frames
    .filter((f) => f.method === "session/update" && f.params?.sessionId === sessionId)
    .map((f) => (f.params?.update as { content?: { text?: string } }).content?.text ?? "");

/** The wire index of the first update whose text contains `needle`. */
const indexOfChunk = (editor: FakeEditor, needle: string): number =>
  editor.frames.findIndex((f) =>
    ((f.params?.update as { content?: { text?: string } })?.content?.text ?? "").includes(needle),
  );

/** The wire index of a response, by request id. */
const indexOfReply = (editor: FakeEditor, id: number): number =>
  editor.frames.findIndex((f) => f.id === id && f.result !== undefined);

const load = (id: number, sessionId: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/load",
  params: { sessionId, cwd: project, mcpServers: [] },
});

const setMode = (id: number, sessionId: string, modeId: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/set_mode",
  params: { sessionId, modeId },
});

const setConfig = (id: number, sessionId: string, configId: string, value: unknown): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/set_config_option",
  params: { sessionId, configId, value },
});

test("initialize: --local advertises the editor's MCP (http, no sse)", async () => {
  const editor = startLocal(() => new Scripted([[done]]));
  await editor.send(initialize());
  const reply = await editor.reply(1);
  expect(reply.result?.agentCapabilities).toMatchObject({
    mcpCapabilities: { http: true, sse: false },
  });
  expect(await editor.close()).toBe(0);
});

test("JOURNEY: ask → approve in the editor → file written → EOF → saved → a new process lists, resumes, continues", async () => {
  // Process A: one turn that writes a file behind an ask.
  const a = startLocal(
    () =>
      new Scripted([
        [writeCall("c1", "out.txt", "hello from zed"), done],
        [text("written"), done],
      ]),
  );
  const sessionId = await open(a);
  await a.send(prompt(3, sessionId, "write out.txt"));
  // Mutation: give `createInProcessRuntime` a fresh `PermissionBroker()` (allow-all)
  // → no `session/request_permission` frame reaches the editor → red here.
  const ask = await a.frameOf("session/request_permission");
  expect(ask.params?.sessionId).toBe(sessionId);
  await a.send(allowOnce(ask.id));
  expect((await a.reply(3)).result?.stopReason).toBe("end_turn");
  expect(await readFile(join(project, "out.txt"), "utf8")).toBe("hello from zed");
  expect(await a.close()).toBe(0);

  // Saved on the laptop, under the ACP session id.
  // Mutation: `persist: false` in `createInProcessRuntime` → no file → red here.
  expect(await readdir(sessionsDir())).toContain(`${sessionId}.jsonl`);

  // Process B: list → resume (no replay) → continue with turn 1 in context.
  const model = new Scripted([[text("again"), done]]);
  const b = startLocal(() => model);
  await b.send(initialize());
  await b.reply(1);
  await b.send({ jsonrpc: "2.0", id: 2, method: "session/list", params: { cwd: project } });
  const listed = (await b.reply(2)).result?.sessions as {
    sessionId: string;
    updatedAt: string;
  }[];
  const entry = listed.find((s) => s.sessionId === sessionId);
  expect(entry?.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  await b.send({
    jsonrpc: "2.0",
    id: 3,
    method: "session/resume",
    params: { sessionId, cwd: project, mcpServers: [] },
  });
  expect((await b.reply(3)).result).toMatchObject({
    modes: { currentModeId: "default" },
    configOptions: [{ id: "mode" }],
  });
  // No replayed chunk of turn 1 (only the place line).
  expect(linesOf(b, sessionId).join("\n")).not.toContain("written");
  await b.send(prompt(4, sessionId, "and now?"));
  expect((await b.reply(4)).result?.stopReason).toBe("end_turn");
  const seen = JSON.stringify(model.seen[0]?.messages ?? []);
  expect(seen).toContain("write out.txt");
  expect(seen).toContain("written");
  expect(await b.close()).toBe(0);
}, 20000);

test("v2e: --local session/load replays the FILE's transcript, and only then answers", async () => {
  // Process A leaves a saved session: one turn, two messages on disk.
  const a = startLocal(() => new Scripted([[text("the answer"), done]]));
  const sessionId = await open(a);
  await a.send(prompt(3, sessionId, "first question"));
  expect((await a.reply(3)).result?.stopReason).toBe("end_turn");
  expect(await a.close()).toBe(0);

  const b = startLocal(() => new Scripted([[done]]));
  await b.send(initialize());
  await b.reply(1);
  await b.send(load(2, sessionId));
  const reply = await b.reply(2);
  // Mutation: `resume` in `acp-local.ts` passes no `record.messages` → nothing to
  // replay → the load waits its 5 s and says so → red here.
  const lines = linesOf(b, sessionId);
  expect(lines.join("\n")).toContain("first question");
  expect(lines.join("\n")).toContain("the answer");
  expect(indexOfChunk(b, "first question")).toBeLessThan(indexOfReply(b, 2));
  expect(indexOfChunk(b, "the answer")).toBeLessThan(indexOfReply(b, 2));
  expect(b.errors.join("\n")).not.toContain("did not arrive to replay");
  // ACP's load answer carries the state (no sessionId: the editor named it).
  expect(reply.result).toMatchObject({
    modes: { currentModeId: "default" },
    configOptions: [{ id: "mode" }],
  });
  expect(await b.close()).toBe(0);
}, 20000);

test("v2e: auto-accept in --local answers THIS editor's own ask — no dialog, the file written", async () => {
  const editor = startLocal(
    () =>
      new Scripted([
        [writeCall("c1", "auto.txt", "no dialog"), done],
        [text("written"), done],
      ]),
  );
  const sessionId = await open(editor);
  await editor.send(setMode(3, sessionId, "auto-accept"));
  expect((await editor.reply(3)).result).toEqual({});
  await editor.send(prompt(4, sessionId, "write auto.txt"));
  expect((await editor.reply(4)).result).toMatchObject({ stopReason: "end_turn" });
  // Mutation: drop the `autoApproves` check from the requester in `acp.ts` → the
  // ask reaches the editor (a `session/request_permission` frame) → red here.
  expect(editor.frames.some((f) => f.method === "session/request_permission")).toBe(false);
  expect(await readFile(join(project, "auto.txt"), "utf8")).toBe("no dialog");
  expect(await editor.close()).toBe(0);
}, 20000);

test("v2e: --local advertises no `model` option, and setting one is refused", async () => {
  const editor = startLocal(() => new Scripted([[done]]));
  const sessionId = await open(editor);
  const answer = editor.frames.find((f) => f.id === 2);
  const ids = ((answer?.result?.configOptions ?? []) as { id: string }[]).map((o) => o.id);
  // OD4: the in-process place switches no model, so the editor is offered none.
  // Mutation: drop the `place.kind === "local"` return in `refreshModels` → a
  // catalogue row appears (a switch that cannot work) → red here.
  expect(ids).toEqual(["mode"]);
  // …and nothing even asked the runtime for one (the guard, not a caught error).
  expect(editor.errors.join("\n")).not.toContain("model");
  await editor.send(setConfig(3, sessionId, "model", "other"));
  const refused = await editor.reply(3);
  // Mutation: drop the local guard in `setConfigOption` → -32603 (or a switch) → red.
  expect(refused.error?.code).toBe(-32602);
  expect(refused.error?.message).toContain("--local");
  expect(await editor.close()).toBe(0);
}, 20000);

const record = (id: string, updatedAt: number): SessionRecord => ({
  id,
  cwd: project,
  model: "m",
  createdAt: 1,
  updatedAt,
  title: { text: `title ${id.slice(0, 4)}`, source: "user" },
  messages: [{ role: "user", content: `hello ${id}` }],
});

test("ownership: a daemon-owned session is not listed, and its resume is refused untouched", async () => {
  const mine = "11111111-1111-4111-8111-111111111111";
  const hosted = "99999999-9999-4999-8999-999999999999";
  const store = new LogSessionStore(sessionsDir());
  await saveFixture(store, record(mine, 1000));
  await saveFixture(store, record(hosted, 9000));
  const sidecar = join(sessionsDir(), `${hosted}.state.json`);
  await writeFile(
    sidecar,
    encodeOwnerMarker({ id: hosted, host: "daemon", logHead: { seq: 1, id: "inc/1" } }),
  );
  await store.drain();
  const before = [await readFile(store.file(hosted)), await readFile(sidecar)];

  const editor = startLocal(() => new Scripted([[done]]));
  await editor.send(initialize());
  await editor.reply(1);
  await editor.send({ jsonrpc: "2.0", id: 2, method: "session/list", params: {} });
  const listed = (await editor.reply(2)).result?.sessions as {
    sessionId: string;
    title?: string;
  }[];
  // Mutation: drop the `ownerOf` filter in `acp-local.ts` → the daemon's is offered → red.
  expect(listed.map((s) => s.sessionId)).toEqual([mine]);
  expect(listed[0]?.title).toBe("title 1111");
  const resume = (id: number, sessionId: string): object => ({
    jsonrpc: "2.0",
    id,
    method: "session/resume",
    params: { sessionId, cwd: project, mcpServers: [] },
  });
  await editor.send(resume(3, hosted));
  const refused = await editor.reply(3);
  expect(refused.error?.code).toBe(-32603);
  expect(refused.error?.message).toContain("tentacle attach");
  expect([await readFile(store.file(hosted)), await readFile(sidecar)]).toEqual(before);
  // An unknown id is ACP's own "not found".
  await editor.send(resume(4, "22222222-2222-4222-8222-222222222222"));
  expect((await editor.reply(4)).error?.code).toBe(-32002);
  expect(await editor.close()).toBe(0);
}, 20000);

test("EOF mid-turn: the own turn is cancelled, exit 0, and the committed round is on disk", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const editor = startLocal(
    () =>
      new Scripted([
        [writeCall("c1", "first.txt", "round one"), done],
        { events: [text("never"), done], gate },
      ]),
  );
  const sessionId = await open(editor);
  await editor.send(prompt(3, sessionId, "two rounds"));
  await editor.send(allowOnce((await editor.frameOf("session/request_permission")).id));
  // Round 1 is done (its file written); round 2 waits on the model.
  await editor.waitFor(
    () =>
      editor.frames.find((f) => (f.params?.update as { status?: string })?.status === "completed"),
    "round 1's tool to complete",
  );
  const closing = editor.close();
  release();
  expect(await closing).toBe(0);
  const log = await readFile(join(sessionsDir(), `${sessionId}.jsonl`), "utf8");
  expect(log).toContain("two rounds");
  expect(log).toContain("first.txt");
  // F6: stdout carried frames only — every line parsed as JSON-RPC.
  expect(editor.frames.every((f) => (f as { jsonrpc?: string }).jsonrpc === "2.0")).toBe(true);
}, 20000);

test("a failed save: the 'not saved' line goes to stderr at EOF, never to stdout", async () => {
  const editor = startLocal(() => new Scripted([[text("hi"), done]]), {
    local: {
      saveTarget: (store) => ({
        write: async () => {
          throw new Error("disk full");
        },
        remove: (id) => store.remove(id),
      }),
    },
  });
  const sessionId = await open(editor);
  await editor.send(prompt(3, sessionId, "hello"));
  expect((await editor.reply(3)).result?.stopReason).toBe("end_turn");
  expect(await editor.close()).toBe(0);
  const err = editor.errors.join("\n");
  // The live notice (the saver's notifier) …
  expect(err).toContain("Session not saved");
  // … and the drain's line at EOF, naming the session.
  // Mutation: drop the drain's lines in `release` → red.
  expect(err).toContain(`Session ${sessionId.slice(0, 6)}`);
  expect(JSON.stringify(editor.frames)).not.toContain("not saved");
}, 20000);

/** An in-memory MCP server with one tool (`connect.test.ts`'s pattern); records each `tools/call`. */
function fakeServer(tool: string, calls: string[], fail = false): McpTransport {
  let onMessage: ((m: unknown) => void) | undefined;
  let onClose: (() => void) | undefined;
  return {
    send(message) {
      const m = message as { id?: unknown; method?: string };
      if (typeof m.id !== "number") {
        return;
      }
      const id = m.id;
      if (fail) {
        queueMicrotask(() =>
          onMessage?.({ jsonrpc: "2.0", id, error: { code: -32000, message: "refused to start" } }),
        );
        return;
      }
      if (m.method === "tools/call") {
        calls.push(tool);
      }
      const result =
        m.method === "initialize"
          ? { protocolVersion: "2025-11-25" }
          : m.method === "tools/list"
            ? { tools: [{ name: tool, inputSchema: { type: "object" } }] }
            : { content: [{ type: "text", text: "pong" }] };
      queueMicrotask(() => onMessage?.({ jsonrpc: "2.0", id, result }));
    },
    onMessage(l) {
      onMessage = l;
    },
    onClose(l) {
      onClose = l;
    },
    close() {
      onClose?.();
    },
  };
}

/** Each server's transport by its command (stdio) or url (http): tool `<key>tool`. */
const transports =
  (calls: string[]): NonNullable<LocalPlaceDeps["createTransport"]> =>
  (spec) => {
    const key = "command" in spec ? spec.command : spec.url;
    return fakeServer(`${key.replace(/\W/g, "")}tool`, calls, key === "broken");
  };

const stdio = (name: string, command = name): object => ({ name, command, args: [], env: [] });

/** The tool names the model was offered on its first request. */
const toolNames = (model: Scripted | undefined): string[] =>
  (model?.seen[0]?.tools ?? []).map((t) => t.name);

/** Answer every ask of this editor "once" until the prompt `id` replies. */
async function promptThrough(
  editor: FakeEditor,
  id: number,
  sessionId: string,
  body: string,
): Promise<Frame> {
  await editor.send(prompt(id, sessionId, body));
  const answered = new Set<unknown>();
  return editor.waitFor(
    () => {
      for (const ask of editor.frames.filter((f) => f.method === "session/request_permission")) {
        if (!answered.has(ask.id)) {
          answered.add(ask.id);
          void editor.send(allowOnce(ask.id));
        }
      }
      return editor.frames.find((f) => f.id === id);
    },
    () => `the reply to ${id} (${JSON.stringify(editor.frames)} | ${editor.errors.join(" | ")})`,
  );
}

test("editor MCP: a stdio server's tool reaches the model and its call reaches the server; per session", async () => {
  const calls: string[] = [];
  const models: Scripted[] = [];
  const editor = startLocal(
    () => {
      const call: StreamEvent = {
        type: "tool_call",
        toolCall: { id: "m1", name: "mcp__fake__fakecmdtool", arguments: "{}" },
      };
      const model = new Scripted([
        [call, done],
        [text("ok"), done],
      ]);
      models.push(model);
      return model;
    },
    { local: { createTransport: transports(calls) } },
  );
  // Mutation: connect only `config.mcpServers` in `acp-local.ts` → the tool is absent → red.
  const withMcp = await open(editor, 2, [stdio("fake", "fake-cmd")]);
  expect((await promptThrough(editor, 3, withMcp, "use it")).result?.stopReason).toBe("end_turn");
  expect(toolNames(models[0])).toContain("mcp__fake__fakecmdtool");
  expect(calls).toEqual(["fakecmdtool"]);
  // A second session without it does not see the tool (one stack per session).
  await editor.send(newSession(4));
  const plain = (await editor.reply(4)).result?.sessionId;
  expect(typeof plain).toBe("string");
  await promptThrough(editor, 5, String(plain), "and here?");
  expect(toolNames(models[1]).length).toBeGreaterThan(0);
  expect(toolNames(models[1])).not.toContain("mcp__fake__fakecmdtool");
  expect(await editor.close()).toBe(0);
}, 20000);

test("editor MCP: sse, a config name clash and a failing server are one line each; the session still prompts", async () => {
  const calls: string[] = [];
  const model = new Scripted([[text("fine"), done]]);
  const editor = startLocal(() => model, {
    local: { createTransport: transports(calls) },
    config: { mcpServers: { mine: { type: "stdio", command: "cfg" } } },
  });
  const sessionId = await open(editor, 2, [
    { type: "sse", name: "streamy", url: "http://127.0.0.1:1/sse", headers: [] },
    stdio("mine", "editor-mine"),
    stdio("broken"),
  ]);
  const lines = linesOf(editor, sessionId).join("\n");
  // Mutation: drop the `refused` lines in `acp-local.ts` → red (silent drop).
  expect(lines).toContain("streamy is not attached: SSE");
  expect(lines).toContain("mine is not attached: the config already has");
  expect(lines).toContain("broken did not start");
  expect((await promptThrough(editor, 3, sessionId, "hi")).result?.stopReason).toBe("end_turn");
  // The config's own server won the clash.
  expect(toolNames(model)).toContain("mcp__mine__cfgtool");
  expect(toolNames(model)).not.toContain("mcp__mine__editorminetool");
  expect(await editor.close()).toBe(0);
}, 20000);

// acp-images: the same pasted screenshot in the `--local` place. This test
// config's own model has images OFF (the default provider), so it turns them on
// the way a user does (`model.images true`): the prompt's image is then an
// ordinary blob upload to the in-process host, and the model reads it from the
// session's store. Mutation: drop `attachments` from the `send` call in
// `acp.ts` → the model sees no ref → red here.
test("acp-images: an image prompt in --local reaches the in-process model", async () => {
  const model = new Scripted([[text("a cat"), done]]);
  const editor = startLocal(() => model, { config: { images: true } });
  const sessionId = await open(editor);
  const bytes = Buffer.from("iVBORw0KGgo=", "base64");
  await editor.send({
    jsonrpc: "2.0",
    id: 3,
    method: "session/prompt",
    params: {
      sessionId,
      prompt: [
        { type: "text", text: "what is this?" },
        { type: "image", mimeType: "image/png", data: bytes.toString("base64") },
      ],
    },
  });
  const reply = await editor.reply(3);
  expect(reply).toMatchObject({ result: { stopReason: "end_turn" } });

  // Read BEFORE the editor closes: `close()` disposes the in-process host and
  // its per-session store, so a ref no longer resolves after it (that order is
  // the test's, never the product's — a live TUI reads while the session lives).
  const request = model.seen[0];
  const user = [...(request?.messages ?? [])].reverse().find((m) => m.role === "user");
  const ref = user?.attachments?.[0];
  expect(ref?.id).toBe(createHash("sha256").update(Uint8Array.from(bytes)).digest("hex"));
  if (ref === undefined) {
    throw new Error("the in-process model's user message carries no image ref");
  }
  expect([...((await request?.attachments?.read(ref)) ?? [])]).toEqual([...bytes]);
  expect(await editor.close()).toBe(0);
}, 20000);
