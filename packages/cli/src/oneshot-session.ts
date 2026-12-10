/**
 * The one-shot run's (and `--plain`'s) saved session
 * (docs/feat/oneshot-session-log.md): the SAME stack the TUI drives, in this
 * process — a channel pair, a `SessionHost` (no persister: the main thread is
 * the only writer, AGENTS §7), a `Connection`, the `SessionSaver` and
 * `createLocalRuntime` — so the run leaves an ordinary `<uid>.jsonl` (resumable,
 * listed) with one `usage` entry per model request and the tool times.
 *
 * No worker thread (nothing is drawn here) and the agent is built exactly as the
 * one-shot built it before (`buildAgent` with `autoTitle` off: no extra model
 * call), so the model sees the same tools. Images follow the worker's policy
 * (`daemonImagePolicy` + the forwarded store): a vision model reads an image
 * file, a text-only one gets today's tools. Nothing here is a second agent loop
 * or a second session path.
 */
import type { AgentEvent } from "@tentacle/agent";
import type { TentacleConfig } from "@tentacle/config";
import { PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import type { ConnectMcpResult } from "@tentacle/mcp";
import { createChannelPair } from "@tentacle/transport";
import { daemonImagePolicy } from "./image-policy.ts";
import { createLocalRuntime } from "./local-runtime.ts";
import type { RunUsage } from "./run-usage.ts";
import { withSubject } from "./say.ts";
import { laptopSessionStore, sessionStoreDir } from "./session-dirs.ts";
import { SessionSaver } from "./session-saver.ts";
import { APP_VERSION } from "./version.ts";
import { buildAgent, registerMcpTools, workerSessionBuild } from "./wiring.ts";

/**
 * Only the agent's own events reach the renderer: the client-only ones
 * (`history_reset`, a re-delivered `user_message`, `unsupported`) are dropped.
 * Pure.
 */
export function agentEventsOnly(event: { readonly type: string }): event is AgentEvent {
  return (
    event.type !== "history_reset" && event.type !== "user_message" && event.type !== "unsupported"
  );
}

export interface OneshotOptions {
  readonly config: TentacleConfig;
  /**
   * The connected MCP servers whose tools each agent build registers. Read at
   * build time (the session opens on the first prompt), so MCP may connect
   * after this session is created. Absent → none (`--plain`).
   */
  readonly mcp?: () => ConnectMcpResult | undefined;
  /** stderr: the hook trace and context notices, as before. */
  readonly err: (text: string) => void;
  /** Collects the saved log's `usage` entries for the `[usage]` line. */
  readonly usage: RunUsage;
}

export interface OneshotSession {
  /** The session's uid: `tentacle --resume <uid>`. */
  readonly uid: string;
  /** The session exists daemon-side (a prompt was sent): only then is there a file. */
  readonly opened: boolean;
  /**
   * One prompt as a turn. Yields the agent's events; a failed turn THROWS the
   * original error (its class and message, as the direct one-shot did).
   */
  send(prompt: string, signal?: AbortSignal): AsyncGenerator<AgentEvent>;
  /**
   * The end of the run, on every path: save what is unsaved (if the session
   * opened), close, wait for the writes. Returns the `[session] not saved: …`
   * lines to print (empty when all is on disk). Never throws.
   */
  finish(): Promise<string[]>;
}

export async function createOneshotSession(options: OneshotOptions): Promise<OneshotSession> {
  const { config, mcp, err, usage } = options;
  let turnError: unknown;
  const images = daemonImagePolicy(config);
  const [clientEnd, hostEnd] = createChannelPair();
  const host = new SessionHost({
    defaultCwd: config.cwd,
    identity: { tentacle: APP_VERSION, kind: "worker" },
    // The real failure reaches `onTurnError`; the client only sees a wrapper.
    exposeTurnErrors: true,
    onTurnError: (error) => {
      turnError = error;
    },
    ...(images ? { images } : {}),
    createAgent: (_cwd, ctx) => {
      const wired = buildAgent(
        { ...config, autoTitle: false },
        {
          ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
          ...(ctx.toolImages ? { toolImages: ctx.toolImages } : {}),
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

  const store = laptopSessionStore(sessionStoreDir(config.configDir, config.cwd), {
    keepSuperseded: config.sessions?.keepSuperseded === true,
  });
  // The saver sees every write the store takes: the `usage` entries are read
  // from them (by entry id), and the write goes on unchanged.
  const target = Object.create(store) as typeof store;
  target.write = (update) => {
    usage.pushLog(update.entries);
    return store.write(update);
  };
  // A failed save is reported by `drain` at the end, once: no live notices.
  const saver = new SessionSaver(target, () => {});
  const uid = crypto.randomUUID();
  const runtime = await createLocalRuntime({
    channel: clientEnd,
    disposeTransport: () => hostEnd.close(),
    // The ONE broker of this run (§7): today's one-shot approves everything, so
    // does the daemon side's default; no hooks trust store → project hooks stay declined.
    permissions: new PermissionBroker(),
    saver,
    cwd: config.cwd,
    model: config.model,
    resume: null,
    interactive: false,
    modelScope: "laptop",
    sessionId: uid,
  });
  const controller = runtime.createSession();
  // Over the RPC path a job's exit is NOT in the turn's stream (it is the
  // session-wide `job_end` notice), but the direct one-shot printed it as an
  // event. The ONE listener of this run buffers each exit; `send` yields it as
  // the same event, once (a REPL's exit between prompts shows with the next).
  const exits: AgentEvent[] = [];
  runtime.jobs.onExit((job) => {
    exits.push({
      type: "background_exit",
      jobId: job.id,
      command: job.command,
      status: job.status,
      exitCode: job.exitCode ?? null,
      ...(job.agent ? { agent: job.agent } : {}),
    });
  });

  return {
    uid,
    get opened() {
      return controller.opened();
    },
    async *send(prompt, signal) {
      turnError = undefined;
      try {
        yield* exits.splice(0);
        for await (const event of controller.send(prompt, signal)) {
          if (agentEventsOnly(event)) {
            yield event;
          }
          yield* exits.splice(0);
        }
      } catch (error) {
        throw turnError ?? error;
      }
    },
    async finish() {
      try {
        // A failure before the first event is not saved by the normal hooks.
        if (controller.opened()) {
          await controller.saveNow();
        }
      } catch {
        // The save's own outcome is the saver's (drain below).
      }
      try {
        await withTimeout(runtime.dispose(), 3_000);
      } catch {
        // The answer is already printed; a slow or failed close changes nothing.
      }
      return saver.drain({ timeoutMs: 10_000 }).catch(() => []);
    },
  };
}

function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
