/**
 * docs/feat/browser-asks-simplify.md D8 (S3): `browser.autoApprove` is RETIRED.
 * An old file still starts: the key is stripped, never honoured, and said once
 * at start-up; `config set` of it refuses with the same sentence; an empty
 * `browser: {}` left behind is stripped silently. Each test names its mutation.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONFIG_FILENAME,
  ignoredKeyNotices,
  keyDoc,
  loadConfig,
  parseConfigTolerant,
  planConfigEdit,
} from "../src/index.ts";

const NOTICE =
  "`browser.autoApprove` was removed: /auto-accept now covers the browser (its value is ignored)";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "retired-keys-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("an old file with browser.autoApprove", () => {
  test("parses: the key is stripped, reported as retired (root and profile)", () => {
    // Mutation: no retired table → `browser` is an unknown key of a newer tentacle (wrong words).
    for (const value of ["off", "navigation", "navigation+forms", "anything"]) {
      const parsed = parseConfigTolerant({
        browser: { autoApprove: value },
        profiles: { web: { browser: { autoApprove: value } } },
      });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      // Per key (S8): the `browser` section stays, for `browser.neverCaptureOrigins`.
      expect(parsed.config.browser).toEqual({});
      expect(parsed.ignored.map((k) => [k.path, k.retired]).sort()).toEqual([
        ["browser.autoApprove", "/auto-accept now covers the browser"],
        ["profiles.web.browser.autoApprove", "/auto-accept now covers the browser"],
      ]);
    }
  });

  test("the start-up notice is the retired sentence, not «written for a newer tentacle»", () => {
    const parsed = parseConfigTolerant({ browser: { autoApprove: "navigation" } });
    expect(ignoredKeyNotices(parsed.ignored)).toEqual([NOTICE]);
  });

  test("an empty `browser: {}` is stripped silently", () => {
    // Mutation: report the empty section → a notice about nothing.
    const parsed = parseConfigTolerant({ browser: {}, profiles: { p: { browser: {} } } });
    expect(parsed.ok).toBe(true);
    expect(parsed.ignored).toEqual([]);
  });

  test("another key beside it is an ordinary unknown key", () => {
    const parsed = parseConfigTolerant({ browser: { autoApprove: "off", futureKey: 1 } });
    expect(parsed.ok).toBe(true);
    expect(parsed.ignored.map((k) => [k.path, k.retired])).toEqual([
      ["browser.autoApprove", "/auto-accept now covers the browser"],
      ["browser.futureKey", undefined],
    ]);
  });

  test("loadConfig starts, with no browser rule, and reports it", async () => {
    const configDir = await mkdtemp(join(dir, "c-"));
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify({ browser: { autoApprove: "navigation+forms" } }),
      "utf8",
    );
    const loaded = await loadConfig({
      env: { HOME: dir, TENTACLE_MODEL: "m", TENTACLE_BASE_URL: "http://127.0.0.1:1/v1" },
      configDir,
      cwd: "/launch",
      scaffold: false,
    });
    expect(loaded.browser).toEqual({ neverCaptureOrigins: [] });
    expect(ignoredKeyNotices(loaded.ignoredConfigKeys ?? [])).toEqual([NOTICE]);
  });

  test("not documented any more", () => {
    expect(keyDoc("browser.autoApprove")).toBeUndefined();
  });
});

describe("config set", () => {
  test("setting it refuses with the same sentence (root and profile); nothing written", () => {
    // Mutation: let a retired key through `config set` → accepted.
    for (const segments of [
      ["browser", "autoApprove"],
      ["profiles", "web", "browser", "autoApprove"],
      ["browser"],
    ]) {
      const plan = planConfigEdit({
        text: "{}",
        segments,
        op: {
          kind: "set",
          value: segments.length === 1 ? { autoApprove: "navigation" } : "navigation",
        },
      });
      expect(plan.ok).toBe(false);
      if (!plan.ok) expect(plan.error).toContain("/auto-accept now covers the browser");
    }
  });

  test("a file that still has it cannot set it again either", () => {
    // Mutation: drop the early `retiredKeyOf` check in `planConfigEdit` → accepted (the key
    // was already ignored, so the «adds a key» check alone lets it through).
    const plan = planConfigEdit({
      text: `{ "browser": { "autoApprove": "off" } }`,
      segments: ["browser", "autoApprove"],
      op: { kind: "set", value: "navigation" },
    });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.error).toBe(NOTICE);
  });

  test("removing it from a file that has it is allowed", () => {
    const plan = planConfigEdit({
      text: `{ "browser": { "autoApprove": "navigation" }, "maxIterations": 5 }`,
      segments: ["browser"],
      op: { kind: "delete" },
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.text).not.toContain("autoApprove");
  });
});
