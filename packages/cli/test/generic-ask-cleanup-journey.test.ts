/**
 * The CORE USER JOURNEY of docs/feat/generic-ask-cleanup.md (AGENTS §8/§9): the
 * agent asks to share a container's port in a session open in an editor and on
 * a second device → the editor shows the daemon's own choices → the person picks
 * «Share PUBLICLY» in the editor → the tool gets exactly that answer and the
 * other device's ask closes.
 *
 * Real `SessionHost`, real `tentacle acp` adapter, real `RemoteClient` as the
 * second device. Cross-cutting rules crossed: single broker, auto-accept (the
 * danger case), first answer wins.
 */
import { expect, test } from "bun:test";
import {
  DISMISSED,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import {
  type AcpRig,
  Scripted,
  done,
  initialize,
  newSession,
  prompt,
  secondClient,
  startAcpRig,
  text,
} from "./acp-rig.ts";

const SHARE: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put container web port 80/tcp on the INTERNET?",
  input: {},
};

/** The parent's danger set: a deny, a reply and one danger allow. */
const DANGER: PermissionRequest = {
  ...SHARE,
  options: [
    {
      id: "share_public",
      role: "allow",
      label: "Share PUBLICLY",
      danger: { risk: "anyone with the address" },
      response: { allowed: true, scope: "once" },
    },
    { id: "reject_once", role: "deny", label: "Deny", quick: true, response: { allowed: false } },
    { id: "reply", role: "reply", label: "Talk", response: { allowed: false } },
  ],
};

interface Seen {
  answer: (response: PermissionResponse) => void;
  aborted: boolean;
}

interface Option {
  readonly optionId: string;
  readonly name: string;
}

/** An editor and a second device on one session; the next turn asks `request`. */
async function start(request: PermissionRequest) {
  const answers: PermissionResponse[] = [];
  const running: AcpRig[] = [];
  const tools = new ToolRegistry();
  tools.register({
    name: "share",
    description: "asks like a container share",
    inputSchema: z.object({}),
    permission: "none",
    execute: async (_input, ctx) => {
      const spy = running[0]?.spy;
      if (spy === undefined) throw new Error("no rig");
      answers.push(
        await spy.request(request, {
          toolCallId: ctx.toolCallId ?? "c1",
          origin: "call",
          signal: ctx.signal,
        }),
      );
      return { content: "done" };
    },
  });
  const rig = await startAcpRig(
    new Scripted([
      [text("hi"), done],
      [{ type: "tool_call", toolCall: { id: "c1", name: "share", arguments: "{}" } }, done],
      [text("ok"), done],
    ]),
    { tools },
  );
  running.push(rig);
  await rig.send(initialize());
  await rig.reply(1);
  await rig.send(newSession(2, rig.dir));
  const sessionId = String((await rig.reply(2)).result?.sessionId);
  await rig.send(prompt(3, sessionId, "hello"));
  await rig.reply(3);

  const seen: Seen[] = [];
  const second = await secondClient(
    rig.host,
    new PermissionBroker(
      (_request, options) =>
        new Promise((resolve) => {
          const entry: Seen = { answer: resolve, aborted: false };
          seen.push(entry);
          options?.signal?.addEventListener(
            "abort",
            () => {
              entry.aborted = true;
              resolve(DISMISSED);
            },
            { once: true },
          );
        }),
    ),
  );
  await second.client.newSession(undefined, sessionId, undefined, { attach: {} }).open();
  return { rig, sessionId, answers, seen, second };
}

const editorAsk = (rig: AcpRig) => rig.frameOf("session/request_permission");
const optionsOf = (frame: { params?: Record<string, unknown> }): Option[] =>
  (frame.params?.options ?? []) as Option[];

test("the editor shows the daemon's choices and «Share PUBLICLY» reaches the tool", async () => {
  const { rig, sessionId, answers, seen, second } = await start(SHARE);
  try {
    await rig.send(prompt(4, sessionId, "share it"));
    const ask = await editorAsk(rig);
    expect(optionsOf(ask).map((o) => [o.optionId, o.name])).toEqual([
      ["share_link", "Share with a secret link"],
      ["share_public", "Share PUBLICLY: anyone with the address"],
      ["reject_once", "Deny"],
    ]);
    await rig.waitFor(() => seen[0], "the second device's ask");
    await rig.send({
      jsonrpc: "2.0",
      id: ask.id,
      result: { outcome: { outcome: "selected", optionId: "share_public" } },
    });
    await rig.reply(4);
    expect(answers).toEqual([{ allowed: true, scope: "once", choice: "public" }]);
    await rig.waitFor(() => (seen[0]?.aborted ? true : undefined), "the other ask to close");
    expect(seen).toHaveLength(1);
  } finally {
    await rig.close();
    await second.close();
  }
}, 20000);

test("a danger-only allow: auto-accept and the editor leave it to the second device", async () => {
  const { rig, sessionId, answers, seen, second } = await start(DANGER);
  try {
    await rig.send({
      jsonrpc: "2.0",
      id: 5,
      method: "session/set_mode",
      params: { sessionId, modeId: "auto-accept" },
    });
    await rig.reply(5);
    await rig.send(prompt(4, sessionId, "share it"));
    const ask = await editorAsk(rig);
    expect(optionsOf(ask).map((o) => o.optionId)).toEqual(["reject_once"]);
    const other = await rig.waitFor(() => seen[0], "the second device's ask");
    expect(answers).toEqual([]);
    other.answer({ allowed: true, scope: "once", optionId: "share_public" });
    await rig.reply(4);
    expect(answers).toEqual([{ allowed: true, scope: "once" }]);
  } finally {
    await rig.close();
    await second.close();
  }
}, 20000);
