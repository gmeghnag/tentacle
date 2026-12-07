import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONFIG_FILENAME,
  ConfigError,
  ignoredKeyNotices,
  loadConfig,
  objectKeysAt,
  parseConfigTolerant,
  planConfigEdit,
  typoOf,
  validateFileConfig,
} from "../src/index.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "unknown-keys-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const baseEnv = () => ({
  HOME: dir,
  TENTACLE_MODEL: "m",
  TENTACLE_BASE_URL: "http://127.0.0.1:1/v1",
});

async function load(body: unknown) {
  const configDir = await mkdtemp(join(dir, "c-"));
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(body), "utf8");
  return loadConfig({ env: baseEnv(), configDir, cwd: "/launch", scaffold: false });
}

describe("an unknown key a newer tentacle wrote", () => {
  test("loads, the value is stripped and the path reported", async () => {
    const cfg = await load({ beta: { compactShell: true, futureToggle: true } });
    expect(cfg.beta).toEqual({ compactShell: true });
    expect(cfg.ignoredConfigKeys).toEqual([{ path: "beta.futureToggle", security: false }]);
  });

  test("no ignored keys → the field is absent", async () => {
    const cfg = await load({ beta: { compactShell: true } });
    expect(cfg.ignoredConfigKeys).toBeUndefined();
  });

  test("a whole unknown subtree is ONE ignored path", async () => {
    const cfg = await load({ futureTop: { a: 1, b: { c: 2 } } });
    expect(cfg.ignoredConfigKeys).toEqual([{ path: "futureTop", security: false }]);
  });

  test("security sections are flagged (nested, profile, union branches)", async () => {
    const cfg = await load({
      desktop: { neverCaptureRegex: [".*"] },
      profiles: { p: { desktop: { futureQ: 1 } } },
      mcpServers: { fs: { command: "x", futureZ: 1 } },
      model: { baseURL: "http://127.0.0.1:1/v1", model: "m", futureY: 1 },
    });
    expect(cfg.ignoredConfigKeys?.map((key) => key.path).sort()).toEqual([
      "desktop.neverCaptureRegex",
      "mcpServers.fs.futureZ",
      "model.futureY",
      "profiles.p.desktop.futureQ",
    ]);
    expect(cfg.ignoredConfigKeys?.every((key) => key.security)).toBe(true);
    const [notice] = ignoredKeyNotices(cfg.ignoredConfigKeys ?? []);
    expect(notice?.startsWith("⚠")).toBe(true);
    expect(notice).toContain("desktop.neverCaptureRegex");
    expect(notice).toContain("NOT applied");
  });

  test("an unknown field of a hook stays an error (root and profile), never stripped", () => {
    const hook = { event: "tool_call", command: "echo", onlyPaths: ["src/**"] };
    for (const raw of [{ hooks: [hook] }, { profiles: { p: { hooks: [hook] } } }]) {
      const parsed = parseConfigTolerant(raw);
      expect(parsed.ok).toBe(false);
      expect(parsed.ignored).toEqual([]);
      if (!parsed.ok) {
        expect(parsed.issues.some((i) => i.message.includes("onlyPaths"))).toBe(true);
      }
    }
  });

  test("the input value is never mutated", () => {
    const raw = { beta: { futureToggle: true } };
    parseConfigTolerant(raw);
    expect(raw).toEqual({ beta: { futureToggle: true } });
  });
});

describe("what stays an error", () => {
  test("a typo names the key it misspells", async () => {
    await expect(load({ desktop: { liveVidoe: true } })).rejects.toThrow(
      /desktop\.liveVidoe.*did you mean liveVideo/,
    );
    await expect(load({ modle: "x" })).rejects.toThrow(/modle.*did you mean model\?/);
    await expect(load({ skills: { builtins: {} } })).rejects.toThrow(/did you mean builtin\?/);
  });

  test("a known key with a wrong type still errors", async () => {
    await expect(load({ desktop: { liveVideo: "yes" } })).rejects.toBeInstanceOf(ConfigError);
  });

  test("an ignored key does not hide another error", async () => {
    await expect(load({ desktop: { futureX: 1 }, rm: "yes" })).rejects.toThrow(/boolean/);
  });

  test("a typo next to a new key: the typo is the error", async () => {
    await expect(load({ beta: { futureToggle: true }, desktop: { liveVidoe: 1 } })).rejects.toThrow(
      /liveVidoe/,
    );
  });

  test("a root-only key under a profile is misplaced, not new", async () => {
    await expect(load({ profiles: { p: { providers: {} } } })).rejects.toThrow(
      /profiles\.p\.providers.*top level/,
    );
  });

  test("the removed `cwd` keeps its hint", async () => {
    await expect(load({ cwd: "/x" })).rejects.toThrow(/`cwd` was removed/);
    await expect(load({ profiles: { p: { cwd: "/x" } } })).rejects.toThrow(/`cwd` was removed/);
  });
});

describe("helpers", () => {
  test("typoOf boundaries", () => {
    expect(typoOf("tm", ["rm"])).toBeUndefined();
    expect(typoOf("RM", ["rm"])).toBe("rm");
    expect(typoOf("mode", ["model"])).toBe("model");
    expect(typoOf("builtins", ["builtin"])).toBe("builtin");
    expect(typoOf("liveVidoe", ["liveVideo"])).toBe("liveVideo");
    expect(typoOf("futureToggle", ["compactShell"])).toBeUndefined();
    expect(typoOf("abcdef", ["abcxyz"])).toBeUndefined();
  });

  test("objectKeysAt: root, section, record, array, union, unknown", () => {
    expect(objectKeysAt([])).toContain("model");
    expect(objectKeysAt(["desktop"])).toContain("liveVideo");
    expect(objectKeysAt(["mcpServers", "any"])).toContain("command");
    expect(objectKeysAt(["hooks", 0])).toContain("event");
    expect(objectKeysAt(["model"])).toContain("baseURL");
    expect(objectKeysAt(["profiles", "p"])).toContain("desktop");
    expect(objectKeysAt(["nope"])).toBeUndefined();
    expect(objectKeysAt(["rm"])).toBeUndefined();
  });

  test("notices: none when empty, `+N more` past five, one line per class", () => {
    expect(ignoredKeyNotices([])).toEqual([]);
    const many = Array.from({ length: 7 }, (_, i) => ({ path: `k${i}`, security: false }));
    const [line] = ignoredKeyNotices(many);
    expect(line).toContain("k4");
    expect(line).not.toContain("k5");
    expect(line).toContain("+2 more");
    expect(ignoredKeyNotices([...many, { path: "desktop.x", security: true }]).length).toBe(2);
  });
});

describe("config edits (D7)", () => {
  const withFuture = `{ "beta": { "futureToggle": true } }`;

  test("a file that already has an ignored key stays editable, the key kept", () => {
    expect(validateFileConfig({ beta: { futureToggle: true } }, ["beta.futureToggle"]).ok).toBe(
      true,
    );
    const plan = planConfigEdit({
      text: withFuture,
      segments: ["maxIterations"],
      op: { kind: "set", value: 5 },
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.text).toContain("futureToggle");
    }
  });

  test("an edit that ADDS an ignored key is refused", () => {
    const refused = planConfigEdit({
      text: `{ "model": { "baseURL": "http://127.0.0.1:1/v1", "model": "m" } }`,
      segments: ["model"],
      op: { kind: "set", value: { baseURL: "http://127.0.0.1:1/v1", model: "m", futureY: 1 } },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toContain("model.futureY");
    }
  });
});
