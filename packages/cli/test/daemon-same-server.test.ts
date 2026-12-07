/**
 * The daemon a hop starts runs on the SAME server as the run that started it
 * (docs/feat/model-providers-s3b.md, review round 1, findings 1 and 2): the
 * config is loaded again with exactly what the daemon gets (`--model`, env).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@tentacle/config";
import { ensureDaemon } from "../src/serve-start.ts";

const FILE = {
  providers: {
    cloud: { baseURL: "https://cloud.example/v1", apiKey: "k", models: { big: { id: "big-1" } } },
    home: { baseURL: "http://127.0.0.1:11434/v1", models: { small: { id: "s1" } } },
  },
  model: "big",
  profiles: { local: { model: "home" } },
};
type Resolver = () => Promise<{ kind: "ok"; ids: string[]; id: string }>;
const resolveModel: Resolver = async () => ({ kind: "ok" as const, ids: ["llama3"], id: "llama3" });

async function servers(opts: {
  model?: string;
  profile?: string;
  file?: unknown;
  env?: Record<string, string>;
  resolveModel?: Resolver;
}): Promise<{ run: string; daemon: string }> {
  const show = (c: { baseURL: string; model: string; apiKey?: string; contextWindow: number }) =>
    `${c.baseURL} ${c.model} key=${c.apiKey ?? "-"} win=${c.contextWindow}`;
  const base = mkdtempSync(join(tmpdir(), "daemon-same-"));
  try {
    mkdirSync(join(base, "c"), { recursive: true });
    writeFileSync(join(base, "c", "config.jsonc"), JSON.stringify(opts.file ?? FILE));
    const env = { HOME: base, ...(opts.env ?? {}) };
    const load = (model?: string) =>
      loadConfig({
        configDir: join(base, "c"),
        cwd: base,
        env,
        scaffold: false,
        resolveModel: opts.resolveModel ?? resolveModel,
        ...(opts.profile !== undefined ? { profile: opts.profile } : {}),
        ...(model !== undefined ? { model } : {}),
      });
    const run = await load(opts.model);
    let argv: readonly string[] = [];
    await ensureDaemon({ config: run }, {
      env,
      command: () => ["tentacle"],
      records: () => [],
      timeoutMs: 1,
      spawn: ((o: { argv: string[] }) => {
        argv = o.argv;
        return { exited: () => true, pid: 1, stop: () => {}, kill: () => {} };
      }) as never,
    } as never).catch(() => {});
    const flag = argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : undefined;
    const daemon = await load(flag);
    return { run: show(run), daemon: show(daemon) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

describe("a started daemon runs on the server of the run", () => {
  test("--model <provider> with TENTACLE_MODEL exported (an alias or an id)", async () => {
    for (const exported of ["big", "gpt-x"]) {
      const got = await servers({ model: "home", env: { TENTACLE_MODEL: exported } });
      expect(got.run).toContain("http://127.0.0.1:11434/v1 llama3");
      expect(got.daemon).toBe(got.run);
    }
  });

  test("--model <id> over a file whose model is a provider keeps the id", async () => {
    const onHome = { ...FILE, model: "home" };
    for (const got of [
      await servers({ model: "qwen", file: onHome }),
      await servers({ model: "qwen", profile: "local" }),
    ]) {
      expect(got.run).toContain("http://127.0.0.1:11434/v1 qwen");
      expect(got.daemon).toBe(got.run);
    }
  });

  test("a file/profile/env choice leaves the daemon the key and the limits (round 2)", async () => {
    const onHome = { ...FILE, model: "home" };
    const env = {
      TENTACLE_API_KEY: "sekret",
      TENTACLE_MODEL_API_KEY: "sekret",
      TENTACLE_CONTEXT_WINDOW: "5000",
    };
    for (const got of [
      await servers({ file: onHome, env }),
      await servers({ profile: "local", env }),
      await servers({ env: { ...env, TENTACLE_MODEL: "home" } }),
    ]) {
      expect(got.run).toContain("win=5000");
      expect(got.daemon).toBe(got.run);
    }
  });

  test("an answer that names an alias leaves the daemon the key (round 4)", async () => {
    // `home` answers `s1`, which its alias `small` names: the run IS that alias,
    // and nothing chose it, so the daemon must read the same file and env.
    const onHome = { ...FILE, model: "home" };
    const answered = async () => ({ kind: "ok" as const, ids: ["s1"], id: "s1" });
    const env = { TENTACLE_MODEL_API_KEY: "sekret" };
    for (const got of [
      await servers({ file: onHome, env, resolveModel: answered }),
      await servers({ env: { ...env, TENTACLE_MODEL: "home" }, resolveModel: answered }),
    ]) {
      expect(got.run).toContain("http://127.0.0.1:11434/v1 s1 key=sekret");
      expect(got.daemon).toBe(got.run);
    }
  });
});
