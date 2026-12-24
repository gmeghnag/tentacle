/**
 * docs/feat/decision-guard.md D4: a repo can never choose the guard. The keys
 * have no env override, count only in the person's own file (a folder's `.env`
 * choosing the config drops them, with a notice), and an invalid value is a
 * refusal: no guard, never a weaker one.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEY_DOCS, loadConfig, planDecision, refusedKeyNotices } from "../src/index.ts";

const GUARD = '{ "maxIterations": 7, "decision": { "url": "http://127.0.0.1:1/decide" } }';

describe("the keys", () => {
  test("no decision.* / guard.* key has an env override, and none is carried", () => {
    const keys = Object.entries(KEY_DOCS).filter(([p]) => /^(decision|guard)(\.|$)/.test(p));
    expect(keys.length).toBe(9);
    for (const [path, doc] of keys) {
      expect({ path, env: doc.env, carried: doc.carried, scope: doc.scope }).toEqual({
        path,
        env: undefined,
        carried: "no",
        scope: "user",
      });
    }
  });

  test("allowAt below 0.8 or above 1 is refused: no guard (fail-closed)", () => {
    for (const allowAt of [0.79, 0, 1.01]) {
      const plan = planDecision(
        { decision: { url: "http://x/d" }, guard: { allowAt } },
        "/c",
        undefined,
      );
      expect(plan.config).toBeUndefined();
      expect(plan.unavailable).toBe("invalid");
      expect(plan.refused.map((r) => r.path)).toEqual(["guard.allowAt"]);
    }
    const ok = planDecision(
      { decision: { url: "http://x/d" }, guard: { allowAt: 0.8 } },
      "/c",
      undefined,
    );
    expect(ok.config?.allowAt).toBe(0.8);
  });

  test("apiKey beside apiKeyCommand is refused", () => {
    const plan = planDecision(
      { decision: { url: "https://x/d", apiKey: "k", apiKeyCommand: "echo k" } },
      "/c",
      undefined,
    );
    expect(plan.config).toBeUndefined();
    expect(plan.refused.map((r) => r.path)).toEqual(["decision.apiKey"]);
  });

  test("a key over plain http is accepted to any host, as for the providers (owner 2026-12-24)", () => {
    for (const keyed of [{ apiKey: "k" }, { apiKeyCommand: "echo k" }]) {
      const plan = planDecision(
        { decision: { url: "http://gpu.lan:8080/d", ...keyed } },
        "/c",
        undefined,
      );
      expect(plan.refused).toEqual([]);
      expect(plan.unavailable).toBeUndefined();
      expect(plan.config?.url).toBe("http://gpu.lan:8080/d");
    }
  });

  test("every refusal says what to fix; the decision.url that is not set is one (docs/fix/guard-unavailable-notice.md)", () => {
    const unset = planDecision({ decision: { model: "m" } }, "/c", undefined);
    expect(unset.config).toBeUndefined();
    expect(unset.unavailable).toBe("invalid");
    expect(unset.refused).toMatchObject([{ path: "decision.url", kind: "invalid" }]);
    expect(unset.refused[0]?.fix).toContain("decision.url");
    // Never raised for someone who set no decision or guard key.
    expect(planDecision({}, "/c", undefined)).toEqual({ refused: [] });
    for (const plan of [
      planDecision(
        { decision: { url: "https://x/d", apiKey: "k", apiKeyCommand: "c" } },
        "/c",
        undefined,
      ),
      planDecision({ decision: { url: "https://x/d" }, guard: { allowAt: 0.5 } }, "/c", undefined),
    ]) {
      expect(plan.refused.length).toBe(1);
      expect(plan.refused[0]?.kind).toBe("invalid");
      expect((plan.refused[0]?.fix ?? "").length).toBeGreaterThan(10);
    }
  });

  test("the notices: one line per cause, with the consequence, never the desktop's words", () => {
    const five = planDecision(
      {
        decision: { url: "http://x/d", apiKey: "k", model: "m", timeoutMs: 5 },
        guard: { allowAt: 0.9 },
      },
      "/c/config.jsonc",
      "it is inside the project /p",
    );
    expect(five.refused.length).toBe(5);
    const foreign = refusedKeyNotices(five.refused);
    expect(foreign.length).toBe(1);
    expect(foreign[0]).toContain("it is inside the project /p");
    expect(foreign[0]).toContain("No guardrail runs");
    expect(foreign[0]).not.toContain("per app");
    const bad = planDecision(
      { decision: { url: "https://x/d" }, guard: { allowAt: 0.5 } },
      "/c",
      undefined,
    );
    const lines = refusedKeyNotices(bad.refused);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("guard.allowAt");
    expect(lines[0]).toContain("No guardrail runs");
    expect(lines[0]).toContain("To fix:");
    expect(lines[0]).not.toContain("may not be yours");
    expect(lines[0]).not.toContain("per app");
  });

  test("defaults: timeout 2000, allowAt 0.9, cap 4; unset = absent, silently", () => {
    expect(planDecision({ decision: { url: "http://x/d" } }, "/c", undefined).config).toEqual({
      url: "http://x/d",
      timeoutMs: 2000,
      allowAt: 0.9,
      maxConcurrent: 4,
    });
    expect(planDecision({}, "/c", undefined)).toEqual({ refused: [] });
  });
});

describe("the load", () => {
  let root: string;
  let home: string;
  let repo: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "decision-config-")));
    home = join(root, "home");
    repo = join(home, "repo");
    await mkdir(join(repo, ".git"), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const load = (env: Record<string, string>, over = {}) =>
    loadConfig({ env: { HOME: home, ...env }, cwd: repo, scaffold: false, ...over });
  const put = async (dir: string, text = GUARD) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "config.jsonc"), text);
  };

  test("the person's own file brings the guard; its key command runs", async () => {
    await put(
      join(home, ".config", "tentacle"),
      '{ "decision": { "url": "http://127.0.0.1:1/d", "apiKeyCommand": "k" } }',
    );
    const config = await load({}, { runCommand: async () => " secret \n" });
    expect(config.decision?.url).toBe("http://127.0.0.1:1/d");
    expect(config.decision?.apiKey).toBe("secret");
    expect(config.refusedConfigKeys).toBeUndefined();
  });

  // Mutation: drop `decisionKeysSet` from the foreign condition → the guard comes
  // from the repo's file → red.
  test("a repo's file (chosen by its .env) brings none, and a start says so", async () => {
    await put(join(repo, "cfg"));
    await writeFile(join(repo, ".env"), "TENTACLE_CONFIG_DIR=./cfg\n");
    const config = await load({ TENTACLE_CONFIG_DIR: join(repo, "cfg") });
    expect(config.decision).toBeUndefined();
    expect(config.decisionUnavailable).toBe("foreign");
    const refused = config.refusedConfigKeys ?? [];
    expect(refused.map((r) => r.path)).toEqual(["decision.url"]);
    expect(refusedKeyNotices(refused).join("\n")).toContain(join(repo, ".env"));
    expect(config.maxIterations).toBe(7);
  });

  test("no variable sets it", async () => {
    await put(join(home, ".config", "tentacle"), "{}");
    const config = await load({
      TENTACLE_DECISION_URL: "http://127.0.0.1:1/d",
      TENTACLE_GUARD_ALLOW_AT: "0",
    });
    expect(config.decision).toBeUndefined();
    expect(config.decisionUnavailable).toBeUndefined();
  });

  test("a failing key command leaves the guard unavailable, never the start stopped", async () => {
    await put(
      join(home, ".config", "tentacle"),
      '{ "decision": { "url": "http://127.0.0.1:1/d", "apiKeyCommand": "k" } }',
    );
    const config = await load({}, { runCommand: async () => "" });
    expect(config.decision).toBeUndefined();
    expect(config.decisionUnavailable).toBe("invalid");
    const lines = refusedKeyNotices(config.refusedConfigKeys ?? []);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("decision.apiKeyCommand");
    expect(lines[0]).toContain("To fix:");
  });

  test("a pod daemon never has it", async () => {
    await put(join(home, ".config", "tentacle"));
    expect((await load({}, { podDaemon: true })).decision).toBeUndefined();
  });
});
