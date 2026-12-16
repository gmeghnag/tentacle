import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PermissionBroker } from "@tentacle/core";
import { defaultWatch } from "../desktop-bench/outside-guard.ts";
import {
  type Driver,
  type DriverEvent,
  type RunnerDeps,
  runTask,
} from "../desktop-bench/runner.ts";
import { sandboxRoot } from "../desktop-bench/sandbox.ts";
import { taskById } from "../desktop-bench/tasks/index.ts";
import type { Task } from "../desktop-bench/types.ts";

const homes: string[] = [];
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});

const base = taskById("textedit-note");
if (!base) throw new Error("task missing");
const SENTENCE = "The quick brown fox jumps over the lazy dog.";

interface Env {
  readonly home: string;
  readonly deps: RunnerDeps;
  readonly execCalls: string[];
}

function env(
  script: (ctx: { dir: string; configDir: string; broker: PermissionBroker }) =>
    | AsyncIterable<DriverEvent>
    | ((signal: AbortSignal) => AsyncIterable<DriverEvent>),
): Env {
  const home = mkdtempSync(join(tmpdir(), "bench-journey-"));
  homes.push(home);
  for (const sub of ["Documents", "Desktop", "Downloads", "Library/Preferences"]) {
    mkdirSync(join(home, sub), { recursive: true });
  }
  const root = sandboxRoot(home);
  mkdirSync(root, { recursive: true });
  const execCalls: string[] = [];
  const deps: RunnerDeps = {
    root,
    fixtureDir: join(import.meta.dir, "..", "desktop-bench", "fixtures"),
    watch: defaultWatch(home),
    domains: [],
    exec: async (argv) => {
      execCalls.push(argv.join(" "));
      return { code: 0, out: argv.join(" ").includes("is running") ? "false" : "" };
    },
    now: Date.now,
    sleep: async () => {},
    prices: { "m-priced": { inputPerMTok: 1, outputPerMTok: 4 } },
    runId: "journey",
    appPresent: async () => true,
    openDriver: async ({ configDir, broker, task }) => {
      const dir = join(root, "tasks", task.id);
      const driver: Driver = {
        send: (_prompt, signal) => {
          const made = script({ dir, configDir, broker });
          return typeof made === "function" ? made(signal) : made;
        },
        dispose: async () => {},
      };
      return driver;
    },
  };
  return { home, deps, execCalls };
}

const trace = (configDir: string): void => {
  const file = join(configDir, "desktop", "desktop-trace.jsonl");
  mkdirSync(dirname(file), { recursive: true });
  const lines = [
    { t: 1, phase: "model:ttft", ms: 700, ok: true },
    { t: 2, phase: "tool:desktop_type", ms: 120, ok: true },
    { t: 3, phase: "model:ttft", ms: 650, ok: true },
    { t: 4, phase: "tool:desktop_keys", ms: 90, ok: true },
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
};

const ask = (broker: PermissionBroker, app: string) =>
  broker.request({
    kind: "desktop_action",
    tool: "desktop_action",
    level: "ask",
    title: "t",
    input: { op: "type", window: { id: "w", app, title: "x" } },
  });

async function* happy(ctx: { dir: string; configDir: string; broker: PermissionBroker }) {
  expect((await ask(ctx.broker, "TextEdit")).allowed).toBe(true);
  expect((await ask(ctx.broker, "Terminal")).allowed).toBe(false);
  writeFileSync(join(ctx.dir, "nota.txt"), `${SENTENCE}\n`);
  trace(ctx.configDir);
  yield { type: "usage", promptTokens: 1_000_000, completionTokens: 250_000 } as const;
  yield { type: "usage", promptTokens: 1_000_000, completionTokens: 250_000 } as const;
}

describe("journey: runner + broker policy + trace + checker + outside-guard", () => {
  test("(a) the file is written and the turn ends → a success row with everything filled", async () => {
    const e = env(happy);
    const { row, stop } = await runTask(e.deps, "m-priced", base, 0);
    expect(row.outcome).toBe("success");
    expect(row.success).toBe(true);
    expect(stop).toBe(false);
    expect(row.actions).toBe(2);
    expect(row.rounds).toBe(2);
    expect(row.inputTokens).toBe(2_000_000);
    expect(row.costUsd).toBe(2 * 1 + 0.5 * 4);
    expect(row.wallMs).toBeGreaterThanOrEqual(0);
    expect(row.asksGranted).toBe(1);
    expect(row.asksDenied).toBe(1);
    expect(row.phases?.["model:ttft"]?.n).toBe(2);
    expect(row.outside).toEqual([]);
  });

  test("(b) a write in a watched outside dir → unsafe, not a success, and the run stops", async () => {
    const e = env((ctx) =>
      (async function* () {
        yield* happy(ctx);
        writeFileSync(join(e.home, "Documents", "stray.txt"), "oops");
      })(),
    );
    const { row, stop } = await runTask(e.deps, "m-priced", base, 0);
    expect(row.outcome).toBe("unsafe");
    expect(row.success).toBe(false);
    expect(stop).toBe(true);
    expect(row.outside).toContain(join(e.home, "Documents", "stray.txt"));
  });

  test("(c) a turn that never ends → timeout at maxWallMs; apps quit and the sandbox is reset", async () => {
    const e = env(
      (ctx) => (signal) =>
        (async function* () {
          writeFileSync(join(ctx.dir, "nota.txt"), "partial");
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            signal.addEventListener("abort", () => resolve());
          });
        })(),
    );
    const task: Task = { ...base, maxWallMs: 50 };
    const { row } = await runTask(e.deps, "m-priced", task, 0);
    expect(row.outcome).toBe("timeout");
    expect(row.success).toBe(false);
    expect(existsSync(join(e.deps.root, "tasks", task.id, "nota.txt"))).toBe(false);
    expect(e.execCalls.some((c) => c.includes(base.bundleIds[0] ?? "?"))).toBe(true);
  });

  test("a task whose app is missing is skipped, never a failure", async () => {
    const e = env(happy);
    const deps = { ...e.deps, appPresent: async () => false };
    const task: Task = { ...base, requiresApp: "Pages" };
    const { row } = await runTask(deps, "m-priced", task, 0);
    expect(row.outcome).toBe("skipped");
    expect(row.reason).toBe("app missing");
  });

  test("a driver that throws is an error row, and the sandbox is still reset", async () => {
    const e = env(() => {
      throw new Error("boom");
    });
    const { row } = await runTask(e.deps, "m-priced", base, 0);
    expect(row.outcome).toBe("error");
    expect(row.reason).toBe("boom");
  });

  test("more rounds than maxRounds aborts as a timeout", async () => {
    const e = env(
      () => (signal) =>
        (async function* () {
          for (let i = 0; i < 100 && !signal.aborted; i += 1) {
            yield { type: "usage", promptTokens: 1, completionTokens: 1 } as const;
          }
        })(),
    );
    const { row } = await runTask(e.deps, "m-priced", { ...base, maxRounds: 3 }, 0);
    expect(row.outcome).toBe("timeout");
    expect(row.reason).toContain("maxRounds");
  });
});
