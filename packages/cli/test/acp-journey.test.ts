/**
 * acp-adapter-daemon — the CORE USER JOURNEY (AGENTS §8): an editor's session
 * writes a file through the project daemon, and every permission decision is
 * the person's, through the ONE broker the adapter holds. The rig (fake editor
 * ↔ `acpMain` ↔ real in-memory daemon) is `acp-rig.ts`.
 *
 * Cross-cutting rules this crosses: the single broker (the daemon-side
 * `SpyBroker` is never the answerer), permission routing by session (F2), and
 * F1 (the ask follows its own `tool_call`).
 */
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StreamEvent, Tool } from "@tentacle/core";
import { MAX_IMAGE_BYTES } from "@tentacle/protocol";
import { ToolRegistry, fsEditTool } from "@tentacle/tools";
import { z } from "zod";
import {
  type Frame,
  Scripted,
  allowOnce,
  done,
  editCall,
  initialize,
  newSession,
  prompt,
  promptWith,
  secondClient,
  startAcpRig,
  text,
  writeCall,
} from "./acp-rig.ts";

test("an editor session writes a file through the daemon; the person approves the ask", async () => {
  const rig = await startAcpRig(
    new Scripted([
      [writeCall("tc1"), done],
      [text("written"), done],
    ]),
  );

  await rig.send(initialize());
  expect((await rig.reply(1)).result?.protocolVersion).toBe(1);

  await rig.send(newSession(2, rig.dir));
  const sessionId = (await rig.reply(2)).result?.sessionId;
  expect(typeof sessionId).toBe("string");

  await rig.send(prompt(3, String(sessionId), "write hello.txt"));
  // The person answers the ask (allow once) — but only after seeing it.
  const ask = await rig.frameOf("session/request_permission");
  await rig.send(allowOnce(ask.id));
  const ended = await rig.reply(3);
  expect(ended.result).toMatchObject({ stopReason: "end_turn" });

  expect(await rig.close()).toBe(0);

  // The user-visible end state: the file exists, the turn said so, and the ask
  // followed its own tool_call (F1) with the session's own id (OD1/F2).
  expect(await readFile(join(rig.dir, "hello.txt"), "utf8")).toBe("hello from acp");
  const updates = rig.frames
    .filter((f) => f.method === "session/update")
    .map((f) => f.params?.update);
  expect(JSON.stringify(updates)).toContain("hello from acp");
  expect(JSON.stringify(updates)).toContain("written");
  const callAt = rig.frames.findIndex(
    (f) =>
      (f.params?.update as { sessionUpdate?: string } | undefined)?.sessionUpdate === "tool_call",
  );
  expect(callAt).toBeGreaterThanOrEqual(0);
  expect(rig.frames.indexOf(ask)).toBeGreaterThan(callAt);
  expect((ask.params?.toolCall as { title?: string }).title).toBe("fs_write hello.txt");
  expect((ask.params as { sessionId?: string }).sessionId).toBe(sessionId as string);
  // The ask travelled to the laptop's broker (the adapter's) — the daemon-side
  // broker only forwards, it never answers (single broker, F5).
  expect(rig.spy.asked.length).toBe(1);
  expect(rig.errors.join("\n")).not.toContain("declined");
}, 20000);

// F2: each ask names ITS session. Two sessions open at once, each with a tool
// call of its own: the second ask must carry the second session's id, not the
// last one created.
test("F2: two sessions, two asks, each request carries its own sessionId", async () => {
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [writeCall("tc1"), done],
        [text("ok"), done],
      ]),
  );
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const first = String((await rig.reply(2)).result?.sessionId);
  await rig.send(newSession(3, rig.dir));
  const second = String((await rig.reply(3)).result?.sessionId);
  expect(first).not.toBe(second);

  await rig.send(prompt(4, first, "write a.txt"));
  await rig.send(prompt(5, second, "write b.txt"));
  const asks: Frame[] = [];
  const takeAsk = async (which: number): Promise<Frame> => {
    const ask = await rig.waitFor(
      () => rig.frames.filter((f) => f.method === "session/request_permission")[which],
      () => `ask #${which + 1} (${JSON.stringify(rig.frames)})`,
    );
    asks.push(ask);
    return ask;
  };
  // The two asks are answered in turn (the client answers one at a time), so
  // each is checked against the session whose turn raised it.
  const firstAsk = await takeAsk(0);
  await rig.send(allowOnce(firstAsk.id));
  const secondAsk = await takeAsk(1);
  await rig.send(allowOnce(secondAsk.id));
  expect(asks.map((f) => (f.params as { sessionId?: string }).sessionId).sort()).toEqual(
    [first, second].sort(),
  );
  expect(rig.errors.join("\n")).not.toContain("declined");
  await rig.reply(4);
  await rig.reply(5);
  expect(await rig.close()).toBe(0);
}, 20000);

// F11: one turn at a time — a second prompt while the first runs is a
// JSON-RPC error, never a second daemon turn.
test("F11: a prompt during a turn is an error", async () => {
  const rig = await startAcpRig(
    new Scripted([
      [writeCall("tc1"), done],
      [text("ok"), done],
    ]),
  );
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);

  await rig.send(prompt(3, sessionId, "first"));
  // The first turn is IN flight while its ask is unanswered: the daemon-side
  // turn is suspended on it, so no second turn may start.
  const ask = await rig.frameOf("session/request_permission");
  await rig.send(prompt(4, sessionId, "second"));
  const refused = await rig.reply(4);
  expect(refused.result).toBeUndefined();
  expect(refused.error?.code).toBe(-32603);
  expect(refused.error?.message).toContain("already running");
  // The first turn's ask is answered, so the turn finishes and the session is
  // idle again.
  await rig.send(allowOnce(ask.id));
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);
}, 20000);

// F3: the editor withdrawing the dialog is not a person's "deny" — it ends the
// turn, which reports `cancelled`.
test("F3: a cancelled outcome ends the turn as cancelled", async () => {
  const rig = await startAcpRig(
    new Scripted([
      [writeCall("tc1"), done],
      [text("ok"), done],
    ]),
  );
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);

  await rig.send(prompt(3, sessionId, "write hello.txt"));
  const ask = await rig.frameOf("session/request_permission");
  await rig.send({ jsonrpc: "2.0", id: ask.id, result: { outcome: { outcome: "cancelled" } } });
  const ended = await rig.reply(3);
  expect(ended.result).toMatchObject({ stopReason: "cancelled" });
  expect(await rig.close()).toBe(0);
}, 20000);

// acp-diffs: an edit reaches the editor as a native diff block, after the ask
// the person approved, with the text line still following it.
test("an edit through the daemon arrives as a diff block, then the text block", async () => {
  const rig = await startAcpRig(
    new Scripted([
      [editCall("tc1", "e.txt", "beta", "BETA"), done],
      [text("edited"), done],
    ]),
    { tools: new ToolRegistry().register(fsEditTool) },
  );
  await writeFile(join(rig.dir, "e.txt"), "alpha\nbeta\ngamma\n");
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);
  await rig.send(prompt(3, sessionId, "edit e.txt"));
  const ask = await rig.frameOf("session/request_permission");
  await rig.send(allowOnce(ask.id));
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);

  expect(await readFile(join(rig.dir, "e.txt"), "utf8")).toBe("alpha\nBETA\ngamma\n");
  const results = rig.frames
    .map((f) => f.params?.update as { sessionUpdate?: string; content?: { type: string }[] })
    .filter((u) => u?.sessionUpdate === "tool_call_update" && u.content !== undefined);
  const content = results[results.length - 1]?.content ?? [];
  expect(content[0]).toMatchObject({
    type: "diff",
    path: "e.txt",
    oldText: "alpha\nbeta\ngamma\n",
    newText: "alpha\nBETA\ngamma\n",
  });
  expect(content[content.length - 1]?.type).toBe("content");
  expect(rig.spy.asked.length).toBe(1);
}, 20000);

// ---------------------------------------------------------------------------
// acp-images — the CORE USER JOURNEY: in an editor the user pastes a
// screenshot and asks "what is this?" → the daemon's model receives that image
// → the reply streams back. The editor's image rides the SAME blob upload +
// `attachment` ref the TUI uses (no new seam, no wire change).
// Mutation: drop `attachments` from the `send` call in `acp.ts` → the model's
// request carries no ref (and its source is never read) → red below.
// ---------------------------------------------------------------------------
test("JOURNEY: a pasted screenshot reaches the daemon's model, and the reply streams back", async () => {
  const model = new Scripted([[text("a small chart"), done]]);
  const rig = await startAcpRig(model, {
    images: { source: "store", maxBytes: MAX_IMAGE_BYTES },
  });
  const bytes = Buffer.from("iVBORw0KGgo=", "base64");
  const id = createHash("sha256").update(Uint8Array.from(bytes)).digest("hex");

  await rig.send(initialize());
  // The editor pastes only because the agent says it takes images (acp-images).
  expect((await rig.reply(1)).result?.agentCapabilities).toMatchObject({
    promptCapabilities: { image: true },
  });
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);

  await rig.send(
    promptWith(3, sessionId, [
      { type: "text", text: "what is this?" },
      { type: "image", mimeType: "image/png", data: bytes.toString("base64") },
    ]),
  );
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);

  // The model's request carries the words AND one ref, content-addressed from
  // the editor's own bytes (never a daemon answer, never the editor's `uri`).
  expect(model.seen).toHaveLength(1);
  const request = model.seen[0];
  const user = [...(request?.messages ?? [])].reverse().find((m) => m.role === "user");
  expect(user?.attachments).toEqual([{ id, mimeType: "image/png", size: bytes.length }]);
  expect(JSON.stringify(user)).toContain("what is this?");
  // Exactly one upload (the counter the cap test relies on does count).
  expect(rig.blobOpens).toHaveLength(1);
  // ... and the source the provider reads through returns exactly those bytes.
  const ref = user?.attachments?.[0];
  if (ref === undefined) {
    throw new Error("the model's user message carries no image ref");
  }
  const read = await request?.attachments?.read(ref);
  expect([...(read ?? [])]).toEqual([...bytes]);
  // The reply streamed back to the editor.
  const updates = rig.frames
    .filter((f) => f.method === "session/update")
    .map((f) => f.params?.update);
  expect(JSON.stringify(updates)).toContain("a small chart");
}, 20000);

// The forward-compat fallback this feature crosses: the agent advertises
// `image: true` statically (F7: `initialize` is answered before any dial), so a
// daemon whose model has no vision must refuse at prompt time with its OWN
// reason — never a silent drop, never a turn.
test("acp-images: a daemon with no images refuses the prompt by reason, and no turn starts", async () => {
  const model = new Scripted([[text("never"), done]]);
  const rig = await startAcpRig(model);
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);

  await rig.send(
    promptWith(3, sessionId, [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }]),
  );
  const refused = await rig.reply(3);
  expect(refused.result).toBeUndefined();
  expect(refused.error?.code).toBe(-32602);
  expect(refused.error?.message).toContain("images");
  expect(model.seen).toHaveLength(0);
  // The turn slot was never taken: the session takes an ordinary prompt next.
  await rig.send(prompt(4, sessionId, "hello"));
  expect((await rig.reply(4)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);
}, 20000);

// OD2's pre-flight: the WHOLE prompt is checked before one frame. The 2nd image
// over this daemon's own cap refuses the prompt with the cap, so image 1 is
// never uploaded (no orphan blob in the session's store).
test("acp-images: an image over the daemon's cap refuses the prompt before any blob", async () => {
  const model = new Scripted([[text("never"), done]]);
  const rig = await startAcpRig(model, { images: { source: "store", maxBytes: 64 } });
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);

  await rig.send(
    promptWith(3, sessionId, [
      { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
      { type: "image", mimeType: "image/png", data: Buffer.alloc(65).toString("base64") },
    ]),
  );
  const refused = await rig.reply(3);
  expect(refused.result).toBeUndefined();
  expect(refused.error?.code).toBe(-32602);
  expect(refused.error?.message).toContain("over the 64 B limit");
  // Zero frames: the first image's blob was never sent, so nothing is orphaned.
  expect(rig.blobOpens).toHaveLength(0);
  expect(model.seen).toHaveLength(0);
  // The turn slot was never taken: the session takes an ordinary prompt next.
  await rig.send(prompt(4, sessionId, "hello"));
  expect((await rig.reply(4)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);
}, 20000);

// ACP: a cancelled prompt answers `cancelled`, and an abort DURING the upload
// starts no daemon turn at all. The upload is held on the channel (never a
// sleep), and a later frame's answer proves the cancel was dispatched first.
test("acp-images: a cancel during the upload answers cancelled and starts no turn", async () => {
  const model = new Scripted([[text("never"), done]]);
  let entered = (): void => {};
  const held = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release = (): void => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const rig = await startAcpRig(model, {
    images: { source: "store", maxBytes: MAX_IMAGE_BYTES },
    uploadGate: { hold, entered: () => entered() },
  });
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);

  await rig.send(
    promptWith(3, sessionId, [
      { type: "text", text: "what is this?" },
      { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
    ]),
  );
  await held;
  await rig.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
  // Frames are dispatched in arrival order: this answer proves the adapter has
  // already run the cancel (and aborted the turn) before the upload is freed.
  await rig.send(prompt(4, sessionId, "during the upload"));
  expect((await rig.reply(4)).error?.code).toBe(-32603);
  release();

  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "cancelled" });
  expect(model.seen).toHaveLength(0);
  expect(await rig.close()).toBe(0);
}, 20000);

// ---------------------------------------------------------------------------
// v2d — sub-agents as ACP child sessions. A client that DECLARED `subagents`
// sees the `agent_task` child as its own session (announced before any traffic
// naming it, progress addressed to the child id); one that did not sees v1
// byte for byte. Crosses permission routing (the child's ask stays on the
// parent call) and forward compat (the capability gate).
// ---------------------------------------------------------------------------

/** A scripted `agent_task`: one child whose progress is its labels. */
const scriptedTask = (labels: readonly string[]): Tool => ({
  name: "agent_task",
  description: "a scripted child agent",
  inputSchema: z.object({}),
  permission: "ask",
  async execute(_input, ctx) {
    ctx.emitProgress?.({ kind: "subagent_start", agentType: "explore", description: "find x" });
    for (const label of labels) {
      ctx.emitProgress?.({ kind: "subagent_tool", label });
    }
    ctx.emitProgress?.({ kind: "subagent_end", toolUses: labels.length, stopReason: "end_turn" });
    return { content: "the child finished" };
  },
});

const taskCall = (id: string, name = "agent_task"): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: "{}" },
});

interface SeenUpdate {
  readonly sessionId?: string;
  readonly update: {
    readonly sessionUpdate?: string;
    readonly sessionId?: string;
    readonly state?: { readonly state?: string; readonly stopReason?: unknown };
    readonly content?: unknown;
  };
}

const updatesOf = (rig: { readonly frames: readonly Frame[] }): SeenUpdate[] =>
  rig.frames
    .filter((frame) => frame.method === "session/update")
    .map((frame) => ({
      sessionId: frame.params?.sessionId as string | undefined,
      update: (frame.params?.update ?? {}) as SeenUpdate["update"],
    }));

test("JOURNEY v2d: a declared subagents client sees the child as its own ACP session", async () => {
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [taskCall("c1"), done],
        [text("all done"), done],
      ]),
    { tools: new ToolRegistry().register(scriptedTask(["fs_read a.ts", "fs_read b.ts"])) },
  );

  await rig.send(initialize(1, { subagents: {} }));
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const parent = String((await rig.reply(2)).result?.sessionId);

  await rig.send(prompt(3, parent, "delegate this"));
  // The child's ask is the parent call's own (permission routing unchanged).
  const ask = await rig.frameOf("session/request_permission");
  expect((ask.params as { sessionId?: string }).sessionId).toBe(parent);
  expect((ask.params?.toolCall as { toolCallId?: string }).toolCallId).toBe("c1");
  await rig.send(allowOnce(ask.id));
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);

  const child = `${parent}.sa.c1`;
  const updates = updatesOf(rig);
  const at = (check: (seen: SeenUpdate) => boolean): number => updates.findIndex(check);
  const callAt = at((seen) => seen.update.sessionUpdate === "tool_call");
  const startAt = at(
    (seen) =>
      seen.update.sessionUpdate === "subagent_update" &&
      seen.update.sessionId === child &&
      seen.update.state?.state === "running",
  );
  const refAt = at(
    (seen) =>
      seen.update.sessionUpdate === "tool_call_update" &&
      JSON.stringify(seen.update.content ?? []).includes(`"sessionId":"${child}"`),
  );
  expect(callAt).toBeGreaterThanOrEqual(0);
  // The announcement precedes the `session` reference that names the child.
  expect(startAt).toBeGreaterThan(callAt);
  expect(refAt).toBeGreaterThan(startAt);

  // The child's labels are addressed to the child session, never the parent.
  const chunks = updates
    .map((seen, index) => ({ seen, index }))
    .filter(({ seen }) => seen.sessionId === child);
  // Two label chunks, then the end summary (the child's view of its own end).
  expect(chunks.length).toBe(3);
  for (const { seen } of chunks) {
    expect(seen.update.sessionUpdate).toBe("agent_message_chunk");
  }
  expect(JSON.stringify(chunks.map(({ seen }) => seen.update.content))).toContain("fs_read a.ts");
  expect(JSON.stringify(chunks.map(({ seen }) => seen.update.content))).toContain("fs_read b.ts");

  // A child update always follows its parent list: the idle snapshot comes
  // before the child's own summary chunk (the caller sends parent first).
  const idleAt = at(
    (seen) =>
      seen.update.sessionUpdate === "subagent_update" &&
      seen.update.sessionId === child &&
      seen.update.state?.state === "idle" &&
      seen.update.state?.stopReason === "end_turn",
  );
  const last = chunks[chunks.length - 1]?.index ?? -1;
  const labels = chunks.filter(({ seen }) =>
    JSON.stringify(seen.update.content).includes("fs_read"),
  );
  expect(labels.length).toBe(2);
  expect(idleAt).toBeGreaterThan(labels[labels.length - 1]?.index ?? -1);
  // Parent list first: the child's end chunk follows the idle snapshot.
  expect(last).toBeGreaterThan(idleAt);
  expect(JSON.stringify(updates.map(({ update }) => update))).toContain(
    "sub-agent ended (end_turn) · 2 tool uses",
  );
  // Nothing the parent still shows today disappeared.
  expect(JSON.stringify(updates.map(({ update }) => update))).toContain("all done");
}, 20000);

test("v2d: a client that did not declare subagents sees only the v1 shapes", async () => {
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [taskCall("c1"), done],
        [text("all done"), done],
      ]),
    { tools: new ToolRegistry().register(scriptedTask(["fs_read a.ts", "fs_read b.ts"])) },
  );
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const parent = String((await rig.reply(2)).result?.sessionId);
  await rig.send(prompt(3, parent, "delegate this"));
  const ask = await rig.frameOf("session/request_permission");
  await rig.send(allowOnce(ask.id));
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);

  const updates = updatesOf(rig);
  // Byte for byte v1: no child session is ever named.
  expect(updates.every((seen) => seen.sessionId === parent)).toBe(true);
  expect(updates.some((seen) => seen.update.sessionUpdate === "subagent_update")).toBe(false);
  expect(JSON.stringify(updates.map(({ update }) => update))).not.toContain(".sa.");
  // The labels and the summary still ride the parent call, as before.
  expect(JSON.stringify(updates.map(({ update }) => update))).toContain("fs_read a.ts");
  expect(JSON.stringify(updates.map(({ update }) => update))).toContain(
    "sub-agent ended (end_turn) · 2 tool uses",
  );
}, 20000);

test("v2d: a cancelled turn settles the open child idle/cancelled; a child id is unknown", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held: Tool = {
    name: "agent_task",
    description: "a child that never finishes by itself",
    inputSchema: z.object({}),
    permission: "none",
    async execute(_input, ctx) {
      ctx.emitProgress?.({ kind: "subagent_start", agentType: "explore", description: "find x" });
      ctx.emitProgress?.({ kind: "subagent_tool", label: "fs_read a.ts" });
      // A running tool is awaited (the agent never abandons it): it must stop
      // itself when the turn is cancelled, then the loop reports `cancelled`.
      await new Promise<void>((resolve) => {
        if (ctx.signal.aborted) {
          resolve();
          return;
        }
        ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        void gate.then(() => resolve());
      });
      if (ctx.signal.aborted) {
        return { content: "cancelled" };
      }
      ctx.emitProgress?.({ kind: "subagent_end", toolUses: 1, stopReason: "end_turn" });
      return { content: "late" };
    },
  };
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [taskCall("c1"), done],
        [text("after the cancel"), done],
      ]),
    { tools: new ToolRegistry().register(held) },
  );
  await rig.send(initialize(1, { subagents: {} }));
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const parent = String((await rig.reply(2)).result?.sessionId);
  const child = `${parent}.sa.c1`;

  await rig.send(prompt(3, parent, "delegate this"));
  // The child's chunk proves its tool is executing; no sleep is involved.
  await rig.waitFor(
    () =>
      updatesOf(rig).find(
        (seen) => seen.sessionId === child && seen.update.sessionUpdate === "agent_message_chunk",
      ),
    "the child's progress chunk",
  );
  await rig.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: parent } });
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "cancelled" });
  release();

  const idle = updatesOf(rig).find(
    (seen) =>
      seen.sessionId === child &&
      seen.update.sessionUpdate === "subagent_update" &&
      seen.update.state?.state === "idle",
  );
  expect(idle?.update.state?.stopReason).toBe("cancelled");

  // The child id never reached the daemon's session table.
  await rig.send(prompt(4, child, "hello child"));
  const refused = await rig.reply(4);
  expect(refused.error?.code).toBe(-32602);
  expect(refused.error?.message).toContain("unknown session");
  // The turn slot was freed: the parent takes an ordinary prompt next.
  await rig.send(prompt(5, parent, "again"));
  expect((await rig.reply(5)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);
}, 20000);

/**
 * v2e J1 — the core journey of `session/load` + the `auto-accept` MODE, across
 * principals: the person starts a session on the phone → the editor loads it
 * (the WHOLE transcript, before it answers) → they switch the mode to
 * auto-accept → an edit runs with no dialog → a SECOND adapter process loading
 * the same session sees `auto-accept`, because the switch is the daemon's.
 */
test("v2e J1: phone starts → editor loads the transcript → set_mode auto-accept → no dialog → another device sees it", async () => {
  const rig = await startAcpRig(
    new Scripted([
      [text("first answer"), done],
      [writeCall("c1", "hello.txt", "written with no dialog"), done],
      [text("edited"), done],
    ]),
  );
  // The phone (the TUI) starts the session and its first turn.
  const phone = await secondClient(rig.host);
  const uid = crypto.randomUUID();
  const controller = phone.client.newSession(undefined, uid);
  const runOnce = async (body: string): Promise<void> => {
    for await (const _ of controller.send(body)) {
      // consume
    }
  };
  await runOnce("please write hello.txt");

  // The editor loads it: the transcript arrives BEFORE the answer.
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send({
    jsonrpc: "2.0",
    id: 2,
    method: "session/load",
    params: { sessionId: uid, cwd: rig.dir, mcpServers: [] },
  });
  const loaded = await rig.reply(2);
  const texts = rig.frames
    .filter((f) => f.method === "session/update")
    .map((f) => (f.params?.update as { content?: { text?: string } }).content?.text ?? "")
    .filter((t) => t !== "");
  expect(texts).toContain("please write hello.txt");
  expect(texts).toContain("first answer");
  expect(loaded.result).toMatchObject({
    modes: { currentModeId: "default" },
    configOptions: [{ id: "mode", currentValue: "default" }],
  });

  // The person switches the mode in the editor; the daemon's ONE switch moves.
  await rig.send({
    jsonrpc: "2.0",
    id: 3,
    method: "session/set_mode",
    params: { sessionId: uid, modeId: "auto-accept" },
  });
  expect((await rig.reply(3)).result).toEqual({});

  // An edit now runs with NO dialog: no ask frame reaches the editor.
  await rig.send(prompt(4, uid, "now write it"));
  expect((await rig.reply(4)).result).toMatchObject({ stopReason: "end_turn" });
  // Mutation: drop the `autoApproves` check from the requester (or the daemon's
  // shared switch) → a `session/request_permission` frame → red here.
  expect(rig.frames.some((f) => f.method === "session/request_permission")).toBe(false);
  expect(await readFile(join(rig.dir, "hello.txt"), "utf8")).toBe("written with no dialog");

  // A SECOND adapter process loads the same session: the mode is the daemon's,
  // so it is `auto-accept` there too (the person's choice outlived the editor).
  const second = await rig.restart();
  await second.send(initialize());
  await second.reply(1);
  await second.send({
    jsonrpc: "2.0",
    id: 2,
    method: "session/load",
    params: { sessionId: uid, cwd: rig.dir, mcpServers: [] },
  });
  const seen = await second.reply(2);
  // Mutation: answer the load from a per-editor copy of the mode → "default" → red.
  expect(seen.result).toMatchObject({
    modes: { currentModeId: "auto-accept" },
    configOptions: [{ id: "mode", currentValue: "auto-accept" }],
  });
  expect(await second.close()).toBe(0);

  expect(await rig.close()).toBe(0);
  await phone.close();
}, 20000);

test("a streamed multi-delta turn reaches the editor with its spacing and newlines intact", async () => {
  const rig = await startAcpRig(
    new Scripted([[text("Ecco"), text(" cosa"), text(" vedo\n\n"), text("**Cartelle:**"), done]]),
  );
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);
  await rig.send(prompt(3, sessionId, "look"));
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await rig.close()).toBe(0);
  const seen = rig.frames
    .map((f) => f.params?.update as { sessionUpdate?: string; content?: { text?: string } })
    .filter((u) => u?.sessionUpdate === "agent_message_chunk")
    .map((u) => u.content?.text ?? "")
    .join("");
  // The rig first announces its cwd in a notice chunk; the model's text follows it.
  expect(seen.endsWith("Ecco cosa vedo\n\n**Cartelle:**")).toBe(true);
  expect(seen).not.toContain("Eccocosa");
}, 20000);
