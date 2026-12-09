/**
 * `tentacle config migrate` and the old-format notice
 * (docs/feat/model-providers.md D6/D7): the file half. The plan itself is
 * tested in `config/test/migrate.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectPosixMode } from "../../../scripts/test/support/posix-only.ts";
import { parseConfigArgs } from "../src/config-args.ts";
import { OLD_SHAPE_NOTICE, configNotices } from "../src/config-notices.ts";
import { type ConfigFs, nodeConfigFs, runConfig as rawRunConfig } from "../src/config-run.ts";
import { createVoice } from "../src/say.ts";

/** `runConfig`, with the messages rendered as the user reads them (`err`), through the ONE voice. */
const voice = createVoice({ colour: false });
const runConfig = async (input: Parameters<typeof rawRunConfig>[0]) => {
  const result = await rawRunConfig(input);
  return { ...result, err: voice.render(result.messages) };
};

const SECRET = "sk-very-secret";
const OLD = `{\n  // mine\n  "model": { "model": "qwen", "apiKey": "${SECRET}" }\n}\n`;
let dir = "";
let path = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tentacle-migrate-"));
  path = join(dir, "config.jsonc");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, OLD);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (
  over: {
    yes?: boolean;
    ask?: (prompt: string) => Promise<string>;
    fs?: ConfigFs;
    env?: Record<string, string>;
  } = {},
) =>
  runConfig({
    env: over.env ?? {},
    op: { kind: "migrate" },
    configPath: path,
    json: false,
    yes: over.yes === true,
    isStdinTerminal: true,
    now: () => new Date(2026, 11, 2, 9, 8, 7),
    ...(over.ask !== undefined ? { ask: over.ask } : {}),
    ...(over.fs !== undefined ? { fs: over.fs } : {}),
  });

const backups = () => readdirSync(dir).filter((name) => name.includes(".bak-"));

describe("config migrate: an untouched first-run file (S3-C C4)", () => {
  const folder = join(import.meta.dir, "../../config/test/fixtures/former-defaults");
  const former = (): string =>
    readFileSync(join(folder, readdirSync(folder).sort()[0] ?? ""), "utf8");
  const probing = (ports: number[], over: Parameters<typeof run>[0] = {}) =>
    runConfig({
      env: over.env ?? {},
      op: { kind: "migrate" },
      configPath: path,
      json: false,
      yes: true,
      isStdinTerminal: true,
      now: () => new Date(2026, 11, 2, 9, 8, 7),
      probeHome: async () => ports,
    });

  test("a local server on 8080 stays local with a cloud key set; the backup holds the old bytes", async () => {
    const old = former();
    writeFileSync(path, old);
    const result = await probing([8080], { env: { ANTHROPIC_API_KEY: "sk-ant-secret" } });
    expect(result.code).toBe(0);
    expect(readFileSync(path, "utf8")).toContain(
      '"home": { "baseURL": "http://127.0.0.1:8080/v1" }',
    );
    expect(readFileSync(path, "utf8")).toContain('"model": "home"');
    expect(result.out).not.toContain("this changes the model server");
    expect(result.out).not.toContain("sk-ant-secret");
    const [backup] = backups();
    expect(readFileSync(join(dir, backup ?? ""), "utf8")).toBe(old);
  });

  test("8080 silent and a key set: sonnet, and the preview names both servers", async () => {
    writeFileSync(path, former());
    const result = await probing([], { env: { ANTHROPIC_API_KEY: "sk-ant-secret" } });
    expect(result.code).toBe(0);
    expect(readFileSync(path, "utf8")).toContain('"model": "sonnet"');
    expect(result.out).toContain(
      "this changes the model server from http://localhost:8080/v1 to https://api.anthropic.com/v1",
    );
    expect(result.out + result.err).not.toContain("sk-ant-secret");
  });

  test("a file the user changed is not offered the new one, and no port is asked", async () => {
    writeFileSync(path, `${former()}\n// mine\n`);
    let asked = 0;
    const result = await runConfig({
      env: {},
      op: { kind: "migrate" },
      configPath: path,
      json: false,
      yes: true,
      isStdinTerminal: true,
      probeHome: async () => {
        asked++;
        return [];
      },
    });
    expect(asked).toBe(0);
    expect(result.out + result.err).not.toContain("this changes the model server");
    expect(readFileSync(path, "utf8")).toBe(`${former()}\n// mine\n`);
    expect(backups()).toEqual([]);
  });
});

describe("config migrate", () => {
  const KEYLESS = '{ "model": { "model": "big" }, "models": { "fast": { "model": "small" } } }';

  test("an env key an entry inherits today refuses: nothing written, no backup", async () => {
    writeFileSync(path, KEYLESS);
    const result = await run({ yes: true, env: { TENTACLE_MODEL_API_KEY: SECRET } });
    expect(result.code).toBe(1);
    expect(result.err).toContain("TENTACLE_MODEL_API_KEY");
    expect(result.out + result.err).not.toContain(SECRET);
    expect(readFileSync(path, "utf8")).toBe(KEYLESS);
    expect(backups()).toEqual([]);
  });

  test("without the variable it migrates, and says which aliases it would not reach", async () => {
    writeFileSync(path, KEYLESS);
    const result = await run({ yes: true });
    expect(result.code).toBe(0);
    expect(result.out).toContain("TENTACLE_MODEL_API_KEY reaches only the main model, not: fast");
  });

  test("--yes writes the new file, and the backup holds the old one", async () => {
    const result = await run({ yes: true });
    expect(result.code).toBe(0);
    expect(backups()).toEqual(["config.jsonc.bak-20261202-090807"]);
    const backup = join(dir, "config.jsonc.bak-20261202-090807");
    expect(readFileSync(backup, "utf8")).toBe(OLD);
    expectPosixMode(statSync(backup).mode, 0o600);
    const text = readFileSync(path, "utf8");
    expect(text).toContain('"providers"');
    expect(text).toContain("// mine");
    expect(readdirSync(dir).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  test("the change is shown with secrets masked", async () => {
    const result = await run({ yes: true });
    expect(result.out).toContain("+ ");
    expect(result.out).toContain("- ");
    expect(result.out + result.err).not.toContain(SECRET);
    expect(result.out).toContain("comments inside the rewritten parts");
  });

  test("anything but yes changes nothing; no terminal and no --yes is refused", async () => {
    const no = await run({ ask: async () => "" });
    expect([no.code, readFileSync(path, "utf8"), backups()]).toEqual([130, OLD, []]);
    const silent = await run();
    expect(silent.code).toBe(2);
    expect(silent.err).toContain("--yes");
    expect([readFileSync(path, "utf8"), backups()]).toEqual([OLD, []]);
  });

  test("a second run has nothing to do", async () => {
    await run({ yes: true });
    const again = await run({ yes: true });
    expect([again.code, again.out, backups().length]).toEqual([0, "nothing to migrate\n", 1]);
  });

  test("the backup is made BEFORE the write; if it fails, nothing is written", async () => {
    const calls: string[] = [];
    const tracing: ConfigFs = {
      ...nodeConfigFs,
      createNew: (p, t) => {
        calls.push("backup");
        nodeConfigFs.createNew(p, t);
      },
      rename: (from, to) => {
        calls.push("rename");
        nodeConfigFs.rename(from, to);
      },
    };
    await run({ yes: true, fs: tracing });
    expect(calls).toEqual(["backup", "rename"]);

    writeFileSync(path, OLD);
    // The backup of the first run is still there: same second, same name.
    const clash = await run({ yes: true });
    expect(clash.code).toBe(1);
    expect(clash.err).toContain("Couldn't make the backup");
    expect(readFileSync(path, "utf8")).toBe(OLD);
  });

  test("the file changed while the question was open: refused, their edit kept", async () => {
    const edited = '{ "maxIterations": 99 }\n';
    const result = await run({
      ask: async () => {
        writeFileSync(path, edited);
        return "y";
      },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain("changed");
    expect(readFileSync(path, "utf8")).toBe(edited);
    expect(backups()).toEqual([]);
  });

  test("no file at all: nothing to migrate, and none is created", async () => {
    rmSync(path);
    expect((await run({ yes: true })).out).toBe("nothing to migrate\n");
    expect(existsSync(path)).toBe(false);
  });

  test("the arguments: `migrate` alone, with --yes; no key, profile or JSON", () => {
    const parse = (words: string[], flags: [string, string][] = [], bools: string[] = []) =>
      parseConfigArgs(words, new Map(flags), new Set(bools));
    expect(parse(["migrate"], [], ["yes"])).toEqual({
      ok: true,
      op: { kind: "migrate" },
      json: false,
      yes: true,
    });
    expect(parse(["migrate", "x"]).ok).toBe(false);
    expect(parse(["migrate"], [["profile", "p"]]).ok).toBe(false);
    expect(parse(["migrate"], [], ["json"]).ok).toBe(false);
  });
});

describe("the old-format notice", () => {
  test("said for an old-format file, once, and never for the new format", () => {
    expect(configNotices({ autoTitle: true, oldShape: true })).toEqual([OLD_SHAPE_NOTICE]);
    expect(configNotices({ autoTitle: true })).toEqual([]);
  });

  test("ignored config keys add up to two lines, none when there are none", () => {
    const notices = configNotices({
      autoTitle: true,
      ignoredConfigKeys: [
        { path: "beta.futureToggle", security: false },
        { path: "desktop.futureSec", security: true },
      ],
    });
    expect(notices.length).toBe(2);
    expect(notices[0]).toContain("beta.futureToggle");
    expect(String(notices[1]).startsWith("⚠")).toBe(true);
    expect(configNotices({ autoTitle: true, ignoredConfigKeys: [] })).toEqual([]);
  });
});
