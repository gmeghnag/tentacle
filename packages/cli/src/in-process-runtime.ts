/**
 * The in-process session stack (docs/feat/acp-in-process.md design 3, moved out
 * of `oneshot-session.ts`): a channel pair, a `SessionHost` (no persister: the
 * main thread is the only writer, AGENTS §7), a `Connection` and
 * `createLocalRuntime` over a laptop `SessionSaver` — the SAME stack the TUI
 * drives, so a session run here leaves an ordinary `<uid>.jsonl`.
 *
 * Callers: the one-shot run (an allow-all broker, no title call) and
 * `tentacle acp --local` (the ACP process's ONE broker, `config.autoTitle`).
 * Nothing here is a second agent loop or a second session path.
 */
import type { SessionRecord } from "@tentacle/agent";
import type { TentacleConfig } from "@tentacle/config";
import type { ModelProvider, PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import type { ConnectMcpResult } from "@tentacle/mcp";
import { createChannelPair } from "@tentacle/transport";
import type { HooksTrustStore } from "./hooks-trust.ts";
import { daemonImagePolicy } from "./image-policy.ts";
import { type LocalRuntime, createLocalRuntime } from "./local-runtime.ts";
import { withSubject } from "./say.ts";
import type { SessionSaver } from "./session-saver.ts";
import { APP_VERSION } from "./version.ts";
import { buildAgent, registerMcpTools, workerSessionBuild } from "./wiring.ts";

export interface InProcessRuntimeOptions {
  readonly config: TentacleConfig;
  /** The ONE broker of this process (AGENTS §7): every ask of the session reaches it. */
  readonly permissions: PermissionBroker;
  readonly saver: SessionSaver;
  /** The connected MCP servers each agent build registers (read at build time). */
  readonly mcp?: () => ConnectMcpResult | undefined;
  /** The hook trace and context notices. */
  readonly err: (text: string) => void;
  /** The real failure of a turn (the client only sees a wrapper). */
  readonly onTurnError?: (error: unknown) => void;
  /** Project hooks a person already trusted run; absent → they stay declined. */
  readonly hooksTrustStore?: HooksTrustStore;
  /** A session to resume (its uid + history are reused), else `null`. */
  readonly resume: SessionRecord | null;
  readonly sessionId?: string;
  /** The model-made title (OD6): the config's setting, or off (the one-shot). */
  readonly autoTitle: boolean;
  /** Test seam: the main model (production: the config's provider). */
  readonly modelOverride?: ModelProvider;
}

export async function createInProcessRuntime(
  options: InProcessRuntimeOptions,
): Promise<LocalRuntime> {
  const { config, mcp, err } = options;
  const images = daemonImagePolicy(config);
  const [clientEnd, hostEnd] = createChannelPair();
  const host = new SessionHost({
    defaultCwd: config.cwd,
    identity: { tentacle: APP_VERSION, kind: "worker" },
    // The real failure reaches `onTurnError`; the client only sees a wrapper.
    exposeTurnErrors: true,
    onTurnError: (error) => {
      options.onTurnError?.(error);
    },
    ...(images ? { images } : {}),
    createAgent: (_cwd, ctx) => {
      const wired = buildAgent(
        { ...config, autoTitle: options.autoTitle },
        {
          ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
          ...(ctx.toolImages ? { toolImages: ctx.toolImages } : {}),
          ...(options.modelOverride ? { modelOverride: options.modelOverride } : {}),
          // The trace is the chat drawn plain (OD4): a `○` notice, the subject in the sentence.
          log: (line) => err(`○ ${withSubject("Hook", line)}\n`),
          notice: (line) => err(`○ ${line}\n`),
        },
      );
      const connected = mcp?.();
      if (connected !== undefined) {
        registerMcpTools(connected, wired.tools);
      }
      return workerSessionBuild(wired);
    },
  });
  new Connection(hostEnd, host, () => {}, { exposeInternalErrors: true });
  return createLocalRuntime({
    channel: clientEnd,
    disposeTransport: () => hostEnd.close(),
    permissions: options.permissions,
    saver: options.saver,
    cwd: config.cwd,
    model: config.model,
    resume: options.resume,
    interactive: false,
    modelScope: "laptop",
    ...(options.hooksTrustStore ? { hooksTrustStore: options.hooksTrustStore } : {}),
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
  });
}
