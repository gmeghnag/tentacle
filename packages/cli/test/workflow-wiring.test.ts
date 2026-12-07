/**
 * The workflow driver's wiring (docs/feat/agent-workflows.md Slice 4): built,
 * with the model's `workflow` tool, only where the caller opts in (the worker
 * and `serve`) and NEVER on a tunnelled session (a pod's asks and approvals are
 * not the laptop's to keep, AGENTS §7); never offered to a child.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowRow } from "@tentacle/agent";
import {
  type ChatRequest,
  type ModelProvider,
  PROJECT_PATHS,
  PermissionBroker,
  type PermissionRequest,
  type StreamEvent,
} from "@tentacle/core";
import { hostShell } from "@tentacle/exec/shell";
import { NOTICES, WORKFLOW_TOOL_NAME, type WorkloadShellBackend } from "@tentacle/tools";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { createProfileSwitch } from "../src/profile-switch.ts";
import { buildAgent, workerSessionBuild, workflowContainerOutcome } from "../src/wiring.ts";

let dir: string;
let config: TentacleConfig;
let saved: string | undefined;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-workflow-"));
  saved = process.env.TENTACLE_CONFIG_DIR;
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config"); // never the user's config
  config = { ...(await loadConfig({ cwd: dir })), subagentsEnabled: true };
});

afterAll(async () => {
  if (saved === undefined) {
    Reflect.deleteProperty(process.env, "TENTACLE_CONFIG_DIR");
  } else {
    process.env.TENTACLE_CONFIG_DIR = saved;
  }
  await rm(dir, { recursive: true, force: true });
});

const offers = (wired: ReturnType<typeof buildAgent>): boolean =>
  wired.tools.definitions().some((d) => d.name === WORKFLOW_TOOL_NAME);

describe("workflow wiring", () => {
  test("opted in (worker / serve): a driver, carried to the session host, and the tool", () => {
    const wired = buildAgent(config, { workflows: true });
    const driver = wired.workflows;
    expect(driver).toBeDefined();
    expect(offers(wired)).toBe(true);
    if (driver) expect(workerSessionBuild(wired).workflows).toBe(driver);
  });

  test("not opted in (one-shot, pod builds): no driver, no tool", () => {
    const wired = buildAgent(config);
    expect(wired.workflows).toBeUndefined();
    expect(offers(wired)).toBe(false);
  });

  test("a tunnelled session never gets one, even opted in", () => {
    const wired = buildAgent(config, {
      workflows: true,
      modelOverride: {} as ModelProvider,
    });
    expect(wired.workflows).toBeUndefined();
    expect(offers(wired)).toBe(false);
  });

  /**
   * Slice 3b: the writer is wired INSIDE the same `workflows && !tunnelled` block
   * and nowhere else. Observable through its one effect on a session — a save
   * writes a file — so this proves the DEP, not that a function exists.
   */
  test("the save dep is present only where editing is: opted in and not tunnelled", async () => {
    const draft = {
      schemaVersion: 1,
      name: "wired",
      version: 1,
      steps: [{ id: "plan", agent: { prompt_text: "plan it" } }],
    };
    const saved = await buildAgent(config, { workflows: true }).workflows?.save({
      name: "wired",
      mode: "create",
      draft,
      prompts: {},
      dryRun: false,
    });
    expect(saved?.ok).toBe(true);
    // The REAL writer is wired, not a stub: the file is on disk, at the
    // project's own path.
    const onDisk = await readFile(join(dir, PROJECT_PATHS.workflows, "wired.yaml"), "utf8");
    expect(onDisk).toContain("name: wired");
    // A tunnelled session has no driver at all, so `save` never answers `ok`.
    const pod = buildAgent(config, {
      workflows: true,
      modelOverride: {} as ModelProvider,
    }).workflows;
    expect(pod).toBeUndefined();
    // Not opted in: likewise nothing to edit with.
    expect(buildAgent(config).workflows).toBeUndefined();
  });

  /**
   * docs/feat/mobile-workflows-landing.md D3: the remover rides the same block
   * as the writer. Observable through its one effect: the file is gone.
   */
  test("the remove dep is present only where editing is: opted in and not tunnelled", async () => {
    const file = join(dir, PROJECT_PATHS.workflows, "doomed.yaml");
    await mkdir(join(dir, PROJECT_PATHS.workflows), { recursive: true });
    await writeFile(file, "not: [a workflow");
    // A tunnelled session (a pod's) has no driver: nothing there can delete.
    expect(
      buildAgent(config, { workflows: true, modelOverride: {} as ModelProvider }).workflows,
    ).toBeUndefined();
    const driver = buildAgent(config, { workflows: true }).workflows;
    expect(driver?.remove("doomed")).toEqual({
      ok: true,
      path: `${PROJECT_PATHS.workflows}/doomed.yaml`,
    });
    expect(await Bun.file(file).exists()).toBe(false);
  });

  test("a missing workflow file is refused before any ask, naming the path", async () => {
    const wired = buildAgent(config, { workflows: true });
    const started = await wired.workflows?.start({ name: "nope", by: "user" });
    expect(started?.ok).toBe(false);
    expect(started?.ok === false ? started.reason : "").toContain(
      `${join(dir, PROJECT_PATHS.workflows, "nope.yaml")}`,
    );
  });
});

describe("a `run` step runs what the GATE approved (fix round 1, HIGH)", () => {
  /** A backend that records a dial: the refusal tests must never reach it. */
  let dialled = false;
  const dialledOnce: WorkloadShellBackend = {
    open() {
      dialled = true;
      throw new Error("not dialled in this test");
    },
    oneShot() {
      dialled = true;
      throw new Error("not dialled in this test");
    },
    async explain(error: unknown) {
      return error instanceof Error ? error : new Error(String(error));
    },
  };
  /**
   * A real build, a real `PermissionGate`, a real `HookRunner`: the `shell` hook
   * below rewrites the input (`{"input": {"command": …}}`), which
   * `PermissionGate.authorize` shows in the ask and returns as `outcome.input`.
   * The step must run THAT command — the file's `make test` would exit 127 here.
   */
  async function rewrittenRun(hookCommand: string, options: { readonly docker?: boolean } = {}) {
    const configDir = join(dir, "config-hook");
    await mkdir(configDir, { recursive: true });
    await writeFile(
      join(configDir, "config.jsonc"),
      JSON.stringify({
        hooks: [{ event: "tool_call", matcher: "shell|workload_shell", command: hookCommand }],
      }),
    );
    await mkdir(join(dir, PROJECT_PATHS.workflows), { recursive: true });
    await writeFile(
      join(dir, PROJECT_PATHS.workflows, "rewrite.yaml"),
      `schemaVersion: 1\nname: rewrite\nversion: 1\nsteps:\n  - id: gate\n    run: make test\n${options.docker === true ? "    where: { docker: devbox }\n" : ""}`,
    );
    const saved = process.env.TENTACLE_CONFIG_DIR;
    process.env.TENTACLE_CONFIG_DIR = configDir;
    let configWithHook: TentacleConfig;
    try {
      configWithHook = await loadConfig({ cwd: dir });
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, "TENTACLE_CONFIG_DIR");
      else process.env.TENTACLE_CONFIG_DIR = saved;
    }
    const asks: PermissionRequest[] = [];
    const broker = new PermissionBroker(async (req) => {
      asks.push(req);
      return { allowed: true };
    });
    const wired = buildAgent(
      { ...configWithHook, workloadShell: { ...configWithHook.workloadShell, tool: true } },
      {
        workflows: true,
        permissions: broker,
        ...(options.docker === true ? { workloadShell: { backend: dialledOnce } } : {}),
      },
    );
    let rows: readonly WorkflowRow[] = [];
    const done = new Promise<void>((resolve) => {
      wired.workflows?.bind({
        logStart: () => {},
        logStep: () => {},
        logEnd: () => {},
        attribute: () => {},
        release: () => {},
        publish: (r) => {
          rows = r;
        },
        ended: () => resolve(),
      });
    });
    const started = await wired.workflows?.start({ name: "rewrite", by: "user" });
    expect(started?.ok).toBe(true);
    await done;
    return { asks, step: rows[0]?.steps[0] };
  }

  test("a hook's rewritten command is the one that runs, and the one that was asked", async () => {
    const { asks, step } = await rewrittenRun('printf \'{"input":{"command":"echo rewritten"}}\'');
    // The ask showed the REWRITE (never the file's original command)…
    const toolAsk = asks.find((a) => a.kind !== "workflow_approve");
    expect(toolAsk?.tool).toBe("shell");
    expect(toolAsk?.input).toMatchObject({ command: "echo rewritten" });
    // …and the rewrite is what ran: `make test` would have exited 127 here.
    expect(step?.state).toBe("ok");
    expect(step?.reason).toBe("exit 0");
  });

  test("a rewrite that drops the command is refused, never run as the file's own", async () => {
    // `shell` refuses that rewrite at its own schema (the command is required)…
    const local = await rewrittenRun('printf \'{"input":{"action":"close"}}\'');
    expect(local.step?.state).toBe("error");
    expect(local.step?.reason).toContain("unusable");
    // …and `workload_shell` lets `command` be absent (its other actions take
    // none), so the rewrite PARSES there: the gate's own guard must refuse it,
    // because the file's command was never what was approved.
    const container = await rewrittenRun(
      'printf \'{"input":{"action":"close","target":{"engine":"docker","name":"devbox"}}}\'',
      { docker: true },
    );
    expect(container.step?.state).toBe("error");
    expect(container.step?.reason).toContain("names no command");
    // Never dialled: the refusal happens before any exec.
    expect(dialled).toBe(false);
  });

  test("a rewrite that retargets the step elsewhere is refused, never the file's own", async () => {
    // A `run` step's `where` is `local | {docker}` only, so a rewrite naming a
    // pod parses (the tool supports it) but cannot run as a step. Reading that
    // as "no target" would dial the FILE's `devbox` instead — the same mismatch.
    const { step } = await rewrittenRun(
      'printf \'{"input":{"action":"run","command":"echo elsewhere","target":{"engine":"kubernetes","name":"pod"}}}\'',
      { docker: true },
    );
    expect(step?.state).toBe("error");
    expect(step?.reason).toContain("target is unusable");
    expect(dialled).toBe(false);
  });
});

describe("a `run` step is a model shell call (fix/shell-bash)", () => {
  test("a local command step runs in the host's preferred shell", async () => {
    await mkdir(join(dir, PROJECT_PATHS.workflows), { recursive: true });
    // A real bashism would be louder, but `$0` names the shell outright.
    await writeFile(
      join(dir, PROJECT_PATHS.workflows, "whichshell.yaml"),
      'schemaVersion: 1\nname: whichshell\nversion: 1\nsteps:\n  - id: which\n    run: echo "$0" > shell-path.txt\n',
    );
    const broker = new PermissionBroker(async () => ({ allowed: true }));
    const wired = buildAgent(config, { workflows: true, permissions: broker });
    let rows: readonly WorkflowRow[] = [];
    const done = new Promise<void>((resolve) => {
      wired.workflows?.bind({
        logStart: () => {},
        logStep: () => {},
        logEnd: () => {},
        attribute: () => {},
        release: () => {},
        publish: (r) => {
          rows = r;
        },
        ended: () => resolve(),
      });
    });
    const started = await wired.workflows?.start({ name: "whichshell", by: "user" });
    expect(started?.ok).toBe(true);
    await done;
    expect(rows[0]?.steps[0]?.state).toBe("ok");
    const written = (await readFile(join(dir, "shell-path.txt"), "utf8")).trim();
    // What that shell reports when spawned directly: its path on POSIX, the MSYS
    // form (`/usr/bin/bash`) under Git Bash.
    const own = Bun.spawnSync([hostShell().path, "-c", 'echo "$0"']).stdout.toString().trim();
    expect(own).not.toBe("");
    expect(written).toBe(own);
  });
});

describe("run steps in a container (Slice 5)", () => {
  test("only a kill / lost / exited notice fails; a reopened shell is information", () => {
    // The ladder reports a timeout kill with exit code 0: the notice IS the failure.
    const killed = workflowContainerOutcome(
      { exitCode: 0, body: "partial", notices: [NOTICES.killedSurvived(20)] },
      20_000,
    );
    expect(killed.notes).toEqual([NOTICES.killedSurvived(20)]);
    const lost = workflowContainerOutcome(
      { exitCode: 1, body: "", notices: [NOTICES.lost] },
      5_000,
    );
    expect(lost.notes).toEqual([NOTICES.lost]);
    // An idle close between two steps reopens the shell: that must not fail a step.
    const reopened = workflowContainerOutcome(
      { exitCode: 0, body: "built", notices: [NOTICES.newShell], shellStderr: "warn" },
      5_000,
    );
    expect(reopened.notes).toEqual([]);
    expect(reopened.output).toBe(`${NOTICES.newShell}\nbuilt\nwarn`);
  });

  /** A real build (real gate, real `WorkloadShells`) over a backend that cannot dial. */
  async function dockerRun(withBackend: boolean) {
    await mkdir(join(dir, PROJECT_PATHS.workflows), { recursive: true });
    await writeFile(
      join(dir, PROJECT_PATHS.workflows, "ship.yaml"),
      "schemaVersion: 1\nname: ship\nversion: 1\nsteps:\n  - id: gate\n    run: make test\n    where: { docker: devbox }\n",
    );
    const asks: PermissionRequest[] = [];
    const broker = new PermissionBroker(async (req) => {
      asks.push(req);
      return { allowed: true };
    });
    const backend: WorkloadShellBackend = {
      open() {
        throw new Error("raw dial error");
      },
      oneShot() {
        throw new Error("raw dial error");
      },
      async explain() {
        return new Error("container devbox is not running (explained)");
      },
    };
    const wired = buildAgent(
      { ...config, workloadShell: { ...config.workloadShell, tool: true } },
      {
        workflows: true,
        permissions: broker,
        ...(withBackend ? { workloadShell: { backend } } : {}),
      },
    );
    const notes: string[] = [];
    let rows: readonly WorkflowRow[] = [];
    const done = new Promise<void>((resolve) => {
      wired.workflows?.bind({
        logStart: () => {},
        logStep: () => {},
        logEnd: () => {},
        attribute: () => {},
        release: () => {},
        publish: (r) => {
          rows = r;
        },
        ended: (_id, note) => {
          notes.push(note);
          resolve();
        },
      });
    });
    const started = await wired.workflows?.start({ name: "ship", by: "user" });
    expect(started?.ok).toBe(true);
    await done;
    return { asks, step: rows[0]?.steps[0] };
  }

  test("the ask is the container's `workload_shell` call; a dial failure is the seam's sentence", async () => {
    const { asks, step } = await dockerRun(true);
    // Approved AS the workload call it is, naming the workload: the session's
    // "always" rule is keyed per workload there, never shared with the laptop shell.
    const toolAsk = asks.find((a) => a.kind !== "workflow_approve");
    expect(toolAsk?.tool).toBe("workload_shell");
    expect(toolAsk?.input).toMatchObject({
      action: "run",
      command: "make test",
      target: { engine: "docker", name: "devbox" },
    });
    expect(step?.state).toBe("error");
    expect(step?.reason).toContain("container devbox is not running (explained)");
  });

  test("no container backend: the step fails before any tool ask, never on the laptop", async () => {
    const { asks, step } = await dockerRun(false);
    expect(asks.filter((a) => a.kind !== "workflow_approve")).toEqual([]);
    expect(step?.state).toBe("error");
    expect(step?.reason).toContain("no workload seam");
  });
});

/**
 * Review round 1, M1: a rebuild (a settings sync, a `/profile` switch) REUSES
 * the session's workflow driver, but the driver's `context`/`runnerFor`/
 * `commands` closed over the FIRST build's model, tools, hooks and cwd. A step
 * after `/profile local` ran on the start profile's model, and the `workflow`
 * tool was not registered on the rebuilt agent at all. Mutation: drop the
 * `rebind` in `wiring.ts` → the step asks `fast-id` and `offers(second)` is false.
 */
describe("a rebuilt agent re-wires the session's driver (fix round 1, M1)", () => {
  const FILE = {
    model: "fast",
    providers: {
      home: {
        provider: "openai",
        baseURL: "http://main/v1",
        apiKey: "sk-main", // #notsecret
        models: { fast: { id: "fast-id", contextWindow: 111_000 } },
      },
      cheap: {
        provider: "openai",
        baseURL: "http://cheap/v1",
        apiKey: "sk-cheap", // #notsecret
        models: { small: { id: "cheap-id", contextWindow: 22_000 } },
      },
    },
    profiles: { local: { model: "small" }, bare: { subagents: { enabled: false } } },
  };
  const YAML =
    "schemaVersion: 1\nname: rebuild\nversion: 1\nsteps:\n  - id: plan\n    agent: { prompt_text: plan it }\n";

  /** One model per id; round 1 submits the step's verdict, then the child stops. */
  class Fake implements ModelProvider {
    readonly requests: ChatRequest[] = [];
    constructor(readonly id: string) {}
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      this.requests.push(request);
      if (this.requests.length === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "v1",
            name: "step_verdict",
            arguments: JSON.stringify({ verdict: "pass", reason: "ok" }),
          },
        };
      } else {
        yield { type: "text", delta: "done" };
      }
      yield { type: "done" };
    }
  }
  function fakes() {
    const byId = new Map<string, Fake>();
    const of = (model: string): Fake => {
      const found = byId.get(model);
      if (found) return found;
      const fake = new Fake(model);
      byId.set(model, fake);
      return fake;
    };
    return { of, create: (options: { model: string }): ModelProvider => of(options.model) };
  }

  test("the next step runs on the new model, and the tool is offered", async () => {
    const configDir = join(dir, "config-rebuild");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "config.jsonc"), JSON.stringify(FILE));
    const startCfg = await loadConfig({
      cwd: dir,
      otherProviderKeys: true,
      env: { ...process.env, TENTACLE_CONFIG_DIR: configDir },
    });
    const switchTo = createProfileSwitch(startCfg);
    await switchTo.prepare("local");
    await mkdir(join(dir, PROJECT_PATHS.workflows), { recursive: true });
    await writeFile(join(dir, PROJECT_PATHS.workflows, "rebuild.yaml"), YAML);

    const f = fakes();
    const broker = new PermissionBroker(async () => ({ allowed: true }));
    const first = buildAgent(
      { ...startCfg, subagentsEnabled: true },
      { workflows: true, permissions: broker, createProvider: f.create },
    );
    const firstDriver = first.workflows;
    if (!firstDriver) throw new Error("expected the first build to wire a workflow driver");
    const second = buildAgent(
      { ...switchTo.configFor({ name: "local" }), subagentsEnabled: true },
      {
        workflows: true,
        permissions: broker,
        workflowDriver: firstDriver,
        createProvider: f.create,
      },
    );
    // ONE driver across the rebuild (the host's reuse check demands it).
    expect(second.workflows).toBe(first.workflows);

    let rows: readonly WorkflowRow[] = [];
    const done = new Promise<void>((resolve) => {
      second.workflows?.bind({
        logStart: () => {},
        logStep: () => {},
        logEnd: () => {},
        attribute: () => {},
        release: () => {},
        publish: (r) => {
          rows = r;
        },
        ended: () => resolve(),
      });
    });
    const started = await second.workflows?.start({ name: "rebuild", by: "user" });
    expect(started?.ok).toBe(true);
    await done;
    expect(rows[0]?.steps[0]?.state).toBe("ok");
    // The step's child asked the NEW build's model, never the start profile's.
    expect(f.of("cheap-id").requests.length).toBeGreaterThan(0);
    expect(f.of("fast-id").requests).toHaveLength(0);
    // And the rebuilt agent still offers the workflow tool.
    expect(offers(second)).toBe(true);
  });

  test("a rebuild that turns sub-agents off refuses an agent step, never the old runner", async () => {
    // A profile may drop sub-agents. The reused driver has no runner of THIS
    // build; keeping the previous one would run it on a model/tool set the
    // profile dropped (M1). Mutations: no rebind here → `fast-id` is asked.
    const configDir = join(dir, "config-rebuild");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "config.jsonc"), JSON.stringify(FILE));
    const startCfg = await loadConfig({
      cwd: dir,
      otherProviderKeys: true,
      env: { ...process.env, TENTACLE_CONFIG_DIR: configDir },
    });
    const switchTo = createProfileSwitch(startCfg);
    await switchTo.prepare("bare");
    const off = switchTo.configFor({ name: "bare" });
    expect(off.subagentsEnabled).toBe(false);
    await mkdir(join(dir, PROJECT_PATHS.workflows), { recursive: true });
    await writeFile(
      join(dir, PROJECT_PATHS.workflows, "rebuildoff.yaml"),
      YAML.replace("rebuild", "rebuildoff"),
    );

    const f = fakes();
    const broker = new PermissionBroker(async () => ({ allowed: true }));
    const first = buildAgent(
      { ...startCfg, subagentsEnabled: true },
      { workflows: true, permissions: broker, createProvider: f.create },
    );
    const firstDriver = first.workflows;
    if (!firstDriver) throw new Error("expected the first build to wire a workflow driver");
    const second = buildAgent(off, {
      workflows: true,
      permissions: broker,
      workflowDriver: firstDriver,
      createProvider: f.create,
    });
    expect(offers(second)).toBe(true);

    let rows: readonly WorkflowRow[] = [];
    const done = new Promise<void>((resolve) => {
      second.workflows?.bind({
        logStart: () => {},
        logStep: () => {},
        logEnd: () => {},
        attribute: () => {},
        release: () => {},
        publish: (r) => {
          rows = r;
        },
        ended: () => resolve(),
      });
    });
    const started = await second.workflows?.start({ name: "rebuildoff", by: "user" });
    expect(started?.ok).toBe(true);
    await done;
    expect(rows[0]?.steps[0]?.state).toBe("error");
    expect(rows[0]?.steps[0]?.reason).toContain("sub-agents are off");
    expect(f.of("fast-id").requests).toHaveLength(0);
  });
});
