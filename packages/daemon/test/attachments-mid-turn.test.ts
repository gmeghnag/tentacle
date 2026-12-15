/**
 * Attachments in queued messages and mid-turn steers
 * (docs/feat/attachments-mid-turn.md T3, T4, J1, J2), through a real
 * `Connection` + `SessionHost` + `HostedSession` with a recording fake model.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import {
  type AttachmentRef,
  type ChatMessage,
  type ChatRequest,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import { Method, Notification, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import {
  DAEMON_STATE_VERSION_NO_MEDIA,
  DAEMON_STATE_VERSION_QUEUED_MEDIA,
  sidecarOf,
} from "../src/daemon-state-file.ts";
import { parseStateFile } from "../src/daemon-state-file.ts";
import { Connection, type ImagePolicy, SessionHost } from "../src/index.ts";
import { reconcileOnReload } from "../src/persisted-session.ts";
import { uploadBlob } from "./support/upload-blob.ts";

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const refFor = (text: string, name = "shot.png"): AttachmentRef => {
  const bytes = new TextEncoder().encode(text);
  return { id: sha(bytes), mimeType: "image/png", size: bytes.length, name };
};
const block = (ref: AttachmentRef) => ({ type: "attachment", ref });

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

/** Round 1 calls `block` (held until `release`), later rounds answer. */
class Scripted implements ModelProvider {
  readonly id = "scripted";
  readonly requests: ChatMessage[][] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request.messages.map((m) => ({ ...m })));
    if (this.requests.length === 1) {
      yield { type: "tool_call", toolCall: { id: "c1", name: "block", arguments: "{}" } };
    } else {
      yield { type: "text", delta: "ok" };
    }
    yield { type: "done" };
  }
}

class Gate {
  waiting = 0;
  private waiters: Array<() => void> = [];
  release(): void {
    for (const r of this.waiters.splice(0)) r();
  }
  tool(): Tool {
    return {
      name: "block",
      description: "block",
      inputSchema: z.object({}).passthrough(),
      permission: "none",
      execute: async () => {
        this.waiting++;
        await new Promise<void>((r) => this.waiters.push(r));
        return { content: "done" };
      },
    };
  }
}

interface Rig {
  readonly host: SessionHost;
  readonly model: Scripted;
  readonly gate: Gate;
  readonly client: RpcPeer;
  readonly channel: { sendBytes(data: Uint8Array): void };
  readonly updates: { type: string; [k: string]: unknown }[];
}

function rig(
  policy: ImagePolicy | null | undefined = { source: "store", maxBytes: 4 * 1024 * 1024 },
): Rig {
  const model = new Scripted();
  const gate = new Gate();
  const host = new SessionHost({
    defaultCwd: "/tmp/attachments-mid-turn",
    ...(policy !== null ? { images: policy } : {}),
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model,
        tools: new ToolRegistry().register(gate.tool()),
        env: env as never,
        ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
        ...(ctx.attachmentFiles ? { attachmentFiles: ctx.attachmentFiles } : {}),
      }),
      permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
      settingsReport: { carried: {}, overridden: {} },
    }),
  });
  const [d, c] = createChannelPair();
  new Connection(d, host);
  const updates: { type: string; [k: string]: unknown }[] = [];
  const client = new RpcPeer(c, {
    onNotification: (method, params) => {
      if (method === Notification.SessionUpdate) {
        updates.push((params as { update: { type: string } }).update as never);
      }
    },
    onRequest: async (method: string) => {
      if (method === Method.HooksTrust) return { trusted: false };
      throw new Error(`unexpected request ${method}`);
    },
  });
  return { host, model, gate, client, channel: c, updates };
}

async function ready(r: Rig): Promise<void> {
  await r.client.request(Method.Initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
  });
  await r.client.request(Method.Open, { sessionId: "S", create: true });
}

const upload = (r: Rig, text: string) =>
  uploadBlob(r.client, r.channel, "S", new TextEncoder().encode(text));

/** Start T1 and wait until its tool call blocks (a turn that is running). */
async function runningTurn(r: Rig): Promise<void> {
  await ready(r);
  await r.client.request(Method.Prompt, {
    sessionId: "S",
    turnId: "T1",
    content: [{ type: "text", text: "go" }],
  });
  await until(() => r.gate.waiting === 1);
}

const enqueue = (r: Rig, id: string, text: string, attachments?: unknown[], turnId = "T1") =>
  r.client.request(Method.Enqueue, {
    sessionId: "S",
    id,
    turnId,
    text,
    ...(attachments ? { attachments } : {}),
  });

async function refusalOf(p: Promise<unknown>): Promise<{ code: number; reason?: string }> {
  try {
    await p;
  } catch (error) {
    const e = error as { code?: number; data?: { reason?: string } };
    return { code: e.code ?? -1, ...(e.data?.reason ? { reason: e.data.reason } : {}) };
  }
  throw new Error("expected a refusal");
}

const queuedStates = (r: Rig) =>
  r.updates.flatMap((u) =>
    u.type === "queued"
      ? [
          {
            entries: u.entries as { id: string; text: string; attachments?: AttachmentRef[] }[],
            returned: u.returned,
          },
        ]
      : [],
  );

describe("T3: enqueue with an image mid-turn", () => {
  test("the model's next round carries the ref; steer and queue rows show it (J1)", async () => {
    const r = rig();
    await runningTurn(r);
    await upload(r, "png-1");
    const ref = refFor("png-1");
    await enqueue(r, "q1", "what is this?", [block(ref)]);
    // The row is visible with its refs while it waits.
    expect(queuedStates(r).at(-1)?.entries).toEqual([
      { id: "q1", text: "what is this?", attachments: [ref] },
    ]);
    r.gate.release();
    await until(() => r.updates.some((u) => u.type === "turn_end"));
    const round2 = r.model.requests[1] ?? [];
    const steered = round2.find((m) => m.role === "user" && m.content === "what is this?");
    expect(steered?.attachments).toEqual([ref]);
    const steer = r.updates.find((u) => u.type === "steer");
    expect(steer).toMatchObject({ text: "what is this?", id: "q1", attachments: [ref] });
    // The drain leaves the queue empty, and the history keeps the ref.
    expect(queuedStates(r).at(-1)?.entries).toEqual([]);
    const history = r.host.get("S")?.snapshotPage().messages ?? [];
    expect(history.some((m) => m.role === "user" && m.attachments?.[0]?.id === ref.id)).toBe(true);
  });

  test('an image-only steer (text "") is accepted and reaches the model', async () => {
    const r = rig();
    await runningTurn(r);
    await upload(r, "png-2");
    await enqueue(r, "q1", "", [block(refFor("png-2"))]);
    r.gate.release();
    await until(() => r.updates.some((u) => u.type === "turn_end"));
    expect(
      (r.model.requests[1] ?? []).some((m) => m.role === "user" && m.attachments?.length === 1),
    ).toBe(true);
  });

  test("images off → AttachmentRefused{images_off}; nothing is queued", async () => {
    const r = rig(null);
    await runningTurn(r);
    const failed = await refusalOf(enqueue(r, "q1", "x", [block(refFor("any"))]));
    expect(failed.reason).toBe("images_off");
    expect(queuedStates(r)).toEqual([]);
    r.gate.release();
  });

  test("a ref never uploaded → not_uploaded; nothing is queued", async () => {
    const r = rig();
    await runningTurn(r);
    const failed = await refusalOf(enqueue(r, "q1", "x", [block(refFor("never"))]));
    expect(failed.reason).toBe("not_uploaded");
    expect(queuedStates(r)).toEqual([]);
    r.gate.release();
  });

  test("empty text without attachments → InvalidParams (what the schema cannot say)", async () => {
    const r = rig();
    await runningTurn(r);
    const failed = await refusalOf(enqueue(r, "q1", ""));
    expect(failed.code).toBe(-32602);
    expect(queuedStates(r)).toEqual([]);
    r.gate.release();
  });

  test("a retried id is injected once", async () => {
    const r = rig();
    await runningTurn(r);
    await upload(r, "png-3");
    const att = [block(refFor("png-3"))];
    await enqueue(r, "q1", "look", att);
    await enqueue(r, "q1", "look", att);
    r.gate.release();
    await until(() => r.updates.some((u) => u.type === "turn_end"));
    expect(r.updates.filter((u) => u.type === "steer")).toHaveLength(1);
  });

  test("a turn cancelled before the drain returns the row WITH its refs", async () => {
    const r = rig();
    await runningTurn(r);
    await upload(r, "png-4");
    const ref = refFor("png-4");
    await enqueue(r, "q1", "look", [block(ref)]);
    r.host.get("S")?.cancel();
    r.gate.release();
    await until(() => r.updates.some((u) => u.type === "turn_end"));
    const last = queuedStates(r).at(-1);
    expect(last?.returned).toEqual([
      { id: "q1", text: "look", attachments: [ref], cause: "cancelled" },
    ]);
  });
});

describe("T3: the sidecar is v8 only when a queued row carries refs", () => {
  const base = (over: Record<string, unknown>) =>
    ({
      id: "S",
      logHead: { seq: 0, id: "x" },
      logged: [],
      messages: [],
      lastActiveAt: 1,
      updatedAt: 1,
      title: "",
      turns: [],
      enqueueIds: [],
      returned: [],
      ...over,
    }) as never;
  const ref = refFor("png");
  test("refs in the steering queue or in returned → 8; text only → 1", () => {
    const turn = (extra: unknown[]) => ({
      turnId: "T",
      steering: ["a"],
      steeringIds: ["q"],
      ...(extra.length > 0 ? { steeringExtra: extra } : {}),
    });
    expect(sidecarOf(base({ turn: turn([{ attachments: [ref] }]) })).schemaVersion).toBe(
      DAEMON_STATE_VERSION_QUEUED_MEDIA,
    );
    expect(
      sidecarOf(base({ returned: [{ id: "q", text: "", attachments: [ref], cause: "ended" }] }))
        .schemaVersion,
    ).toBe(DAEMON_STATE_VERSION_QUEUED_MEDIA);
    expect(sidecarOf(base({ turn: turn([]) })).schemaVersion).toBe(DAEMON_STATE_VERSION_NO_MEDIA);
  });
});

describe("T3 (review 1): the v8 sidecar round-trips and a reload gives the refs back", () => {
  const ref = refFor("png", "shot.png");
  const record = (over: Record<string, unknown>) =>
    ({
      id: "S",
      logHead: { seq: 1, id: "x" },
      logged: [],
      messages: [{ role: "user", content: "go" }],
      lastActiveAt: 1,
      updatedAt: 1,
      title: "",
      turns: [{ turnId: "T" }],
      enqueueIds: ["q1"],
      returned: [],
      loadNotes: [],
      ...over,
    }) as never;
  const turn = {
    turnId: "T",
    steering: ["look", "plain"],
    steeringIds: ["q1", "q2"],
    steeringExtra: [{ attachments: [ref] }, {}],
  };

  test("sidecarOf → JSON → parseStateFile keeps turn.steeringExtra (v8)", () => {
    const text = JSON.stringify(sidecarOf(record({ turn })));
    const parsed = parseStateFile(text, "S");
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.value.kind === "unit" && parsed.value.sidecar.turn) {
      expect(parsed.value.sidecar.schemaVersion).toBe(DAEMON_STATE_VERSION_QUEUED_MEDIA);
      expect(parsed.value.sidecar.turn.steeringExtra).toEqual([{ attachments: [ref] }, {}]);
    } else {
      throw new Error("not a daemon state with a turn");
    }
  });

  test("a returned row with refs round-trips too", () => {
    const returned = [{ id: "q9", text: "", attachments: [ref], cause: "ended" as const }];
    const parsed = parseStateFile(JSON.stringify(sidecarOf(record({ returned }))), "S");
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.value.kind === "unit") {
      expect(parsed.value.sidecar.returned).toEqual(returned);
    }
  });

  test("an older version stamp with steeringExtra is refused, never half-loaded", () => {
    const side = JSON.parse(JSON.stringify(sidecarOf(record({ turn }))));
    side.schemaVersion = DAEMON_STATE_VERSION_NO_MEDIA;
    expect(parseStateFile(JSON.stringify(side), "S").ok).toBe(false);
  });

  test("reconcileOnReload of a cut turn hands the undrained steers back WITH their refs", () => {
    const out = reconcileOnReload(record({ turn }));
    const q1 = out.returned.find((r) => r.id === "q1");
    expect(q1).toEqual({ id: "q1", text: "look", attachments: [ref], cause: "ended" });
    const q2 = out.returned.find((r) => r.id === "q2");
    expect(q2).toEqual({ id: "q2", text: "plain", cause: "ended" });
  });
});

describe("T4 / J2: send now merges the queued rows' images into the new prompt", () => {
  test("two queued rows with images → the new turn's prompt message has both refs", async () => {
    const r = rig();
    await runningTurn(r);
    await upload(r, "png-a");
    await upload(r, "png-b");
    const a = refFor("png-a", "a.png");
    const b = refFor("png-b", "b.png");
    await r.client.request(Method.SendNow, {
      sessionId: "S",
      turnId: "T2",
      interrupt: { kind: "turn", turnId: "T1" },
      messages: [
        { id: "m1", text: "first", attachments: [block(a)] },
        { id: "m2", text: "second", attachments: [block(b)] },
      ],
    });
    r.gate.release();
    await until(() => r.updates.some((u) => u.type === "turn_end" && u.turnId === "T2"));
    const start = r.updates.find((u) => u.type === "turn_start" && u.turnId === "T2");
    expect(start).toMatchObject({ prompt: "first\n\nsecond", attachments: [a, b] });
    const sent = (r.model.requests.at(-1) ?? []).find(
      (m) => m.role === "user" && typeof m.content === "string" && m.content.includes("first"),
    );
    expect(sent?.attachments).toEqual([a, b]);
  });

  test("more than 5 images → refused BEFORE the cancel; the turn keeps running", async () => {
    const r = rig();
    await runningTurn(r);
    const refs = Array.from({ length: 3 }, (_, i) => refFor(`p${i}`, `p${i}.png`));
    for (const [i, ref] of refs.entries()) await upload(r, `p${i}`);
    const failed = await refusalOf(
      r.client.request(Method.SendNow, {
        sessionId: "S",
        turnId: "T2",
        interrupt: { kind: "turn", turnId: "T1" },
        // 3 + 3 images across two rows: over the per-message cap once merged.
        messages: [
          { id: "m1", text: "a", attachments: refs.map(block) },
          { id: "m2", text: "b", attachments: refs.map(block) },
        ],
      }),
    );
    expect(failed.reason).toBe("invalid_ref");
    expect(r.updates.some((u) => u.type === "turn_end")).toBe(false);
    r.gate.release();
    await until(() => r.updates.some((u) => u.type === "turn_end" && u.turnId === "T1"));
    expect(r.updates.find((u) => u.type === "turn_end")).toMatchObject({ stopReason: "end_turn" });
  });
});
