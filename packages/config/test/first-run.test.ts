/**
 * The first-run file, the port check and the migration of an untouched old
 * first-run file (docs/feat/model-providers-s3b.md S3-C).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME } from "../src/defaults.ts";
import { FORMER_DEFAULT_CONFIG_SHA256, isFormerDefaultConfig } from "../src/formers.ts";
import { HOME_PORTS, firstRunConfig, parseHomePorts, probeHomePorts } from "../src/home-probe.ts";
import { loadConfig, writeFirstRun } from "../src/load.ts";
import { planMigration } from "../src/migrate.ts";
import { FileConfigSchema } from "../src/schema.ts";

let dir: string;
let configDir: string;
const servers: { stop(close?: boolean): unknown }[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-first-run-"));
  configDir = join(dir, "cfg");
});

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

const env = (extra: Record<string, string | undefined> = {}) => ({
  HOME: dir,
  TENTACLE_NO_SKILLS: "1",
  ...extra,
});

const configPath = () => join(configDir, CONFIG_FILENAME);

describe("the first-run file", () => {
  test("it parses, has ONE comment line, and names both models", () => {
    for (const anthropicKey of [false, true]) {
      const text = firstRunConfig({ port: 11434, anthropicKey });
      const commentLines = text.split("\n").filter((line) => line.trimStart().startsWith("//"));
      expect(commentLines).toEqual(["// tentacle config — every key: tentacle config docs"]);
      const parsed = FileConfigSchema.safeParse(
        JSON.parse(text.split("\n").slice(1).join("\n")) as unknown,
      );
      expect(parsed.success).toBe(true);
      expect(text).toContain('"claude-sonnet-5-5"');
      expect(text).toContain('"claude-haiku-5-5"');
      expect(text).toContain(`"model": "${anthropicKey ? "sonnet" : "home"}"`);
    }
  });

  test("a command with a model writes it: the probed port, `sonnet` only with a key set and not empty", async () => {
    await loadConfig({
      env: env(),
      configDir,
      cwd: "/launch",
      probeHome: async () => 8080,
    });
    const text = await readFile(configPath(), "utf8");
    expect(text).toContain('"home": { "baseURL": "http://127.0.0.1:8080/v1" }');
    expect(text).toContain('"model": "home"');
    await rm(configPath());
    await loadConfig({
      env: env({ ANTHROPIC_API_KEY: "sk-x" }),
      configDir,
      cwd: "/launch",
    });
    const keyed = await readFile(configPath(), "utf8");
    expect(keyed).toContain('"model": "sonnet"');
    // No probe given: no request, `home` on the first port.
    expect(keyed).toContain("http://127.0.0.1:11434/v1");
    await rm(configPath());
    await loadConfig({ env: env({ ANTHROPIC_API_KEY: "" }), configDir, cwd: "/launch" });
    expect(await readFile(configPath(), "utf8")).toContain('"model": "home"');
  });

  test("the port check runs only for a model command with no file (pod/no-model loads, an existing file: zero requests)", async () => {
    let probes = 0;
    const probeHome = async () => {
      probes++;
      return 8080;
    };
    await loadConfig({ env: env(), configDir, cwd: "/launch", podDaemon: true, probeHome });
    // `ps`-like: no config file, but PROMPT.md as today.
    expect((await readdir(configDir)).includes(CONFIG_FILENAME)).toBe(false);
    expect((await readdir(configDir)).includes("PROMPT.md")).toBe(true);
    expect(probes).toBe(0);
    const mine = '{ "model": { "model": "mine" } }';
    await writeFile(configPath(), mine);
    await loadConfig({ env: env(), configDir, cwd: "/launch", probeHome });
    expect(probes).toBe(0);
    expect(await readFile(configPath(), "utf8")).toBe(mine);
  });

  test("a file that appears DURING the port check is never overwritten", async () => {
    // Mutation: write with `rename` (or plain writeFile) → its bytes are replaced.
    const theirs = '{ "model": { "model": "theirs" } }';
    const cfg = await loadConfig({
      env: env(),
      configDir,
      cwd: "/launch",
      probeHome: async () => {
        await writeFile(configPath(), theirs);
        return 8080;
      },
    });
    expect(await readFile(configPath(), "utf8")).toBe(theirs);
    expect(cfg.model).toBe("theirs");
    expect((await readdir(configDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("a link to a missing file stops the start: nothing is written through it", async () => {
    await mkdir(configDir, { recursive: true });
    const target = join(dir, "elsewhere.jsonc");
    await symlink(target, configPath());
    await expect(
      loadConfig({ env: env(), configDir, cwd: "/launch", probeHome: async () => 8080 }),
    ).rejects.toThrow(`${configPath()} exists but cannot be read`);
    await expect(stat(target)).rejects.toThrow();
    expect((await readdir(configDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("a pod daemon (and so `ps`/`rm`) starts on a name it cannot read; the message does not claim a file that was not seen", async () => {
    await mkdir(configDir, { recursive: true });
    await symlink(join(dir, "elsewhere.jsonc"), configPath());
    const pod = await loadConfig({
      env: env(),
      configDir,
      cwd: "/launch",
      scaffold: false,
      podDaemon: true,
    });
    expect(pod.model).toBeDefined();
    // A parent that is a file: nothing was seen there, so the line says only "cannot be read".
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "x");
    const inside = join(blocker, "tentacle");
    const failure = await loadConfig({
      env: env(),
      configDir: inside,
      cwd: "/launch",
      scaffold: false,
    }).then(
      () => "",
      (error: Error) => error.message,
    );
    expect(failure).toContain("cannot be read");
    expect(failure).not.toContain("exists");
    const podInside = await loadConfig({
      env: env(),
      configDir: inside,
      cwd: "/launch",
      scaffold: false,
      podDaemon: true,
    });
    expect(podInside.model).toBeDefined();
  });

  test("writeFirstRun: the name taken first keeps its bytes, links that fail fall back to wx, the temp file always goes", async () => {
    await mkdir(configDir, { recursive: true });
    // The name is taken between the check and the link.
    await writeFile(configPath(), "theirs");
    await writeFirstRun(configPath(), configDir, "mine");
    expect(await readFile(configPath(), "utf8")).toBe("theirs");
    // Links do not work here (a network folder): the wx flag does the same job.
    await rm(configPath());
    const noLinks = async () => {
      throw Object.assign(new Error("no links"), { code: "EPERM" });
    };
    await writeFirstRun(configPath(), configDir, "mine", noLinks);
    expect(await readFile(configPath(), "utf8")).toBe("mine");
    // ... and the fallback never replaces a file made meanwhile either.
    await writeFirstRun(configPath(), configDir, "later", noLinks);
    expect(await readFile(configPath(), "utf8")).toBe("mine");
    expect((await readdir(configDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    // An error is raised and the temp file is still deleted.
    await rm(configPath());
    const broken = async () => {
      throw Object.assign(new Error("boom"), { code: "EACCES" });
    };
    await rm(configDir, { recursive: true });
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "x"), "");
    // (the wx fallback succeeds here; the temp file is gone either way)
    await writeFirstRun(configPath(), configDir, "mine", broken);
    expect((await readdir(configDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("the port check", () => {
  const list = () => Response.json({ object: "list", data: [{ id: "m" }] });

  test("the ports, in the order given, not the fastest", async () => {
    const delays: Record<string, number> = { "11434": 60, "8080": 0 };
    const fake = (async (input: string | URL | Request) => {
      const port = new URL(String(input)).port;
      await Bun.sleep(delays[port] ?? 0);
      return list();
    }) as typeof fetch;
    expect(await probeHomePorts([11434, 8080], fake)).toEqual([11434, 8080]);
  });

  test("valid lists: a data array, object list, a list with data null; anything else is not a server", async () => {
    const answers: Record<string, () => Response> = {
      "1": () => Response.json({ data: [] }),
      "2": () => Response.json({ object: "list", data: null }),
      "3": () => new Response("<html>"),
      "4": () => Response.json({ hello: "world" }),
      "5": () => new Response("nope", { status: 500 }),
      "6": () => new Response("x".repeat(200_000)),
    };
    const fake = (async (input: string | URL | Request) =>
      answers[new URL(String(input)).port]?.() ??
      new Response("", { status: 404 })) as typeof fetch;
    expect(await probeHomePorts([1, 2, 3, 4, 5, 6], fake)).toEqual([1, 2]);
  });

  test("a VALID list over the size limit is not read (C2): only its size says no", async () => {
    const big = JSON.stringify({ object: "list", data: [{ id: "m".repeat(200_000) }] });
    const small = JSON.stringify({ object: "list", data: [{ id: "m".repeat(1_000) }] });
    const fake = (async (input: string | URL | Request) =>
      new Response(new URL(String(input)).port === "1" ? big : small)) as typeof fetch;
    expect(await probeHomePorts([1, 2], fake)).toEqual([2]);
  });

  test("a slow answer is not a model server", async () => {
    const slow = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    expect(await probeHomePorts([1], slow)).toEqual([]);
  });

  test("no key, no header: every request is bare, whatever the environment holds", async () => {
    const seen: (RequestInit | undefined)[] = [];
    const fake = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.push(init);
      return list();
    }) as typeof fetch;
    const before = {
      a: process.env.ANTHROPIC_API_KEY,
      o: process.env.OPENAI_API_KEY,
      m: process.env.TENTACLE_MODEL_API_KEY,
    };
    process.env.ANTHROPIC_API_KEY = "sk-ant";
    process.env.OPENAI_API_KEY = "sk-oai";
    process.env.TENTACLE_MODEL_API_KEY = "sk-env";
    try {
      await probeHomePorts(HOME_PORTS, fake);
    } finally {
      for (const [name, value] of [
        ["ANTHROPIC_API_KEY", before.a],
        ["OPENAI_API_KEY", before.o],
        ["TENTACLE_MODEL_API_KEY", before.m],
      ] as const) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
    }
    expect(seen).toHaveLength(HOME_PORTS.length);
    for (const init of seen) {
      expect(init?.headers).toBeUndefined();
      expect(init?.redirect).toBe("manual");
    }
  });

  test("a redirect to another port is not followed (real servers)", async () => {
    const target = Bun.serve({ port: 0, fetch: () => list() });
    servers.push(target);
    const origin = Bun.serve({
      port: 0,
      fetch: () => Response.redirect(`http://127.0.0.1:${target.port}/v1/models`, 302),
    });
    servers.push(origin);
    expect(await probeHomePorts([origin.port as number])).toEqual([]);
    expect(await probeHomePorts([target.port as number])).toEqual([target.port as number]);
  });

  test("TENTACLE_HOME_PORTS: a comma list, else the defaults", () => {
    expect(parseHomePorts("1, 2,x,70000")).toEqual([1, 2]);
    expect(parseHomePorts(undefined)).toEqual(HOME_PORTS);
    expect(parseHomePorts("")).toEqual(HOME_PORTS);
  });
});

describe("migrate: an untouched first-run file", () => {
  /** The 12 texts the first-run file has been (git history), as test data. */
  async function formers(): Promise<string[]> {
    const folder = join(import.meta.dir, "fixtures", "former-defaults");
    const names = (await readdir(folder)).sort();
    return Promise.all(names.map((name) => readFile(join(folder, name), "utf8")));
  }

  test("each former default is recognised and offered; one changed byte is not", async () => {
    const texts = await formers();
    expect(texts).toHaveLength(FORMER_DEFAULT_CONFIG_SHA256.length);
    for (const text of texts) {
      expect(isFormerDefaultConfig(text)).toBe(true);
      expect(planMigration(text, {}, { ports: [] }).kind).toBe("plan");
      expect(isFormerDefaultConfig(`${text} `)).toBe(false);
      expect(planMigration(`${text} `).kind).not.toBe("plan");
    }
  });

  test("a connection or model variable stops the offer", async () => {
    const [text] = await formers();
    for (const name of ["TENTACLE_MODEL", "TENTACLE_PROVIDER", "TENTACLE_MODEL_BASE_URL"]) {
      expect(planMigration(text ?? "", { [name]: "x" }, { ports: [8080] }).kind).toBe("nothing");
    }
  });

  test("8080 answers: it stays local, even with a cloud key; no server line (only the spelling moved)", async () => {
    const [text] = await formers();
    const plan = planMigration(text ?? "", { ANTHROPIC_API_KEY: "sk" }, { ports: [11434, 8080] });
    expect(plan.kind).toBe("plan");
    if (plan.kind === "plan") {
      expect(plan.text).toContain('"home": { "baseURL": "http://127.0.0.1:8080/v1" }');
      expect(plan.text).toContain('"model": "home"');
      expect(plan.serverChange).toBeUndefined();
    }
  });

  test("8080 is silent and a key is set: sonnet, and the preview names both servers", async () => {
    const [text] = await formers();
    const plan = planMigration(text ?? "", { ANTHROPIC_API_KEY: "sk" }, { ports: [] });
    if (plan.kind !== "plan") throw new Error("expected a plan");
    expect(plan.text).toContain('"model": "sonnet"');
    expect(plan.serverChange).toBe(
      "this changes the model server from http://localhost:8080/v1 to https://api.anthropic.com/v1",
    );
    const local = planMigration(text ?? "", {}, { ports: [1234] });
    if (local.kind !== "plan") throw new Error("expected a plan");
    expect(local.serverChange).toBe(
      "this changes the model server from http://localhost:8080/v1 to http://127.0.0.1:1234/v1",
    );
    // Never a key in the plan.
    expect(JSON.stringify(plan)).not.toContain("sk");
  });
});
