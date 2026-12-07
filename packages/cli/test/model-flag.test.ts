/**
 * `--model <entry>` on the CLI (docs/feat/model-switch.md D6, T6): the local
 * TUI starts on the entry; `run` / `attach` / `serve` refuse it, since their
 * records re-apply a model ID on the main endpoint. The real `main`, a scratch
 * config dir, a faked TUI and worker.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

const unsubscribe = (): void => {};

/** Just enough `LocalRuntime` for the TUI's mount and teardown. */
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

/** The old file shape, and the new one (docs/feat/model-providers.md). */
const OLD_FILE: unknown = {
  model: { baseURL: "http://127.0.0.1:1/v1", model: "main-id", contextWindow: 111000 },
  models: { haiku: { model: "haiku-id", contextWindow: 22000 } },
};
const NEW_FILE: unknown = {
  providers: {
    home: { baseURL: "http://127.0.0.1:1/v1", models: { qwen: { id: "main-id" } } },
    cloud: {
      baseURL: "http://127.0.0.1:2/v1",
      models: { haiku: { id: "haiku-id", contextWindow: 22000 } },
    },
  },
  model: "qwen",
};

async function cli(args: readonly string[], file: unknown = OLD_FILE) {
  dir = await mkdtemp(join(tmpdir(), "tentacle-model-flag-"));
  const home = join(dir, "home");
  const cfg = join(dir, "cfg");
  await mkdir(home, { recursive: true });
  await mkdir(cfg, { recursive: true });
  await writeFile(join(cfg, "config.jsonc"), JSON.stringify(file));
  // The model variables too: another test file in the same process may leave
  // one set, and the loader then (rightly) stops showing the alias.
  for (const key of [
    "TENTACLE_CONFIG_DIR",
    "HOME",
    "TENTACLE_PROVIDER",
    "TENTACLE_MODEL_BASE_URL",
    "TENTACLE_MODEL_API_KEY",
    "TENTACLE_CONTEXT_WINDOW",
    "TENTACLE_MAX_TOKENS",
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

describe("--model <entry>", () => {
  test("the local TUI starts on the entry's id and window", async () => {
    const result = await cli(["--model", "haiku"]);
    expect(result.code).toBe(0);
    expect(result.started.map((o) => [o.model, o.contextWindow])).toEqual([["haiku-id", 22000]]);
  });

  test("a model id still works as before", async () => {
    const result = await cli(["--model", "other-id"]);
    expect(result.started.map((o) => [o.model, o.contextWindow])).toEqual([["other-id", 111000]]);
  });

  for (const args of [
    ["run", "--image", "img", "--model", "haiku"],
    ["attach", "name", "--model", "haiku"],
    // Unreadable TLS files: were the refusal gone, `serve` would still not listen.
    ["daemon", "--tls-cert", "/nonexistent", "--tls-key", "/nonexistent", "--model", "haiku"],
  ]) {
    test(`${args[0]} refuses an entry name: exit 2 and why`, async () => {
      const result = await cli(args);
      expect(result.err).toContain("--model haiku is a models entry");
      expect(result.err).toContain("pass a model id or --profile");
      expect(result.code).toBe(2);
    });
  }

  test("new shape: the screen shows the alias, the run uses the server id", async () => {
    const start = await cli([], NEW_FILE);
    expect(start.started.map((o) => [o.model, o.modelLabel])).toEqual([["main-id", "qwen"]]);
    const flag = await cli(["--model", "haiku"], NEW_FILE);
    expect(flag.started.map((o) => [o.model, o.modelLabel, o.contextWindow])).toEqual([
      ["haiku-id", "haiku", 22000],
    ]);
    // A raw server id is not the alias: the label must not say it is.
    const id = await cli(["--model", "other-id"], NEW_FILE);
    expect(id.started.map((o) => [o.model, o.modelLabel])).toEqual([["other-id", "other-id"]]);
  });

  test("new shape: a provider name is that provider's own model (the server says which)", async () => {
    // The server is down here: the screen starts and shows its address (S3-A).
    const result = await cli(["--model", "cloud"], NEW_FILE);
    expect(result.code).toBe(0);
    expect(result.started.map((o) => [o.model, o.modelLabel])).toEqual([["", "127.0.0.1:2"]]);
  });

  for (const args of [
    ["run", "--image", "img", "--model", "haiku"],
    ["attach", "name", "--model", "haiku"],
  ]) {
    test(`new shape: ${args[0]} refuses an alias and says to use a profile`, async () => {
      const result = await cli(args, NEW_FILE);
      expect(result.err).toContain("--model haiku is a model alias");
      expect(result.err).toContain("pass --profile");
      expect(result.code).toBe(2);
    });
  }

  test("new shape: a host daemon takes an alias", async () => {
    // It gets past the alias check and stops later, on the unreadable TLS files.
    const started = cli(
      ["daemon", "--tls-cert", "/nonexistent", "--tls-key", "/nonexistent", "--model", "haiku"],
      NEW_FILE,
    );
    await expect(started).rejects.toThrow("/nonexistent");
  });

  test("the old-format notice never reaches a `-p` run", async () => {
    const result = await cli(["-p", "hi"]);
    expect(result.out + result.err).not.toContain("old format");
  });

  test("new shape: TENTACLE_MODEL=<alias> is refused by `run` too", async () => {
    saved.TENTACLE_MODEL = process.env.TENTACLE_MODEL;
    process.env.TENTACLE_MODEL = "haiku";
    const result = await cli(["run", "--image", "img"], NEW_FILE);
    expect(result.err).toContain("TENTACLE_MODEL=haiku is a model alias");
    expect(result.code).toBe(2);
  });

  test("--help says an entry name works", async () => {
    const result = await cli(["--help"]);
    expect(result.out).toContain("--model <id|entry>");
    expect(/a `models` entry\s+name wins/.test(result.out)).toBe(true);
  });
});
