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
import {
  type KnownSessionUpdateParams,
  MAX_IMAGE_BYTES,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { z } from "zod";

export const done: StreamEvent = { type: "done" };
export const text = (delta: string): StreamEvent => ({ type: "text", delta });
export const reasoning = (delta: string): StreamEvent => ({ type: "reasoning", delta });
/** A described `shell` call (the phone's intent line + `$ command`). */
export const shellCall = (id: string, command: string, description: string): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name: "shell", arguments: JSON.stringify({ command, description }) },
});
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

/**
 * `store: true`: this daemon holds uploads, like `serve` (images and PDFs, the
 * phone's caps — docs/feat/web-attachments.md); `extracted` records each PDF
 * the fake extractor was handed.
 */
export function serveHost(
  script: readonly (readonly StreamEvent[])[],
  opts: { readonly store?: boolean } = {},
) {
  const runs: string[] = [];
  // A `shell` call whose command says "slow" waits here until `release()` (a call seen running).
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const extracted: Uint8Array[] = [];
  const model = new Scripted(script);
  const host = new SessionHost({
    defaultCwd: "/tmp/web-app-chat",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    ...(opts.store === true
      ? {
          images: { source: "store" as const, maxBytes: MAX_IMAGE_BYTES },
          documents: {
            source: "store" as const,
            maxBytes: MAX_IMAGE_BYTES,
            extract: async (bytes: Uint8Array) => {
              extracted.push(bytes);
              return { ok: true as const, numPages: 1, pages: [{ n: 1, text: "pdf text" }] };
            },
          },
        }
      : {}),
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
      registry.register({
        name: "shell",
        description: "a shell that can wait or fail",
        inputSchema: z.object({}).passthrough(),
        permission: "ask",
        async execute(input: Record<string, unknown>) {
          const command = String(input.command ?? "");
          runs.push(`shell:${command}`);
          if (command.includes("slow")) await gate;
          return command.includes("fail")
            ? { content: "exit=125\nboom", isError: true }
            : { content: "exit=0\nfine" };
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
  return { host, runs, extracted, release: () => release() };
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
  /** The params of every `session/prompt` the page sent (what reached the daemon). */
  readonly prompts: unknown[];
  /** The params of every `session/enqueue` the page sent. */
  readonly enqueues: unknown[];
}

/** A dialer into `host` as the `web` principal of grant `g1` on session `S`. */
export function webDialer(
  host: () => SessionHost,
  spy: Spy,
  scope: "chat" | "read" = "chat",
): () => Promise<DuplexChannel> {
  return async () => {
    const [daemonSide, pageSide] = createChannelPair();
    new Connection(daemonSide, host(), undefined, {
      principal: { kind: "web", grantId: "g1", sessionId: "S", scope },
    });
    const send = daemonSide.send.bind(daemonSide);
    daemonSide.send = (data: string) => {
      const code = (JSON.parse(data) as { error?: { code?: number } }).error?.code;
      if (typeof code === "number") spy.errors.push(code);
      send(data);
    };
    const out = pageSide.send.bind(pageSide);
    pageSide.send = (data: string) => {
      const frame = JSON.parse(data) as { method?: string; params?: unknown };
      const method = frame.method;
      if (method !== undefined) spy.sent.push(method);
      if (method === "session/prompt") spy.prompts.push(frame.params);
      if (method === "session/enqueue") spy.enqueues.push(frame.params);
      out(data);
    };
    spy.channels.push(pageSide);
    return pageSide;
  };
}

export const newSpy = (): Spy => ({
  sent: [],
  errors: [],
  channels: [],
  prompts: [],
  enqueues: [],
});
