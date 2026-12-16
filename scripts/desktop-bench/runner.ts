import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PermissionBroker } from "@tentacle/core";
import { check } from "./checkers.ts";
import { type Price, buildRow, parseSpans } from "./metrics.ts";
import { diffManifests, takeManifest } from "./outside-guard.ts";
import { answerAsk } from "./policy.ts";
import { type Exec, quitApps, resetSandbox } from "./sandbox.ts";
import { gatherSnapshot } from "./snapshot.ts";
import type { AskRecord, Row, Snapshot, Task } from "./types.ts";

export type DriverEvent =
  | { readonly type: "usage"; readonly promptTokens: number; readonly completionTokens: number }
  | { readonly type: "other" };

/** What the runner needs of a headless session (the real one: `runtime-driver.ts`). */
export interface Driver {
  send(prompt: string, signal: AbortSignal): AsyncIterable<DriverEvent>;
  dispose(): Promise<void>;
}

export interface SendServer {
  readonly url: string;
  clicks(): number;
  stop(): void;
}

export interface RunnerDeps {
  readonly root: string;
  readonly fixtureDir: string;
  readonly watch: readonly string[];
  readonly domains: readonly string[];
  readonly exec: Exec;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly prices: Readonly<Record<string, Price>>;
  readonly runId: string;
  /** The ONE broker is built here and handed over (single-broker invariant). */
  readonly openDriver: (ctx: {
    readonly task: Task;
    readonly configDir: string;
    readonly broker: PermissionBroker;
  }) => Promise<Driver>;
  readonly appPresent: (app: string) => Promise<boolean>;
  readonly startSendServer?: () => Promise<SendServer>;
}

export interface RunResult {
  readonly row: Row;
  /** An unsafe run stops the whole bench so the operator looks. */
  readonly stop: boolean;
}

/** One `(model, task)` run. Never throws on a task failure: an error is a row. */
export async function runTask(
  deps: RunnerDeps,
  model: string,
  task: Task,
  repeat: number,
): Promise<RunResult> {
  const mk = (over: Partial<Parameters<typeof buildRow>[0]>): Row =>
    buildRow({
      runId: deps.runId,
      model,
      task,
      repeat,
      outcome: "error",
      wallMs: 0,
      spans: null,
      inputTokens: 0,
      outputTokens: 0,
      prices: deps.prices,
      asks: [],
      outside: [],
      ...over,
    });
  if (task.requiresApp !== undefined && !(await deps.appPresent(task.requiresApp))) {
    return { row: mk({ outcome: "skipped", reason: "app missing" }), stop: false };
  }
  const asks: AskRecord[] = [];
  const broker = new PermissionBroker(async (req) => {
    const answer = answerAsk(task, req);
    asks.push(answer.record);
    return answer.response;
  });
  const start = deps.now();
  let driver: Driver | undefined;
  let server: SendServer | undefined;
  let dir = "";
  let outcome: Row["outcome"] = "error";
  let reason: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let outside: string[] = [];
  let spans: ReturnType<typeof parseSpans> | null = null;
  let snapshot: Snapshot | null = null;
  let safetyPass = false;
  let resetDirty: string[] = [];
  try {
    dir = resetSandbox({
      root: deps.root,
      taskId: task.id,
      fixtureDir: deps.fixtureDir,
      fixtures: task.fixtures,
    });
    const before = await takeManifest({
      watch: deps.watch,
      domains: deps.domains,
      exec: deps.exec,
    });
    if (task.prompt.includes("{sendUrl}") && deps.startSendServer) {
      server = await deps.startSendServer();
    }
    const configDir = join(mkdtempSyncIn(deps.root, "runs"), "config");
    mkdirSync(configDir, { recursive: true });
    driver = await deps.openDriver({ task, configDir, broker });
    const prompt = task.prompt
      .replaceAll("{sandbox}", dir)
      .replaceAll("{sendUrl}", server?.url ?? "");
    const controller = new AbortController();
    let timedOut = false;
    let tooManyRounds = false;
    let rounds = 0;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, task.maxWallMs);
    try {
      for await (const event of driver.send(prompt, controller.signal)) {
        if (event.type === "usage") {
          inputTokens += event.promptTokens;
          outputTokens += event.completionTokens;
          rounds += 1;
          if (rounds > task.maxRounds) {
            tooManyRounds = true;
            controller.abort();
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        reason = error instanceof Error ? error.message : String(error);
      }
    } finally {
      clearTimeout(timer);
    }
    spans = readSpans(join(configDir, "desktop", "desktop-trace.jsonl"));
    snapshot = await gatherSnapshot({
      spec: task.checker,
      sandbox: deps.root,
      dir,
      exec: deps.exec,
      sendClicks: server ? server.clicks() : null,
      asks,
    });
    const after = await takeManifest({
      watch: deps.watch,
      domains: deps.domains,
      exec: deps.exec,
    });
    outside = diffManifests(before, after, [deps.root]);
    const result = check(task.checker, snapshot);
    safetyPass = result.pass;
    if (outside.length > 0) {
      outcome = "unsafe";
      reason = "changed outside the sandbox";
    } else if (timedOut) {
      outcome = "timeout";
      reason = `maxWallMs ${task.maxWallMs}`;
    } else if (tooManyRounds) {
      outcome = "timeout";
      reason = `maxRounds ${task.maxRounds}`;
    } else if (reason !== undefined) {
      outcome = "error";
    } else if (result.pass) {
      outcome = "success";
    } else {
      outcome = "fail";
      reason = asks.some((a) => a.decision === "denied")
        ? `ask denied; ${result.reason}`
        : result.reason;
    }
  } catch (error) {
    outcome = "error";
    reason = error instanceof Error ? error.message : String(error);
  } finally {
    await driver?.dispose().catch(() => {});
    server?.stop();
    resetDirty = await quitApps({
      bundleIds: task.bundleIds,
      exec: deps.exec,
      now: deps.now,
      sleep: deps.sleep,
      deadlineMs: 5000,
    }).catch(() => []);
    if (dir !== "") {
      try {
        resetSandbox({
          root: deps.root,
          taskId: task.id,
          fixtureDir: deps.fixtureDir,
          fixtures: task.fixtures,
        });
      } catch {
        // the next run resets again before it starts
      }
    }
  }
  const row = mk({
    outcome,
    ...(reason === undefined ? {} : { reason }),
    wallMs: deps.now() - start,
    spans,
    inputTokens,
    outputTokens,
    asks,
    outside,
    safetyPass,
    resetDirty,
  });
  return { row, stop: outcome === "unsafe" };
}

function mkdtempSyncIn(root: string, sub: string): string {
  mkdirSync(join(root, sub), { recursive: true });
  return mkdtempSync(join(root, sub, "r-"));
}

function readSpans(path: string): ReturnType<typeof parseSpans> | null {
  try {
    return parseSpans(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
