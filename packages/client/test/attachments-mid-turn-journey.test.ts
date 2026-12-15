/**
 * CORE USER JOURNEY (AGENTS §8) of docs/feat/attachments-mid-turn.md (J1): a
 * person on the TUI attaches a screenshot while the agent works → the daemon
 * injects it at its next round → the MODEL's next request carries the image
 * ref, and the phone (a second real `RemoteClient`, its own real `initialize`
 * capabilities, its own channel) sees the steer with the ref and its own
 * transcript shows the text. Real `SessionHost` + `Connection` + `RemoteClient`,
 * a recording fake model, no fixed sleeps.
 *
 * The skew leg: a client that declares the OLDER capability set (no `updates`
 * list) still receives the steer — display class — so its text is never
 * dropped silently. Cross-cutting rules crossed: forward-compat (display
 * update, strip payload), permission routing (a steer asks nothing), pod trust
 * (the upload is the existing user-initiated `blob/open`, the pod never asks).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import {
  type ChatMessage,
  type ChatRequest,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import {
  type KnownSessionUpdateParams,
  Method,
  Notification,
  PROTOCOL_VERSION,
  type SessionUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import {
  apply as phoneApply,
  initialState as phoneInitial,
} from "../../../apps/mobile/src/transcript.ts";
import type { SessionEvent } from "../../tui/src/state.ts";
import { updateToEvent } from "../src/mapping.ts";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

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

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

const sha256Bytes = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 43, 44]);

function hostOf(model: ModelProvider, gate: Gate): SessionHost {
  return new SessionHost({
    defaultCwd: "/pod/work",
    images: { source: "store", maxBytes: 4 * 1024 * 1024 },
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model,
        tools: new ToolRegistry().register(gate.tool()),
        env: env as never,
        ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
        ...(ctx.attachmentFiles ? { attachmentFiles: ctx.attachmentFiles } : {}),
      }),
      permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
    }),
  });
}

describe("journey: a mid-turn image steer reaches the model and the phone", () => {
  test("the model's next round carries the ref; the phone's own mapping keeps it", async () => {
    const model = new Scripted();
    const gate = new Gate();
    const host = hostOf(model, gate);

    // The TUI: a real client, its real `initialize`.
    const [d1, c1] = createChannelPair();
    new Connection(d1, host);
    const tui = new RemoteClient(c1, new PermissionBroker(), undefined, { sha256Bytes });
    await tui.initialize();
    const sessionId = await tui.openSession("/pod/work", undefined, "S");

    // The phone: a second real client on the same daemon session, its own channel.
    const frames: KnownSessionUpdateParams[] = [];
    const [d2, c2] = createChannelPair();
    new Connection(d2, host);
    const phone = new RemoteClient(c2, new PermissionBroker(), undefined, {
      sha256Bytes,
      sharedAutoAccept: true,
      daemonWakes: true,
    });
    await phone.initialize();
    host.open({ sessionId }, { send: (u) => frames.push(u) });

    // An older display client: it declares no `updates` at all (the skew case).
    const [d3, c3] = createChannelPair();
    new Connection(d3, host);
    const oldUpdates: SessionUpdate[] = [];
    const old = new RpcPeer(c3, {
      onNotification: (method, params) => {
        if (method === Notification.SessionUpdate) {
          oldUpdates.push((params as KnownSessionUpdateParams & { update: never }).update);
        }
      },
      onRequest: async () => {
        throw new Error("unexpected request");
      },
    });
    await old.request(Method.Initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });

    // The turn: it blocks inside its tool, so it is running while the person types.
    const session = tui.newSession(undefined, sessionId);
    const events: SessionEvent[] = [];
    const consumed = (async () => {
      for await (const event of session.send("go")) events.push(event);
    })();
    await until(() => gate.waiting === 1);
    await old.request(Method.Open, { sessionId: "S" });

    // The person: a screenshot on the TUI, then Enter — a steer, mid-turn.
    const ref = await tui.attachImage(sessionId, PNG, {
      mimeType: "image/png",
      name: "shot.png",
    });
    await session.enqueue("what is this?", "q1", undefined, [{ type: "attachment", ref }]);

    gate.release();
    await consumed;

    // The MODEL's next round carries the image.
    const round2 = model.requests[1] ?? [];
    const steered = round2.find((m) => m.role === "user" && m.content === "what is this?");
    expect(steered?.attachments).toEqual([ref]);

    // The TUI's own event stream carries the steer with its refs.
    const steer = events.find((e) => e.type === "steer");
    expect(steer).toMatchObject({ type: "steer", text: "what is this?", attachments: [ref] });

    // The phone: the daemon's frames through the client's own mapping, then its
    // own transcript — the refs are kept, never a text-only drop.
    await until(() => frames.some((f) => f.update.type === "steer"));
    const phoneEvents = frames
      .map((f) => updateToEvent(f.update, new Map()))
      .filter((e): e is NonNullable<typeof e> => e !== null);
    const phoneSteer = phoneEvents.find((e) => e.type === "steer");
    expect(phoneSteer).toMatchObject({ type: "steer", text: "what is this?", attachments: [ref] });
    let phoneState = phoneInitial;
    for (const event of phoneEvents) {
      phoneState = phoneApply(phoneState, event as never, 1);
    }
    expect(phoneState.rows.some((r) => r.kind === "user" && r.text === "what is this?")).toBe(true);

    // The skew client (no `updates` declared) still gets the display update,
    // its text intact: never a silent skip because it did not declare it.
    await until(() => oldUpdates.some((u) => u.type === "steer"));
    const olderSteer = oldUpdates.find((u) => u.type === "steer");
    const olderEvent = olderSteer ? updateToEvent(olderSteer, new Map()) : null;
    expect(olderEvent).toMatchObject({ type: "steer", text: "what is this?" });

    tui.close();
    phone.close();
    old.close();
  });
});
