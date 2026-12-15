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
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolRegistry, fsEditTool } from "@tentacle/tools";
import {
  type Frame,
  Scripted,
  allowOnce,
  done,
  editCall,
  initialize,
  newSession,
  prompt,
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
