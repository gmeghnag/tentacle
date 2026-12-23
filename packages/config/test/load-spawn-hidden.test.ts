import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SpawnCall, recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { CONFIG_FILENAME } from "../src/defaults.ts";
import { loadConfig } from "../src/load.ts";

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-spawn-hidden-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("config apiKeyCommand spawn", () => {
  test("the key-command child carries windowsHide", async () => {
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify({
        providers: {
          work: {
            baseURL: "https://work.example.com/v1",
            apiKeyCommand: "print-key",
            models: { w: { id: "w-1" } },
          },
        },
        model: "w",
      }),
      "utf8",
    );
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls, "sk-test\n");
    try {
      await loadConfig({
        env: { HOME: dir, TENTACLE_NO_SKILLS: "1" },
        configDir,
        cwd: "/launch",
        scaffold: false,
      });
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });
});
