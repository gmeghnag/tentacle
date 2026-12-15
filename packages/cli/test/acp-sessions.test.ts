/**
 * feat/acp-sessions-resume — ACP v1b: list / resume / close a daemon session
 * from an editor. The rig (fake editor ↔ `acpMain` ↔ a real in-memory daemon)
 * is `acp-rig.ts`; a second client of the same daemon stands for the TUI/phone.
 *
 * CORE USER JOURNEY (AGENTS §8): a person starts a session in the TUI/phone →
 * opens the editor → picks that session from its history → continues it (no
 * replay, the earlier turn in context) → closes the thread → the session is
 * still live for the phone.
 *
 * Cross-cutting rules this crosses: the single broker (the ask travels the
 * adapter's ONE broker, the daemon-side `SpyBroker` only forwards), permission
 * routing by uid (§7), and persistence ownership (the adapter's saver is never
 * asked to write).
 */
import { expect, test } from "bun:test";
import {
  type Frame,
  GatedSaver,
  Scripted,
  allowOnce,
  done,
  initialize,
  newSession,
  prompt,
  secondClient,
  startAcpRig,
  text,
  writeCall,
} from "./acp-rig.ts";

const list = (id: number, cwd: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/list",
  params: { cwd },
});

const resume = (id: number, sessionId: string, cwd: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/resume",
  params: { sessionId, cwd, mcpServers: [] },
});

const close = (id: number, sessionId: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/close",
  params: { sessionId },
});

const updates = (rig: { frames: Frame[] }): unknown[] =>
  rig.frames.filter((f) => f.method === "session/update").map((f) => f.params?.update);

const sessionsOf = (
  frame: Frame | undefined,
): readonly { sessionId?: string; title?: string }[] => {
  const result = frame?.result as
    | { sessions?: readonly { sessionId?: string; title?: string }[] }
    | undefined;
  return result?.sessions ?? [];
};

const wordsOf = (messages: readonly { content?: unknown }[]): string[] =>
  messages.map((m) => (typeof m.content === "string" ? m.content : "")).filter((s) => s !== "");

test("journey: a TUI/phone session is listed, resumed without replay, continued, then closed but still live", async () => {
  // One scripted model PER session: the phone's session keeps its own rounds.
  const scripts: Scripted[] = [];
  const rig = await startAcpRig(() => {
    const scripted = new Scripted([
      [text("one"), done],
      [writeCall("tc1"), done],
      [text("two"), done],
    ]);
    scripts.push(scripted);
    return scripted;
  });

  // The TUI/phone starts the session and runs one turn.
  const phone = await secondClient(rig.host);
  const uid = await phone.runTurn("first words");
  const firstTurn = wordsOf(scripts[0]?.seen[0]?.messages ?? []).join("\n");
  expect(firstTurn).toContain("first words");

  // The editor opens and advertises its v1b capabilities.
  await rig.send(initialize(1));
  const caps = (await rig.reply(1)).result as
    | { agentCapabilities?: { sessionCapabilities?: unknown } }
    | undefined;
  expect(caps?.agentCapabilities?.sessionCapabilities).toEqual({
    list: {},
    resume: {},
    close: {},
  });

  // The session appears in the editor's history.
  await rig.send(list(2, rig.dir));
  const entry = sessionsOf(await rig.reply(2)).find((s) => s.sessionId === uid);
  expect(entry).toBeDefined();
  expect(typeof entry?.title).toBe("string");

  // Resume: {} and NO replay of the earlier turn.
  await rig.send(resume(3, uid, rig.dir));
  expect((await rig.reply(3)).result).toEqual({});
  // No replay: no update carries the earlier turn's text (the one line is the
  // place notice, not a conversation chunk).
  const texts = updates(rig)
    .map((u) => (u as { content?: { text?: unknown } }).content?.text)
    .filter((t): t is string => typeof t === "string");
  expect(texts.join("\n")).not.toContain("first words");
  expect(texts).not.toContain("one");

  // Continue it: the model sees the earlier turn, and its ask is answered by
  // the person through the adapter's ONE broker.
  await rig.send(prompt(4, uid, "second words"));
  const ask = await rig.frameOf("session/request_permission");
  await rig.send(allowOnce(ask.id));
  expect((await rig.reply(4)).result).toMatchObject({ stopReason: "end_turn" });
  const seen = scripts[0]?.seen ?? [];
  // round 1 = the phone's turn; rounds 2–3 = the resumed turn (call, then the
  // model's second round after the tool) — the SAME live agent, no re-open.
  expect(seen).toHaveLength(3);
  const secondTurn = wordsOf(seen[1]?.messages ?? []).join("\n");
  expect(secondTurn).toContain("first words");
  expect(secondTurn).toContain("one");
  expect(secondTurn).toContain("second words");
  expect(rig.spy.asked.length).toBe(1);
  expect(rig.errors.join("\n")).not.toContain("declined");

  // Close detaches, never ends: the daemon still lists it, live, one fewer client.
  const before = rig.host.list({}).sessions.find((s) => s.sessionId === uid);
  expect(before?.attached).toBe(2);
  await rig.send(close(5, uid));
  expect((await rig.reply(5)).result).toEqual({});
  const after = rig.host.list({}).sessions.find((s) => s.sessionId === uid);
  expect(after?.archived).toBe(false);
  expect(after?.attached).toBe(1);

  expect(await rig.close()).toBe(0);
  // Persistence ownership (AGENTS §7): the daemon owns the file, so the
  // adapter's saver is NEVER asked to write one (production `persist: false`).
  expect(rig.writes).toEqual([]);
  await phone.close();
}, 20000);

test("restart (OD1): a new adapter process resumes the session the previous one created", async () => {
  const scripts: Scripted[] = [];
  const factory = (): Scripted => {
    const scripted = new Scripted([
      [text("one"), done],
      [text("two"), done],
    ]);
    scripts.push(scripted);
    return scripted;
  };
  const first = await startAcpRig(factory);
  await first.send(initialize());
  await first.reply(1);
  await first.send(newSession(2, first.dir));
  const uid = String((await first.reply(2)).result?.sessionId);
  await first.send(prompt(3, uid, "hello"));
  expect((await first.reply(3)).result).toMatchObject({ stopReason: "end_turn" });
  expect(await first.close()).toBe(0);

  // Process B: a fresh stdio pair and runtime, on the SAME daemon.
  const second = await first.restart();
  await second.send(initialize());
  await second.reply(1);
  await second.send(list(2, second.dir));
  expect(sessionsOf(await second.reply(2)).map((s) => s.sessionId)).toContain(uid);
  await second.send(resume(3, uid, second.dir));
  expect((await second.reply(3)).result).toEqual({});
  await second.send(prompt(4, uid, "again"));
  expect((await second.reply(4)).result).toMatchObject({ stopReason: "end_turn" });
  // The same live session's agent: the earlier exchange is in its context.
  expect(wordsOf(scripts[0]?.seen[1]?.messages ?? []).join("\n")).toContain("hello");
  expect(await second.close()).toBe(0);
}, 20000);

test("open chain: a resume and a new racing each get their own uid", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let drainEntered = (): void => {};
  const draining = new Promise<void>((resolve) => {
    drainEntered = resolve;
  });
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [text("one"), done],
        [text("two"), done],
      ]),
    {
      saveGate: gate,
      onSaveDrain: drainEntered,
    },
  );
  const phone = await secondClient(rig.host);
  const target = await phone.runTurn("first words");
  await rig.send(initialize());
  await rig.reply(1);

  // The resume is inside `attachTo`'s `written()` drain — i.e. AFTER the
  // runtime set its one `attached` slot to the resumed controller.
  await rig.send(resume(2, target, rig.dir));
  await draining;
  expect(rig.host.list({}).sessions.find((s) => s.sessionId === target)?.attached).toBe(2);
  // A `session/new` arrives while the attach is incomplete: it must not take
  // the attached controller (it would then answer with the resumed uid).
  // Without the open chain it answers AT ONCE — so it must still be
  // unanswered while the attach is inside its write.
  await rig.send(newSession(3, rig.dir));
  const early = await Promise.race([
    rig.reply(3).then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100)),
  ]);
  expect(early).toBe(false);
  release();
  expect((await rig.reply(2)).result).toEqual({});
  const created = String((await rig.reply(3)).result?.sessionId);
  expect(created).not.toBe(target);
  expect(rig.host.list({}).sessions.map((s) => s.sessionId)).toContain(target);
  expect(await rig.close()).toBe(0);
  await phone.close();
}, 20000);

test("failure modes: unknown resume, held resume, unknown close, a session ended elsewhere", async () => {
  const rig = await startAcpRig(() => new Scripted([[text("one"), done]]));
  await rig.send(initialize());
  await rig.reply(1);

  // Unknown / never-prompted id.
  await rig.send(resume(2, "00000000-0000-4000-8000-000000000000", rig.dir));
  expect((await rig.reply(2)).error?.code).toBe(-32002);

  // Held id: {} and no second attach. (A `session/new` opens lazily, so the
  // session is prompted once first.)
  await rig.send(newSession(3, rig.dir));
  const uid = String((await rig.reply(3)).result?.sessionId);
  await rig.send(prompt(7, uid, "open it"));
  await rig.reply(7);
  expect(rig.host.list({}).sessions.find((s) => s.sessionId === uid)?.attached).toBe(1);
  await rig.send(resume(4, uid, rig.dir));
  expect((await rig.reply(4)).result).toEqual({});
  expect(rig.host.list({}).sessions.find((s) => s.sessionId === uid)?.attached).toBe(1);

  // Unknown close.
  await rig.send(close(5, "00000000-0000-4000-8000-000000000000"));
  expect((await rig.reply(5)).error?.code).toBe(-32602);

  // Ended elsewhere: one line, dropped from the map, a later prompt errors.
  const phone = await secondClient(rig.host);
  await phone.client.closeSession(uid);
  await rig.waitFor(
    () =>
      updates(rig).find((u) => JSON.stringify(u).includes("closed on another client") || undefined),
    "the closed line",
  );
  await rig.send(prompt(6, uid, "after the end"));
  expect((await rig.reply(6)).error?.code).toBe(-32602);
  expect(await rig.close()).toBe(0);
  await phone.close();
}, 20000);

test("a resume during another client's paused ask: the turn is announced, the ask is not replayed", async () => {
  // PINNED LIMIT (Execution drift note): the daemon replays a pending
  // `permission_request` at attach, but this process holds no such session
  // yet, so it cannot answer it. No harm — the ask stays pending for the
  // client that owns the turn — but the editor shows no dialog.
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [writeCall("tc1"), done],
        [text("done"), done],
      ]),
  );
  const phone = await secondClient(rig.host);
  const uid = crypto.randomUUID();
  const controller = phone.client.newSession(undefined, uid);
  const running = (async () => {
    for await (const _ of controller.send("write hello.txt")) {
      // consume
    }
  })();
  // The ask is raised and nobody has answered it yet.
  await rig.waitFor(() => rig.spy.asked.length === 1 || undefined, "the pending ask");

  await rig.send(initialize(1));
  await rig.reply(1);
  await rig.send(resume(2, uid, rig.dir));
  expect((await rig.reply(2)).result).toEqual({});
  // The turn is announced…
  await rig.waitFor(
    () =>
      updates(rig).find((u) => JSON.stringify(u).includes("a turn started on another client")) ||
      undefined,
    "the foreign-turn line",
  );
  // …its ask is not (bounded: this must stay unanswered).
  const late = await Promise.race([
    rig.frameOf("session/request_permission").then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150)),
  ]);
  expect(late).toBe(false);
  // Nothing declined it: the daemon still reports it pending.
  expect(rig.host.list({}).sessions.find((s) => s.sessionId === uid)?.asks).toBe(1);

  // End the phone's turn so both connections close cleanly.
  phone.client.cancel(uid);
  await running;
  expect(await rig.close()).toBe(0);
  await phone.close();
}, 20000);

test("a foreign turn while attached: its tool_call is announced before its ask (F1 on foreign)", async () => {
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [text("phone here"), done],
        [writeCall("tc1"), done],
        [text("done by the phone"), done],
      ]),
  );
  const phone = await secondClient(rig.host);
  const uid = crypto.randomUUID();
  const controller = phone.client.newSession(undefined, uid);
  for await (const _ of controller.send("first")) {
    // consume
  }

  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(resume(2, uid, rig.dir));
  expect((await rig.reply(2)).result).toEqual({});

  // The phone starts a turn NOW: the adapter is attached, so the ask reaches it.
  const sending = (async () => {
    for await (const _ of controller.send("write hello.txt")) {
      // consume
    }
  })();
  const ask = await rig.frameOf("session/request_permission");
  const callAt = rig.frames.findIndex(
    (f) =>
      (f.params?.update as { sessionUpdate?: string } | undefined)?.sessionUpdate === "tool_call",
  );
  expect(callAt).toBeGreaterThanOrEqual(0);
  expect(rig.frames.indexOf(ask)).toBeGreaterThan(callAt);
  await rig.send(allowOnce(ask.id));
  await sending;
  expect(rig.errors.join("\n")).not.toContain("declined");
  expect(rig.spy.asked.length).toBe(1);
  expect(await rig.close()).toBe(0);
  await phone.close();
}, 20000);

test("F11 against a foreign turn: the editor's prompt is refused at once, never queued behind it", async () => {
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [text("phone here"), done],
        [writeCall("tc1"), done],
        [text("done by the phone"), done],
      ]),
  );
  const phone = await secondClient(rig.host);
  const uid = crypto.randomUUID();
  const controller = phone.client.newSession(undefined, uid);
  for await (const _ of controller.send("first")) {
    // consume
  }

  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(resume(2, uid, rig.dir));
  expect((await rig.reply(2)).result).toEqual({});

  // The phone's turn runs on the daemon; the editor's own prompt must be
  // REFUSED NOW (F11), not accepted and parked until the foreign turn ends.
  const sending = (async () => {
    for await (const _ of controller.send("write hello.txt")) {
      // consume
    }
  })();
  const ask = await rig.frameOf("session/request_permission");
  await rig.send(prompt(9, uid, "mine too"));
  const refused = await Promise.race([
    rig.reply(9).then(
      (frame) => frame,
      () => null,
    ),
    new Promise<Frame | null>((resolve) => setTimeout(() => resolve(null), 150)),
  ]);
  expect(refused?.error?.code).toBe(-32603);
  // The ADAPTER's own refusal (F11), not the daemon's later `TurnInProgress`:
  // the wording is this module's, and the reply arrives without a turn queued.
  expect(refused?.error?.message).toContain("in this session");

  await rig.send(allowOnce(ask.id));
  await sending;
  expect(await rig.close()).toBe(0);
  await phone.close();
}, 20000);

test("close during this editor's own turn: the turn is cancelled and its prompt answers", async () => {
  const rig = await startAcpRig(
    () =>
      new Scripted([
        [writeCall("tc1"), done],
        [text("done"), done],
      ]),
  );
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const uid = String((await rig.reply(2)).result?.sessionId);
  await rig.send(prompt(3, uid, "write hello.txt"));
  const ask = await rig.frameOf("session/request_permission");

  // Close WHILE this editor's own turn is suspended on its ask: the turn is
  // cancelled, and the editor's pending `session/prompt` must still answer
  // (the detach may not seal the controller under its own turn).
  await rig.send(close(4, uid));
  expect((await rig.reply(4)).result).toEqual({});
  expect((await rig.reply(3)).result).toMatchObject({ stopReason: "cancelled" });
  // The ask was withdrawn, and the session detached — never ended.
  expect(
    rig.frames.find(
      (f) =>
        f.method === "$/cancel_request" &&
        (f.params as { requestId?: unknown } | undefined)?.requestId === ask.id,
    ),
  ).toBeDefined();
  expect(rig.host.list({}).sessions.find((s) => s.sessionId === uid)?.archived).toBe(false);
  expect(await rig.close()).toBe(0);
}, 20000);
