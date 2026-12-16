import { disabledToolsOf, loadConfig } from "@tentacle/config";
import type { PermissionBroker } from "@tentacle/core";
import { startWorkerRuntime } from "../../packages/cli/src/local-runtime.ts";
import { laptopSessionStore, sessionStoreDir } from "../../packages/cli/src/session-dirs.ts";
import { SessionSaver } from "../../packages/cli/src/session-saver.ts";
import type { Driver, DriverEvent } from "./runner.ts";
import type { Task } from "./types.ts";

/**
 * The REAL driver: the in-process worker runtime (the same `RemoteClient` ↔
 * `Connection` stack the TUI uses, AGENTS §7) with the runner's ONE broker, the
 * desktop group switched on, and tracing on into a bench-private config dir.
 * Not unit-tested (it needs a model and the helper): the live baseline covers it.
 */
export async function openRuntimeDriver(opts: {
  readonly model: string;
  readonly task: Task;
  readonly configDir: string;
  readonly broker: PermissionBroker;
  /** Tools switched off for the baseline (e.g. a tool the tool set on `main` lacks). */
  readonly mask: readonly string[];
  readonly cwd: string;
}): Promise<Driver> {
  const env = {
    ...process.env,
    TENTACLE_CONFIG_DIR: opts.configDir,
    TENTACLE_DESKTOP_TRACE: "1",
    TENTACLE_MODEL: opts.model,
  };
  // The worker thread reads the trace switch from ITS env: mirror it in this process too.
  process.env.TENTACLE_DESKTOP_TRACE = "1";
  const loaded = await loadConfig({ env, cwd: opts.cwd });
  const toolsEnabled: Record<string, boolean> = {
    ...(loaded.toolsEnabled ?? {}),
    desktop: true,
    ...Object.fromEntries(opts.mask.map((t) => [t, false])),
  };
  const config = { ...loaded, toolsEnabled, disabledTools: disabledToolsOf(toolsEnabled) };
  const store = laptopSessionStore(sessionStoreDir(config.configDir, config.cwd), {
    keepSuperseded: false,
  });
  const runtime = await startWorkerRuntime(
    config,
    {
      permissions: opts.broker,
      saver: new SessionSaver(store, () => {}),
      resume: null,
    },
    () => {},
  );
  const session = runtime.createSession();
  return {
    send: (prompt, signal) => events(session.send(prompt, signal)),
    dispose: async () => {
      await runtime.dispose();
    },
  };
}

async function* events(source: AsyncIterable<unknown>): AsyncGenerator<DriverEvent> {
  for await (const event of source) {
    const e = event as {
      type?: string;
      usage?: { promptTokens?: number; completionTokens?: number };
    };
    if (e.type === "usage" && e.usage) {
      yield {
        type: "usage",
        promptTokens: e.usage.promptTokens ?? 0,
        completionTokens: e.usage.completionTokens ?? 0,
      };
    } else {
      yield { type: "other" };
    }
  }
}
