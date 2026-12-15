/**
 * `tentacle acp --local` (docs/feat/acp-in-process.md design 4): the place that
 * runs each ACP session IN this process — the one-shot's stack generalised
 * (`createInProcessRuntime`), one per session so each has its own MCP set, all
 * sharing the ACP process's ONE broker (AGENTS §7). Sessions are saved on the
 * laptop (`laptopSessionStore`: its lock and owner checks), exactly as the
 * TUI's worker saves them. WIRING ONLY: the shapes are `acp-map.ts`'s.
 */
import {
  type ChatMessage,
  type ModelProvider,
  type Notice,
  type PermissionBroker,
  noticePlainText,
} from "@tentacle/core";
import { type ConnectMcpResult, type ConnectOptions, connectMcpServers } from "@tentacle/mcp";
import { type AcpMcpServer, localSessionInfoOf, mcpServersOf } from "./acp-map.ts";
import type { TentacleConfig } from "./config.ts";
import { fileTrustStore } from "./hooks-trust.ts";
import { createInProcessRuntime } from "./in-process-runtime.ts";
import {
  FLUSH_ON_EXIT_TIMEOUT_MS,
  type LocalRuntime,
  type PersistingController,
} from "./local-runtime.ts";
import { laptopSessionStore, sessionStoreDir, sessionsRoot } from "./session-dirs.ts";
import { type SaveTarget, SessionSaver } from "./session-saver.ts";
import { readSessionRecord } from "./tui-sessions.ts";
import { untrustedText } from "./untrusted-text.ts";

/** What a place hands `acp.ts` for one opened session. */
export interface PlacedSession {
  readonly controller: PersistingController;
  /** Lines this session is told after its place line (MCP refusals, failures). */
  readonly lines: readonly string[];
  /** End this editor's hold on the session (a detach, or — local — its end). */
  close(): Promise<void>;
  /** `session/load` only (v2e): the resume's whole transcript, replayed by `acp.ts`. */
  readonly history?: readonly ChatMessage[];
}

export interface LocalPlaceDeps {
  /** THE broker of the ACP process (AGENTS §7): every session's asks reach it. */
  readonly permissions: PermissionBroker;
  readonly err: (line: string) => void;
  /** Test seam: the editor MCP servers' transport (production: spawn / HTTP). */
  readonly createTransport?: ConnectOptions["createTransport"];
  /** Test seam: each session's main model (production: the config's provider). */
  readonly model?: () => ModelProvider;
  /** Test seam: what the saver writes through (production: the laptop store). */
  readonly saveTarget?: (store: SaveTarget) => SaveTarget;
}

function bounded(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

const errorText = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message !== "" ? error.message : fallback;

export interface LocalPlace {
  open(config: TentacleConfig, editor: readonly AcpMcpServer[]): Promise<PlacedSession>;
  list(config: TentacleConfig): Promise<ReturnType<typeof localSessionInfoOf>[]>;
  /** `null`: the file holds no such session (`sessionNotFound`). */
  resume(
    config: TentacleConfig,
    id: string,
    editor: readonly AcpMcpServer[],
  ): Promise<PlacedSession | null>;
  /** EOF (F13): end every session, then report what did not land. */
  release(): Promise<void>;
}

export function localPlace(deps: LocalPlaceDeps): LocalPlace {
  const savers = new Map<string, SessionSaver>();
  /** Every open session's close (EOF ends them all). */
  const live = new Set<() => Promise<void>>();

  const storeOf = (config: TentacleConfig) =>
    laptopSessionStore(sessionStoreDir(config.configDir, config.cwd), {
      keepSuperseded: config.sessions?.keepSuperseded === true,
    });

  /** ONE saver per project directory: the writes of one dir stay ordered. */
  const saverFor = (config: TentacleConfig): SessionSaver => {
    const dir = sessionStoreDir(config.configDir, config.cwd);
    const known = savers.get(dir);
    if (known !== undefined) {
      return known;
    }
    const store = storeOf(config);
    const saver = new SessionSaver(deps.saveTarget?.(store) ?? store, (notice: Notice) =>
      deps.err(`tentacle acp: ${untrustedText(noticePlainText(notice))}`),
    );
    savers.set(dir, saver);
    return saver;
  };

  /** F16: the config's servers plus the editor's, each failure or refusal a line. */
  const connect = async (
    config: TentacleConfig,
    editor: readonly AcpMcpServer[],
  ): Promise<{ readonly mcp: ConnectMcpResult; readonly lines: string[] }> => {
    const configured = config.mcpServers ?? {};
    const mapped = mcpServersOf(editor, configured);
    const mcp = await connectMcpServers(
      { ...configured, ...mapped.servers },
      {
        // Never inherited: stdout is the editor's frame channel (§7).
        onStderr: (server, line) => deps.err(untrustedText(`mcp ${server}: ${line}`)),
        ...(deps.createTransport ? { createTransport: deps.createTransport } : {}),
      },
    );
    const lines = [
      ...mapped.refused.map((r) =>
        untrustedText(`the editor's MCP server ${r.name} is not attached: ${r.why}`),
      ),
      ...Object.entries(mcp.errors).map(([name, why]) =>
        untrustedText(`the MCP server ${name} did not start: ${why}`),
      ),
    ];
    return { mcp, lines };
  };

  const build = async (
    config: TentacleConfig,
    editor: readonly AcpMcpServer[],
    resume: Awaited<ReturnType<typeof readSessionRecord>>,
    history?: readonly ChatMessage[],
  ): Promise<PlacedSession> => {
    const { mcp, lines } = await connect(config, editor);
    let runtime: LocalRuntime;
    try {
      runtime = await createInProcessRuntime({
        config,
        // THE broker (§7): a fresh one here would approve every ask in silence.
        permissions: deps.permissions,
        saver: saverFor(config),
        mcp: () => mcp,
        err: (text) => deps.err(untrustedText(text.trimEnd())),
        onTurnError: (error) =>
          deps.err(`tentacle acp: a turn failed (${untrustedText(errorText(error, "unknown"))})`),
        // OD7 (D2 (a)): a project the person trusted in the TUI runs its hooks;
        // an untrusted one is declined with a notice, never asked in the editor.
        hooksTrustStore: fileTrustStore(config.configDir, (message) =>
          deps.err(`tentacle acp: ${untrustedText(message)}`),
        ),
        resume,
        ...(resume === null ? { sessionId: crypto.randomUUID() } : {}),
        // OD6: the editor's history shows titles; the extra call is the config's own.
        autoTitle: config.autoTitle,
        ...(deps.model ? { modelOverride: deps.model() } : {}),
      });
    } catch (error) {
      mcp.dispose();
      throw error;
    }
    const controller = runtime.createSession();
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      closing ??= (async () => {
        // OD4: nothing keeps a local session alive — the close ENDS it here,
        // after its last save (bounded); the file stays.
        await bounded(controller.flushed(), FLUSH_ON_EXIT_TIMEOUT_MS);
        await bounded(runtime.dispose(), FLUSH_ON_EXIT_TIMEOUT_MS);
        mcp.dispose();
        live.delete(close);
      })();
      return closing;
    };
    live.add(close);
    return { controller, lines, close, ...(history === undefined ? {} : { history }) };
  };

  return {
    open: (config, editor) => build(config, editor, null),

    async list(config) {
      // OD3: the LAPTOP view lists only what this place can resume — its scan
      // skips a daemon-owned session (`tentacle attach`'s) by its sidecar.
      const listed = await storeOf(config).list();
      if (listed.skipped.length > 0) {
        deps.err(
          `tentacle acp: ${listed.skipped.length} session file${listed.skipped.length === 1 ? " is" : "s are"} unreadable and not listed`,
        );
      }
      return listed.records.map(localSessionInfoOf);
    },

    async resume(config, id, editor) {
      // Rejects on an unusable file — unreadable, an unknown schema, or a
      // daemon's ("hosted by tentacle daemon — open it with `tentacle attach`"):
      // nothing is loaded or written (OD3).
      const record = await readSessionRecord(
        { root: sessionsRoot(config.configDir), cwd: config.cwd },
        id,
      );
      return record === null ? null : build(config, editor, record, record.messages);
    },

    async release() {
      await Promise.all([...live].map((close) => close()));
      for (const saver of savers.values()) {
        for (const line of await saver.drain({ timeoutMs: 10_000 }).catch(() => [])) {
          deps.err(untrustedText(line));
        }
      }
    },
  };
}
