import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME } from "../src/defaults.ts";
import { loadConfig } from "../src/load.ts";

// Preparing a profile from the START-TIME copy (docs/feat/model-providers-s4.md
// S4-OD2): no file read, no key command, start `${VAR}` values only. Each rule
// names the mutation that must turn it red (AGENTS §9).

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-start-copy-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const env = (extra: Record<string, string | undefined> = {}) => ({
  HOME: dir,
  TENTACLE_NO_SKILLS: "1",
  HOME_PORT_KEY: "sk-start",
  ...extra,
});

const file = (extra: Record<string, unknown> = {}) => ({
  providers: {
    home: {
      baseURL: "http://127.0.0.1:11434/v1",
      apiKey: "${HOME_PORT_KEY}",
      models: { qwen: { id: "qwen3:8b" }, big: { id: "qwen3:32b" } },
    },
    work: {
      baseURL: "https://work.example.com/v1",
      apiKeyCommand: "print-work-key",
      models: { w: { id: "w-1" }, wbig: { id: "w-big" } },
    },
  },
  model: "qwen",
  profiles: {
    local: { model: "big" },
    work: { model: "wbig" },
  },
  ...extra,
});

async function start(content: unknown, options: Record<string, unknown> = {}) {
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(content), "utf8");
  return loadConfig({
    env: env({ HOME_PORT_KEY: "sk-start" }),
    configDir,
    cwd: "/launch",
    scaffold: false,
    otherProviderKeys: true,
    runCommand: async (command: string) => (command === "print-work-key" ? "sk-work" : ""),
    ...options,
  });
}

async function prepare(
  copy: Awaited<ReturnType<typeof loadConfig>>,
  profile: string,
  options: Record<string, unknown> = {},
) {
  return loadConfig({
    env: env({ HOME_PORT_KEY: "sk-CHANGED", TENTACLE_MODEL: "w" }),
    configDir,
    cwd: "/other",
    scaffold: false,
    otherProviderKeys: true,
    startCopy: copy.profileSource,
    profile,
    runCommand: async () => {
      throw new Error("a prepared load must never spawn");
    },
    ...options,
  });
}

describe("profileSource", () => {
  test("a start where /model works carries the copy; a pod, a relay and a plain load do not", async () => {
    const cfg = await start(file());
    expect(cfg.profileSource?.file.profiles).toBeDefined();
    expect(cfg.profileSource?.variables).toEqual({ HOME_PORT_KEY: "sk-start" });
    expect(cfg.profileSource?.keyAnswers).toEqual({ "print-work-key": "sk-work" });

    await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(file()), "utf8");
    const plain = await loadConfig({
      env: env(),
      configDir,
      cwd: "/launch",
      scaffold: false,
    });
    expect(plain.profileSource).toBeUndefined();
    const pod = await loadConfig({
      env: env(),
      configDir,
      cwd: "/launch",
      scaffold: false,
      otherProviderKeys: true,
      podDaemon: true,
    });
    expect(pod.profileSource).toBeUndefined();
  });

  test("a file edited after start never reaches the prepared profile", async () => {
    const copy = await start(file());
    // Mutation: read the file in the prepared load → this edit wins (red).
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify(file({ profiles: { local: { model: "qwen" }, work: { model: "wbig" } } })),
      "utf8",
    );
    const prepared = await prepare(copy, "local");
    expect(prepared.model).toBe("qwen3:32b");
  });

  test("no key command runs during prepare; the start's answers are used", async () => {
    // Mutation: use the real runner → the throwing spy makes prepare throw (red).
    const copy = await start(file());
    const prepared = await prepare(copy, "work");
    expect(prepared.model).toBe("w-big");
    expect(prepared.apiKey).toBe("sk-work");
  });

  test("a key command that failed at start is refused, and says restart to use it", async () => {
    // Mutation: spawn an unknown command → it would succeed (or hang), not refuse.
    const copy = await start(file(), {
      runCommand: async () => {
        throw new Error("no key");
      },
    });
    await expect(prepare(copy, "work")).rejects.toThrow(/restart to use it/);
  });

  test("TENTACLE_MODEL and a changed ${VAR} never beat the start copy", async () => {
    // Mutation: keep TENTACLE_MODEL in the env → the prepared model becomes `w`
    // (or `sk-CHANGED` for the key).
    const copy = await start(file());
    const prepared = await prepare(copy, "local");
    expect(prepared.model).toBe("qwen3:32b");
    expect(prepared.apiKey).toBe("sk-start");
  });

  test("scaffold and the home probe are skipped on a prepared load", async () => {
    const copy = await start(file());
    let probed = false;
    let scaffolded = false;
    const prepared = await prepare(copy, "local", {
      scaffold: true,
      probeHome: async () => {
        probed = true;
        return 11434;
      },
    });
    // The start file is untouched and PROMPT.md was never written here.
    const text = await Bun.file(join(configDir, CONFIG_FILENAME)).text();
    expect(JSON.parse(text).model).toBe("qwen");
    expect(prepared.model).toBe("qwen3:32b");
    expect(probed).toBe(false);
    scaffolded = (await Bun.file(join(configDir, "PROMPT.md")).exists()) === true;
    expect(scaffolded).toBe(false);
  });
});
