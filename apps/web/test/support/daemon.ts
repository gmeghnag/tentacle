/**
 * A real `serve`-shaped daemon for the page's boundary tests (the plan's
 * Repro 3, made permanent): `SessionHost` with `sharedAutoAccept` +
 * `answersAutoAccept`, a phone attachment holding session `S`, and a dialer
 * that opens a real `Connection` with a `web` principal. Every frame the page
 * SENDS and every error the daemon answers is recorded.
 */
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { type Attachment, Connection, type HostedSession, SessionHost } from "@tentacle/daemon";
import type { KnownSessionUpdateParams, PermissionRequestUpdate } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { z } from "zod";

export const done: StreamEvent = { type: "done" };
export const text = (delta: string): StreamEvent => ({ type: "text", delta });
export const call = (id: string, name = "askme"): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: "{}" },
});

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [text("ok"), done]) yield event;
  }
}

export function serveHost(script: readonly (readonly StreamEvent[])[]) {
  const runs: string[] = [];
  const model = new Scripted(script);
  const host = new SessionHost({
    defaultCwd: "/tmp/web-app-chat",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      registry.register({
        name: "askme",
        description: "a tool that asks",
        inputSchema: z.object({}).passthrough(),
        permission: "ask",
        async execute() {
          runs.push("askme");
          return { content: "askme ok" };
        },
      });
      const agent = new Agent({
        model,
        tools: registry,
        env: {} as ExecutionEnvironment,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  return { host, runs };
}

/** The phone: an in-process attachment that sees every update (and so every ask). */
export function phoneOn(host: SessionHost): {
  hosted: HostedSession;
  asks(): PermissionRequestUpdate[];
} {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const { hosted } = host.open({ sessionId: "S", create: true }, attachment);
  return {
    hosted,
    asks() {
      const updates = frames.map((f) => f.update);
      const resolved = new Set(
        updates.flatMap((u) => (u.type === "permission_resolved" ? [u.requestId] : [])),
      );
      return updates.filter(
        (u): u is PermissionRequestUpdate =>
          u.type === "permission_request" && !resolved.has(u.requestId),
      );
    },
  };
}

export interface Spy {
  /** Methods of every request/notification the page sent. */
  readonly sent: string[];
  /** Error codes the daemon answered with. */
  readonly errors: number[];
  readonly channels: DuplexChannel[];
}

/** A dialer into `host` as the `web` principal of grant `g1` on session `S`. */
export function webDialer(host: () => SessionHost, spy: Spy): () => Promise<DuplexChannel> {
  return async () => {
    const [daemonSide, pageSide] = createChannelPair();
    new Connection(daemonSide, host(), undefined, {
      principal: { kind: "web", grantId: "g1", sessionId: "S", scope: "chat" },
    });
    const send = daemonSide.send.bind(daemonSide);
    daemonSide.send = (data: string) => {
      const code = (JSON.parse(data) as { error?: { code?: number } }).error?.code;
      if (typeof code === "number") spy.errors.push(code);
      send(data);
    };
    const out = pageSide.send.bind(pageSide);
    pageSide.send = (data: string) => {
      const method = (JSON.parse(data) as { method?: string }).method;
      if (method !== undefined) spy.sent.push(method);
      out(data);
    };
    spy.channels.push(pageSide);
    return pageSide;
  };
}

export const newSpy = (): Spy => ({ sent: [], errors: [], channels: [] });
