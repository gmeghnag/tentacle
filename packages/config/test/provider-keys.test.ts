import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME } from "../src/defaults.ts";
import { loadConfig } from "../src/load.ts";

// docs/feat/model-providers-s2.md D1: every provider's key in memory, so the
// daemon can ask each server its models — alias-less providers included, and
// only where `/model` works (never a pod, a relay or `-p`).

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-provider-keys-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const baseEnv = (extra: Record<string, string | undefined> = {}) => ({
  HOME: dir,
  TENTACLE_NO_SKILLS: "1",
  ...extra,
});

/** One new-shape file: `home` holds the main alias, the rest have no alias. */
const file = (providers: Record<string, unknown>, model = "qwen") => ({
  providers: {
    home: { baseURL: "http://127.0.0.1:11434/v1", models: { qwen: { id: "qwen3:8b" } } },
    ...providers,
  },
  model,
});

async function load(
  content: unknown,
  options: {
    env?: Record<string, string | undefined>;
    runCommand?: (command: string) => Promise<string>;
  } & Record<string, unknown> = {},
) {
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(content), "utf8");
  return loadConfig({
    env: options.env ?? baseEnv(),
    configDir,
    cwd: "/launch",
    scaffold: false,
    otherProviderKeys: true,
    ...options,
  });
}

describe("providerKeys", () => {
  test("a ${VAR} value and a file key are carried, per provider", async () => {
    const cfg = await load(
      file({
        anthropic: {
          provider: "anthropic",
          apiKey: "${ANTHROPIC_API_KEY}",
          models: { sonnet: { id: "claude-sonnet-5-5" } },
        },
        work: {
          baseURL: "https://work.example.com/v1",
          apiKey: "sk-work",
          models: { w: { id: "w" } },
        },
      }),
      { env: baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }) },
    );
    expect(cfg.providerKeys).toEqual({ anthropic: "sk-ant-x", work: "sk-work" });
    // Never a value for a provider the environment left empty.
    expect(cfg.providerKeys?.home).toBeUndefined();
  });

  test("an alias-less provider's command runs where /model works, and only there", async () => {
    const commands: string[] = [];
    const runCommand = (command: string) => {
      commands.push(command);
      return Promise.resolve("side-key");
    };
    const content = file({
      side: { baseURL: "http://127.0.0.1:2/v1", apiKeyCommand: "pass show side" },
    });
    const without = await load(content, { runCommand, otherProviderKeys: undefined });
    expect(without.providerKeys).toBeUndefined();
    expect(commands).toEqual([]);
    const cfg = await load(content, { runCommand });
    expect(commands).toEqual(["pass show side"]);
    expect(cfg.providerKeys?.side).toBe("side-key");
  });

  test("a pod load fills nothing, with or without the flag", async () => {
    const commands: string[] = [];
    const cfg = await load(
      file({ side: { baseURL: "http://127.0.0.1:2/v1", apiKeyCommand: "pass show side" } }),
      {
        podDaemon: true,
        runCommand: (command: string) => {
          commands.push(command);
          return Promise.resolve("side-key");
        },
      },
    );
    expect(cfg.providerKeys).toBeUndefined();
    expect(commands).toEqual([]);
  });

  test("a failed command leaves that provider keyless and the start continues", async () => {
    const cfg = await load(
      file({
        side: { baseURL: "http://127.0.0.1:2/v1", apiKeyCommand: "pass show side" },
        other: { baseURL: "http://127.0.0.1:3/v1", apiKeyCommand: "pass show other" },
      }),
      {
        runCommand: (command: string) =>
          command === "pass show other"
            ? Promise.reject(new Error("no entry"))
            : Promise.resolve("side-key"),
      },
    );
    expect(cfg.providerKeys).toEqual({ side: "side-key" });
    expect(cfg.model).toBe("qwen3:8b");
  });

  test("an empty command output is no key", async () => {
    const cfg = await load(
      file({ side: { baseURL: "http://127.0.0.1:2/v1", apiKeyCommand: "pass show side" } }),
      { runCommand: () => Promise.resolve("  \n") },
    );
    expect(cfg.providerKeys).toBeUndefined();
  });

  test("one command shared by two providers runs once and keys both", async () => {
    const commands: string[] = [];
    const cfg = await load(
      file({
        a: { baseURL: "http://127.0.0.1:2/v1", apiKeyCommand: "pass show shared" },
        b: { baseURL: "http://127.0.0.1:3/v1", apiKeyCommand: "pass show shared" },
      }),
      {
        runCommand: (command: string) => {
          commands.push(command);
          return Promise.resolve("shared-key");
        },
      },
    );
    expect(commands).toEqual(["pass show shared"]);
    expect(cfg.providerKeys).toEqual({ a: "shared-key", b: "shared-key" });
  });
});
