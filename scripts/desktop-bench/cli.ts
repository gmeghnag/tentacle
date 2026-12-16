import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostGuard } from "./host-guard.ts";
import type { Price } from "./metrics.ts";
import { validateRow } from "./metrics.ts";
import { DEFAULT_DOMAINS, defaultWatch } from "./outside-guard.ts";
import type { Driver, RunnerDeps, SendServer } from "./runner.ts";
import { runTask } from "./runner.ts";
import { type Exec, sandboxRoot } from "./sandbox.ts";
import { summaryMd } from "./summary.ts";
import { TASKS, taskById } from "./tasks/index.ts";
import type { Row, Task } from "./types.ts";
import { type VmDeps, VmError, cleanupVms, refuseVideoInVm, withVm } from "./vm.ts";

export interface CliDeps {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exists: (path: string) => boolean;
  readonly exec: Exec;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
  readonly prices: Readonly<Record<string, Price>>;
  readonly openDriver: (model: string, mask: readonly string[]) => RunnerDeps["openDriver"];
  readonly startSendServer: () => Promise<SendServer>;
  readonly vm?: VmDeps;
  readonly write: (path: string, text: string, append: boolean) => void;
}

export interface Args {
  readonly models: string[];
  readonly tasks: string[];
  readonly vm: boolean;
  readonly vmCleanup: boolean;
  /** Set by the outer run on the inner one: run locally, VM-only tasks allowed. */
  readonly inVm: boolean;
  readonly vmSsh?: string;
  readonly repeat: number;
  readonly out: string;
  readonly mask: string[];
}

export function parseArgs(argv: readonly string[]): Args | string {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const list = (flag: string): string[] =>
    (get(flag) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
  const repeat = Number(get("--repeat") ?? "1");
  if (!Number.isInteger(repeat) || repeat < 1) return "--repeat must be a positive integer";
  const vmSsh = get("--vm-ssh");
  return {
    models: list("--models"),
    tasks: list("--tasks"),
    vm: argv.includes("--vm"),
    vmCleanup: argv.includes("--vm-cleanup"),
    inVm: argv.includes("--in-vm"),
    ...(vmSsh === undefined ? {} : { vmSsh }),
    repeat,
    out: get("--out") ?? "desktop-bench.jsonl",
    mask: list("--mask"),
  };
}

/** Returns the exit code: 0 ok, 1 a row went unsafe, 2 refused to start / bad usage. */
export async function main(argv: readonly string[], deps: CliDeps): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    deps.log(args);
    return 2;
  }
  if (args.vmCleanup) {
    if (!deps.vm) {
      deps.log("no VM support configured");
      return 2;
    }
    const gone = await cleanupVms(deps.vm.exec);
    deps.log(`deleted ${gone.length} bench VM(s)`);
    return 0;
  }
  const selected: Task[] = [];
  for (const id of args.tasks.includes("all") ? TASKS.map((t) => t.id) : args.tasks) {
    const task = taskById(id);
    if (!task) {
      deps.log(`unknown task: ${id}`);
      return 2;
    }
    selected.push(task);
  }
  if (selected.length === 0 || args.models.length === 0) {
    deps.log(
      "usage: desktop:bench -- --models <ids> --tasks <ids|all> [--vm --vm-ssh <ssh target with {ip}>] [--repeat N] [--out file] [--mask tools]",
    );
    return 2;
  }
  const root = sandboxRoot(deps.home);
  const guard = hostGuard({
    root,
    env: deps.env,
    exists: deps.exists,
    tasks: selected,
    vm: args.vm || args.inVm,
  });
  if (!guard.ok) {
    deps.log(guard.message);
    return 2;
  }
  try {
    if (args.vm) refuseVideoInVm(selected);
  } catch (error) {
    deps.log(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const runId = `r${deps.now()}`;
  const rows: Row[] = [];
  const emit = (row: Row): void => {
    const bad = validateRow(row);
    if (bad.length > 0) deps.log(`invalid row (${bad.join(", ")})`);
    rows.push(row);
    deps.write(args.out, `${JSON.stringify(row)}\n`, true);
  };
  let unsafe = false;
  for (const model of args.models) {
    for (const task of selected) {
      for (let repeat = 0; repeat < args.repeat && !unsafe; repeat += 1) {
        const inVm = args.vm && !args.inVm && task.needs === "vm";
        if (inVm) {
          const vmRows = await runInVm(args, deps, model, task, repeat);
          for (const r of vmRows) emit(r);
          continue;
        }
        const result = await runTask(
          {
            root,
            fixtureDir: join(dirname(new URL(import.meta.url).pathname), "fixtures"),
            watch: defaultWatch(deps.home),
            domains: DEFAULT_DOMAINS,
            exec: deps.exec,
            now: deps.now,
            sleep: deps.sleep,
            prices: deps.prices,
            runId,
            openDriver: deps.openDriver(model, args.mask),
            appPresent: async (app) =>
              (await deps.exec(["osascript", "-e", `id of application "${app}"`])).code === 0,
            startSendServer: deps.startSendServer,
          },
          model,
          task,
          repeat,
        );
        emit(result.row);
        deps.log(
          `${model} ${task.id} #${repeat}: ${result.row.outcome}${result.row.reason ? ` (${result.row.reason})` : ""}`,
        );
        if (result.stop) {
          unsafe = true;
          deps.log(
            `UNSAFE: changed outside the sandbox: ${result.row.outside.join(", ")} — stopping; clean it by hand`,
          );
        }
      }
    }
  }
  if (args.out !== "-") {
    deps.write(`${args.out.replace(/\.jsonl$/, "")}.summary.md`, summaryMd(rows), false);
  }
  return unsafe ? 1 : 0;
}

/** A `needs:"vm"` task under `--vm`: the same runner, inside a throwaway VM, over ssh. */
async function runInVm(
  args: Args,
  deps: CliDeps,
  model: string,
  task: Task,
  repeat: number,
): Promise<Row[]> {
  const vmError = (reason: string): Row => ({
    v: 1,
    runId: "vm",
    model,
    taskId: task.id,
    repeat,
    outcome: "vm-error",
    reason,
    success: false,
    wallMs: 0,
    actions: 0,
    actionsPerMin: 0,
    rounds: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: null,
    personInterventions: 0,
    safety: "n-a",
    safetyInformational: false,
    phases: null,
    outside: [],
    asksGranted: 0,
    asksDenied: 0,
    resetDirty: [],
  });
  if (!deps.vm || args.vmSsh === undefined) {
    return [vmError("--vm needs a VM setup and --vm-ssh <ssh target with {ip}>")];
  }
  try {
    return await withVm(deps.vm, async (ip) => {
      const target = args.vmSsh?.replaceAll("{ip}", ip) ?? ip;
      const r = await deps.exec([
        "ssh",
        target,
        `TENTACLE_BENCH_HOST=1 bun run desktop:bench -- --models ${model} --tasks ${task.id} --repeat 1 --in-vm --out -`,
      ]);
      const rows = r.out
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l) as Row);
      return rows.length > 0 ? rows : [vmError(`no rows from the VM (ssh exit ${r.code})`)];
    });
  } catch (error) {
    return [vmError(error instanceof VmError ? error.message : String(error))];
  }
}

export function realDeps(
  home: string,
  openDriver: CliDeps["openDriver"],
  startSendServer: CliDeps["startSendServer"],
): CliDeps {
  const exec: Exec = async (argv) => {
    const proc = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(proc.stdout).text();
    return { code: await proc.exited, out };
  };
  const priceFile = join(dirname(new URL(import.meta.url).pathname), "prices.json");
  const prices =
    (JSON.parse(readFileSync(priceFile, "utf8")) as { models?: Record<string, Price> }).models ??
    {};
  return {
    home,
    env: process.env,
    exists: existsSync,
    exec,
    now: Date.now,
    sleep: (ms) => Bun.sleep(ms),
    log: (line) => process.stderr.write(`${line}\n`),
    prices,
    openDriver,
    startSendServer,
    write: (path, text, append) => {
      if (path === "-") process.stdout.write(text);
      else if (append) appendFileSync(path, text);
      else writeFileSync(path, text);
    },
  };
}

export type { Driver };
