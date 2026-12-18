/**
 * The one line a `run`/`attach` start tells when the laptop's config holds
 * setup a pod session will not use (docs/feat/pod-laptop-only-notice.md).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_SYSTEM_PROMPT,
  type PackageInfo,
  loadConfig,
  mergePackageContributions,
} from "@tentacle/config";
import { main } from "../src/index.ts";
import {
  type LaptopOnlyFlags,
  laptopOnlyFlags,
  podLaptopOnlyNotice,
} from "../src/pod-laptop-only.ts";

const made: string[] = [];
function dir(files: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), "pod-laptop-only-"));
  made.push(d);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(d, name, ".."), { recursive: true });
    writeFileSync(join(d, name), text);
  }
  return d;
}
afterAll(() => {
  for (const d of made) {
    rmSync(d, { recursive: true, force: true });
  }
});

const flags = (over: Partial<LaptopOnlyFlags> = {}): LaptopOnlyFlags => ({
  hooks: false,
  mcpServers: false,
  prompt: false,
  agents: false,
  ...over,
});

describe("podLaptopOnlyNotice (pure)", () => {
  test("nothing configured → no line", () => {
    expect(podLaptopOnlyNotice(flags())).toBeNull();
  });

  test("each single item is named alone", () => {
    expect(podLaptopOnlyNotice(flags({ hooks: true }))).toBe(
      "Not applied in a pod session (the pod uses its own): hooks",
    );
    expect(podLaptopOnlyNotice(flags({ mcpServers: true }))).toBe(
      "Not applied in a pod session (the pod uses its own): mcpServers",
    );
    expect(podLaptopOnlyNotice(flags({ prompt: true }))).toBe(
      "Not applied in a pod session (the pod uses its own): PROMPT.md",
    );
    expect(podLaptopOnlyNotice(flags({ agents: true }))).toBe(
      "Not applied in a pod session (the pod uses its own): agents/",
    );
  });

  test("all of them: the fixed order, the exact line", () => {
    expect(
      podLaptopOnlyNotice(flags({ hooks: true, mcpServers: true, prompt: true, agents: true })),
    ).toBe(
      "Not applied in a pod session (the pod uses its own): hooks, mcpServers, PROMPT.md, agents/",
    );
    // The order is the arguments', never the caller's object order.
    expect(podLaptopOnlyNotice({ agents: true, prompt: true, mcpServers: true, hooks: true })).toBe(
      "Not applied in a pod session (the pod uses its own): hooks, mcpServers, PROMPT.md, agents/",
    );
  });
});

// The adapter reads the loaded config (loadConfig, the real thing) and the
// user's own `agents/` dir. A package's contributions come through the real
// `mergePackageContributions`, exactly as `load.ts` merges them.
const pkg: PackageInfo = {
  name: "p1",
  dir: "/p1",
  mcpServers: { fs: { type: "stdio", command: "y" } },
  hooks: [{ event: "turn_end", command: "true", source: "p1", packageDir: "/p1" }],
};
const contributed = mergePackageContributions({}, [], [pkg]);

const loaded = async (file: unknown, configDir = dir()) => {
  const cfgDir = dir({ "config.jsonc": JSON.stringify(file) });
  return loadConfig({
    configDir: cfgDir,
    cwd: configDir,
    scaffold: false,
    env: { HOME: cfgDir, TENTACLE_NO_SKILLS: "1", ANTHROPIC_API_KEY: "k" },
  });
};

describe("laptopOnlyFlags (adapter)", () => {
  test("a default config: nothing configured, no line", async () => {
    const config = await loaded({});
    expect(laptopOnlyFlags(config)).toEqual(flags());
    expect(podLaptopOnlyNotice(laptopOnlyFlags(config))).toBeNull();
  });

  test("a user hook and a user MCP server: both named", async () => {
    const config = await loaded({
      hooks: [{ event: "turn_end", command: "true" }],
      mcpServers: { db: { type: "stdio", command: "x" } },
    });
    expect(laptopOnlyFlags(config)).toEqual(flags({ hooks: true, mcpServers: true }));
  });

  test("only a package's hook and server: no false item (the packages line speaks)", async () => {
    const config = await loaded({});
    const withPkg = {
      ...config,
      hooks: contributed.hooks,
      mcpServers: contributed.mcpServers,
      packages: [pkg],
    };
    expect(laptopOnlyFlags(withPkg)).toEqual(flags());
  });

  test("a user MCP server beside a package's: only the user's counts", async () => {
    const config = await loaded({ mcpServers: { db: { type: "stdio", command: "x" } } });
    const withPkg = {
      ...config,
      hooks: contributed.hooks,
      mcpServers: { ...config.mcpServers, ...contributed.mcpServers },
      packages: [pkg],
    };
    expect(laptopOnlyFlags(withPkg)).toEqual(flags({ mcpServers: true }));
  });

  test("a custom PROMPT.md: named; one equal to the default: not", async () => {
    const custom = await loaded({});
    expect(laptopOnlyFlags({ ...custom, promptIdentity: "You are terse." })).toEqual(
      flags({ prompt: true }),
    );
    expect(laptopOnlyFlags({ ...custom, promptIdentity: DEFAULT_SYSTEM_PROMPT })).toEqual(flags());
  });

  test("one user agent definition: named", async () => {
    const cfgDir = dir({ "config.jsonc": "{}" });
    const config = await loadConfig({
      configDir: cfgDir,
      cwd: cfgDir,
      scaffold: false,
      env: { HOME: cfgDir, TENTACLE_NO_SKILLS: "1", ANTHROPIC_API_KEY: "k" },
    });
    expect(laptopOnlyFlags(config)).toEqual(flags());
    mkdirSync(join(cfgDir, "agents"), { recursive: true });
    writeFileSync(join(cfgDir, "agents", "scout.md"), "mine");
    expect(laptopOnlyFlags(config)).toEqual(flags({ agents: true }));
    // A package's agent type is not the user's: still nothing.
    expect(laptopOnlyFlags({ ...config, packages: [{ ...pkg, agentsDir: "/p1/agents" }] })).toEqual(
      flags({ agents: true }),
    );
  });
});

// The start, end to end: `main` in run mode, with no engine reachable (the run
// fails after the diagnostics). Only stderr, once, and only when configured.
describe("main in run mode", () => {
  const saved: Record<string, string | undefined> = {};
  const env = () => {
    const home = dir();
    for (const key of [
      "TENTACLE_CONFIG_DIR",
      "HOME",
      "TENTACLE_MODEL_BASE_URL",
      "TENTACLE_MODEL",
      "TENTACLE_MODEL_API_KEY",
      "DOCKER_HOST",
    ]) {
      saved[key] = process.env[key];
    }
    process.env.TENTACLE_CONFIG_DIR = join(home, "cfg");
    mkdirSync(join(home, "cfg"), { recursive: true });
    process.env.HOME = home;
    process.env.TENTACLE_MODEL_BASE_URL = "http://127.0.0.1:1/v1";
    process.env.TENTACLE_MODEL = "test";
    Reflect.deleteProperty(process.env, "TENTACLE_MODEL_API_KEY");
    process.env.DOCKER_HOST = "unix:///nonexistent/tentacle-test.sock";
  };
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  const start = async (file: unknown) => {
    writeFileSync(
      join(process.env.TENTACLE_CONFIG_DIR ?? "", "config.jsonc"),
      JSON.stringify(file),
    );
    const err: string[] = [];
    const code = await main(["bun", "cli", "run", "--engine", "docker", "--image", "x"], {
      out: () => {},
      err: (t) => err.push(t),
      terminal: { stdin: false, stdout: false },
    });
    return { code, text: err.join("") };
  };

  test("configured → the line once; empty → not at all", async () => {
    env();
    try {
      const configured = await start({ hooks: [{ event: "turn_end", command: "true" }] });
      expect(configured.code).toBe(1);
      expect(configured.text).toContain(
        "Not applied in a pod session (the pod uses its own): hooks",
      );
      expect(configured.text.match(/Not applied in a pod session/g)).toHaveLength(1);
      expect(configured.text).not.toContain("mcpServers, PROMPT.md");
      const empty = await start({});
      expect(empty.text).not.toContain("Not applied in a pod session");
    } finally {
      restore();
    }
  });
});
