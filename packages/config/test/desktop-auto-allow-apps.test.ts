/**
 * feat/desktop-whole-pc P4 c: `desktop.autoAllowApps` removes every question about an
 * app, so it counts only in the person's OWN config file. A repo reaches the config
 * through its `.env` (Bun loads it): there the key is ignored, with a notice.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, refusedKeyNotice, resolveConfig } from "../src/index.ts";
import { type ConfigOrigin, foreignConfigReason } from "../src/own-config.ts";

const ON = '{ "maxIterations": 7, "desktop": { "autoAllowApps": true } }';

describe("the key", () => {
  const resolve = (fileConfig: object, env = {}) =>
    resolveConfig({ fileConfig, env, defaultCwd: "/work" });

  test("off by default, on only from the file, with no variable of its own", () => {
    expect(resolve({}).desktop.autoAllowApps).toBe(false);
    expect(resolve({ desktop: { autoAllowApps: true } }).desktop.autoAllowApps).toBe(true);
    const env = { TENTACLE_DESKTOP_AUTO_ALLOW_APPS: "1", TENTACLE_AUTO_ALLOW_APPS: "1" };
    expect(resolve({}, env).desktop.autoAllowApps).toBe(false);
  });
});

describe("whose config is it?", () => {
  const mine: ConfigOrigin = {
    configDir: "/Users/me/.config/tentacle",
    realConfigDir: "/Users/me/.config/tentacle",
    realHome: "/Users/me",
    defaultDir: "/Users/me/.config/tentacle",
    folders: ["/Users/me/repo/sub", "/Users/me/repo"],
    env: {},
    envFiles: [],
  };
  const at = (dir: string, over: Partial<ConfigOrigin> = {}): ConfigOrigin => ({
    ...mine,
    configDir: dir,
    realConfigDir: dir,
    env: { TENTACLE_CONFIG_DIR: dir },
    ...over,
  });

  test.each([
    ["the account's own folder", mine],
    ["tentacle started in the home folder", { ...mine, folders: ["/Users/me"] }],
    ["a folder of the person's elsewhere", at("/Users/me/cfg/tentacle")],
    ["the same, started in the home folder", at("/Users/me/cfg", { folders: ["/Users/me"] })],
    [
      "a link to a dotfiles repo, started in that repo",
      { ...mine, realConfigDir: "/Users/me/dots/t", folders: ["/Users/me/dots"] },
    ],
    [
      "an .env that names the variable with no effect",
      { ...mine, envFiles: [{ path: "/Users/me/repo/.env", text: "TENTACLE_CONFIG_DIR=" }] },
    ],
    ["a sibling whose name starts alike", at("/Users/me/repo-cfg")],
  ] as const)("the person's: %s", (_name, origin) => {
    expect(foreignConfigReason(origin)).toBeUndefined();
  });

  test.each([
    ["inside the folder", at("/Users/me/repo/sub/cfg"), "inside the project"],
    ["at the project's root, from a sub-folder", at("/Users/me/repo/cfg"), "inside the project"],
    [
      "a link outside that leads inside",
      at("/Users/me/cfg", { realConfigDir: "/Users/me/repo/cfg" }),
      "inside the project",
    ],
    [
      "outside, but the folder's .env chose it",
      at("/tmp/clone/cfg", {
        envFiles: [{ path: "/Users/me/repo/.env.local", text: "A=1\nTENTACLE_CONFIG_DIR=x" }],
      }),
      "/Users/me/repo/.env.local",
    ],
    ["a relative path", at("/Users/me/cfg", { env: { XDG_CONFIG_HOME: "../.." } }), "relative"],
  ] as const)("not surely: %s", (_name, origin, reason) => {
    expect(foreignConfigReason(origin)).toContain(reason);
  });
});

describe("the load", () => {
  let root: string;
  let home: string;
  let repo: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "own-config-")));
    home = join(root, "home");
    repo = join(home, "repo");
    await mkdir(join(repo, ".git"), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const load = (env: Record<string, string>, cwd = repo, over = {}) =>
    loadConfig({ env: { HOME: home, ...env }, cwd, scaffold: false, ...over });
  const put = async (dir: string, text = ON) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "config.jsonc"), text);
  };

  test("the person's own file switches it on, also from a profile, with no notice", async () => {
    const own = join(home, ".config", "tentacle");
    await put(own);
    const config = await load({});
    expect(config.desktop.autoAllowApps).toBe(true);
    expect(config.refusedConfigKeys).toBeUndefined();
    await put(
      own,
      '{ "maxIterations": 7, "profiles": { "p": { "desktop": { "autoAllowApps": true } } } }',
    );
    expect((await load({})).desktop.autoAllowApps).toBe(false);
    expect((await load({}, repo, { profile: "p" })).desktop.autoAllowApps).toBe(true);
  });

  // Mutation: the refusal not applied (only told) → `true` → red.
  test("a repo's file does not, and a start says so, naming the file", async () => {
    await put(join(repo, "cfg"));
    await writeFile(join(repo, ".env"), "TENTACLE_CONFIG_DIR=./cfg\n");
    const config = await load({ TENTACLE_CONFIG_DIR: join(repo, "cfg") });
    expect(config.desktop.autoAllowApps).toBe(false);
    const refused = config.refusedConfigKeys ?? [];
    expect(refused.map((r) => r.path)).toEqual(["desktop.autoAllowApps"]);
    const notice = refused.map(refusedKeyNotice).join("\n");
    expect(notice).toContain(join(repo, "cfg", "config.jsonc"));
    expect(notice).toContain(join(repo, ".env"));
    // The rest of that file is read as today.
    expect(config.maxIterations).toBe(7);
  });

  test("nor from a sub-folder, nor through a link, nor by a relative path", async () => {
    await put(join(repo, "cfg"));
    await mkdir(join(repo, "sub"));
    await symlink(join(repo, "cfg"), join(home, "link"));
    for (const [env, cwd] of [
      [{ TENTACLE_CONFIG_DIR: join(repo, "cfg") }, join(repo, "sub")],
      [{ TENTACLE_CONFIG_DIR: join(home, "link") }, repo],
    ] as const) {
      expect((await load(env, cwd)).desktop.autoAllowApps).toBe(false);
    }
  });

  test("a repo's file that does not set it says nothing", async () => {
    await put(join(repo, "cfg"), '{ "maxIterations": 7, "desktop": { "autoAllowApps": false } }');
    const config = await load({ TENTACLE_CONFIG_DIR: join(repo, "cfg") });
    expect(config.refusedConfigKeys).toBeUndefined();
  });

  test("a pod daemon never has it", async () => {
    await put(join(home, ".config", "tentacle"));
    expect((await load({}, repo, { podDaemon: true })).desktop.autoAllowApps).toBe(false);
  });
});
