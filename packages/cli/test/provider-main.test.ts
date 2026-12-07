/**
 * A provider name as the main model, through the real `main`
 * (docs/feat/model-providers-s3b.md S3-A): a down server, the screens that
 * start anyway, the starts nobody watches, and `run`'s refusal.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

const unsubscribe = (): void => {};
const stubRuntime = {
  createSession: () => ({ sessionId: null }),
  jobs: { onStart: () => unsubscribe, onExit: () => unsubscribe, onUpdate: () => unsubscribe },
  link: { onLinkStatus: unsubscribe },
  mcpStatus: async () => [],
  dispose: async () => {},
  release: async () => {},
  attachTo: async () => false,
  unflushedExits: () => 0,
  announce: () => {},
};

const saved: Record<string, string | undefined> = {};
let dir = "";

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  if (dir !== "") {
    await rm(dir, { recursive: true, force: true });
  }
});

// `127.0.0.1:1` never answers (AGENTS §9: a port that must stay closed).
const FILE = {
  providers: {
    cloud: {
      baseURL: "http://127.0.0.1:2/v1",
      models: { haiku: { id: "haiku-id" } },
    },
    home: { baseURL: "http://127.0.0.1:1/v1" },
  },
  model: "haiku",
  profiles: { local: { model: "home" } },
};

async function cli(args: readonly string[], file: unknown = FILE) {
  dir = await mkdtemp(join(tmpdir(), "tentacle-provider-main-"));
  const home = join(dir, "home");
  const cfg = join(dir, "cfg");
  await mkdir(home, { recursive: true });
  await mkdir(cfg, { recursive: true });
  await writeFile(join(cfg, "config.jsonc"), JSON.stringify(file));
  for (const key of [
    "TENTACLE_CONFIG_DIR",
    "HOME",
    "TENTACLE_PROVIDER",
    "TENTACLE_MODEL",
    "TENTACLE_PROFILE",
    "TENTACLE_MODEL_BASE_URL",
    "TENTACLE_MODEL_API_KEY",
  ]) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (key.startsWith("TENTACLE_") && key !== "TENTACLE_CONFIG_DIR") {
      Reflect.deleteProperty(process.env, key);
    }
  }
  process.env.TENTACLE_CONFIG_DIR = cfg;
  process.env.HOME = home;
  const started: Record<string, unknown>[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    terminal: { stdin: true, stdout: true },
    startTui: (async (_agent: unknown, options: Record<string, unknown>) => {
      started.push(options);
    }) as never,
    startWorkerRuntime: (async () => stubRuntime as never) as never,
  });
  return { code, started, out: out.join(""), err: err.join("") };
}

describe("a provider name as the main model, server down", () => {
  test("the terminal screen starts and shows the address, never the word home", async () => {
    const result = await cli(["--profile", "local"]);
    expect(result.code).toBe(0);
    expect(result.started.map((o) => o.modelLabel)).toEqual(["127.0.0.1:1"]);
  });

  test("--model home over a cloud main file asks home, not the cloud", async () => {
    const result = await cli(["--model", "home"]);
    expect(result.code).toBe(0);
    expect(result.started.map((o) => o.modelLabel)).toEqual(["127.0.0.1:1"]);
  });

  test("a prompt run (-p style) stops with one line and exit 1", async () => {
    const result = await cli(["--profile", "local", "say hi"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("home (127.0.0.1:1) does not answer");
  });

  test("`run` on a profile whose model has no id stops with one line and exit 1 (nothing is created)", async () => {
    // Mutation: `mode === "run"` out of the check at `main.ts` → the run goes on
    // to create a workload for a session with no model.
    const result = await cli(["run", "--image", "img", "--profile", "local"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("home (127.0.0.1:1) does not answer");
  });

  test("run refuses a provider name like an alias: exit 2 and why", async () => {
    const result = await cli(["run", "--image", "img", "--model", "home"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("--model home is a provider name, and run cannot record one");
  });

  test("TENTACLE_MODEL=home is refused for run too", async () => {
    dir = "";
    // Save BEFORE setting, or the afterEach restores "home" into the worker.
    if (!("TENTACLE_MODEL" in saved)) saved.TENTACLE_MODEL = process.env.TENTACLE_MODEL;
    process.env.TENTACLE_MODEL = "home";
    const result = await cliKeepingEnv(["run", "--image", "img"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("TENTACLE_MODEL=home is a provider name");
  });
});

/** Like `cli`, but the test already set `TENTACLE_MODEL`. */
async function cliKeepingEnv(args: readonly string[]) {
  const before = process.env.TENTACLE_MODEL;
  dir = await mkdtemp(join(tmpdir(), "tentacle-provider-main-"));
  const cfg = join(dir, "cfg");
  await mkdir(cfg, { recursive: true });
  await writeFile(join(cfg, "config.jsonc"), JSON.stringify(FILE));
  for (const key of ["TENTACLE_CONFIG_DIR", "TENTACLE_MODEL"]) {
    if (!(key in saved)) saved[key] = process.env[key];
  }
  for (const key of ["TENTACLE_PROVIDER", "TENTACLE_MODEL_BASE_URL", "TENTACLE_PROFILE"]) {
    if (!(key in saved)) saved[key] = process.env[key];
    Reflect.deleteProperty(process.env, key);
  }
  process.env.TENTACLE_CONFIG_DIR = cfg;
  process.env.TENTACLE_MODEL = before;
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: () => {},
    err: (t) => err.push(t),
    terminal: { stdin: true, stdout: true },
    startWorkerRuntime: (async () => stubRuntime as never) as never,
  });
  return { code, err: err.join("") };
}
