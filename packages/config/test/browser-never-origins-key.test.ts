/**
 * docs/feat/browser-asks-simplify.md R2-4 / R3-3 (S8): the browser plugin's sites
 * are its own key, `browser.neverCaptureOrigins`; `desktop.neverCaptureOrigins`
 * is deprecated and IGNORED (the desktop knows no sites, and the browser never
 * reads a desktop key). Nothing is copied. Config keeps only the person's
 * entries: the built-in vault list is the browser's own. Each test names its
 * mutation.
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

const DEPRECATED =
  "desktop.neverCaptureOrigins is deprecated and ignored: the desktop no longer reads sites. Sites for the browser plugin go in browser.neverCaptureOrigins (the password-vault sites are always in).";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "browser-origins-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function load(file: unknown, profile?: string) {
  const configDir = await mkdtemp(join(dir, "c-"));
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(file), "utf8");
  return loadConfig({
    env: {
      HOME: dir,
      TENTACLE_MODEL: "m",
      TENTACLE_BASE_URL: "http://127.0.0.1:1/v1",
      ...(profile !== undefined ? { TENTACLE_PROFILE: profile } : {}),
    },
    configDir,
    cwd: "/launch",
    scaffold: false,
  });
}

describe("desktop.neverCaptureOrigins: deprecated and ignored", () => {
  test("a file with only the old key starts; the notice; neither scope gets its entries", async () => {
    // Mutation: copy the old key into the browser's → the browser gets `bank.example`.
    const loaded = await load({ desktop: { neverCaptureOrigins: ["bank.example"] } });
    expect(loaded.browser.neverCaptureOrigins).toEqual([]);
    expect("neverCaptureOrigins" in loaded.desktop).toBe(false);
    expect(ignoredKeyNotices(loaded.ignoredConfigKeys ?? [])).toEqual([DEPRECATED]);
  });

  test("an entry that is not a site no longer refuses a start (the value is ignored)", async () => {
    // Mutation: keep validating the old key → «is not a site», the start refused.
    const loaded = await load({ desktop: { neverCaptureOrigins: ["https://x/vault", "*"] } });
    expect(loaded.browser.neverCaptureOrigins).toEqual([]);
  });

  test("root and profile: stripped, reported with the deprecation sentence", () => {
    const parsed = parseConfigTolerant({
      desktop: { neverCaptureOrigins: ["a.example"], neverCapture: ["Vault"] },
      profiles: { p: { desktop: { neverCaptureOrigins: ["b.example"] } } },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.desktop).toEqual({ neverCapture: ["Vault"] });
    expect(ignoredKeyNotices(parsed.ignored)).toEqual([
      DEPRECATED,
      DEPRECATED.replace("desktop.", "profiles.p.desktop."),
    ]);
  });

  test("`config set` of it refuses with the same sentence; nothing written", () => {
    // Mutation: no deprecated entry in the table → accepted.
    for (const segments of [
      ["desktop", "neverCaptureOrigins"],
      ["profiles", "p", "desktop", "neverCaptureOrigins"],
    ]) {
      const plan = planConfigEdit({
        text: "{}",
        segments,
        op: { kind: "set", value: ["bank.example"] },
      });
      expect(plan.ok).toBe(false);
      if (!plan.ok)
        expect(plan.error).toBe(
          segments.length === 2
            ? DEPRECATED
            : DEPRECATED.replace("desktop.", "profiles.p.desktop."),
        );
    }
  });

  test("documented as deprecated and ignored, never as a list the desktop reads", () => {
    expect(keyDoc("desktop.neverCaptureOrigins")).toBeUndefined();
    const wholePc = keyDoc("desktop.wholePc")?.details ?? "";
    expect(wholePc).not.toContain("neverCaptureOrigins");
  });
});

describe("browser.neverCaptureOrigins: the browser plugin's own sites", () => {
  test("resolved as the person wrote them, de-duplicated; the built-in vault list is not config's", async () => {
    // Mutation: merge the defaults back into config → `vault.bitwarden.com` appears here.
    const loaded = await load({
      browser: {
        neverCaptureOrigins: ["bank.example", "https://BANK.example.", "*.corp.example:8443"],
      },
    });
    expect(loaded.browser.neverCaptureOrigins).toEqual(["bank.example", "*.corp.example:8443"]);
    expect(loaded.sources?.browserNeverCaptureOrigins).toBe("file");
  });

  test("unset: no entries, source default", async () => {
    const loaded = await load({});
    expect(loaded.browser.neverCaptureOrigins).toEqual([]);
    expect(loaded.sources?.browserNeverCaptureOrigins).toBe("default");
  });

  test("a profile sets it", async () => {
    const loaded = await load(
      { profiles: { web: { browser: { neverCaptureOrigins: ["shop.example"] } } } },
      "web",
    );
    expect(loaded.browser.neverCaptureOrigins).toEqual(["shop.example"]);
  });

  test("an entry that is not a site is a config error naming the new key", async () => {
    // Mutation: drop the per-entry check → a dropped entry that looks protected.
    await expect(load({ browser: { neverCaptureOrigins: ["https://x/vault"] } })).rejects.toThrow(
      'browser.neverCaptureOrigins: "https://x/vault" is not a site',
    );
  });

  test("beside the retired browser.autoApprove: the retired one reported, the new one kept", async () => {
    // Mutation: keep `retiredKeyOf`/the strip per SECTION → the whole `browser` goes.
    const loaded = await load({
      browser: { autoApprove: "navigation", neverCaptureOrigins: ["bank.example"] },
    });
    expect(loaded.browser.neverCaptureOrigins).toEqual(["bank.example"]);
    expect(ignoredKeyNotices(loaded.ignoredConfigKeys ?? [])).toEqual([
      "`browser.autoApprove` was removed: /auto-accept now covers the browser (its value is ignored)",
    ]);
  });

  test("`config set browser.neverCaptureOrigins` works, also in a file holding the retired key", () => {
    for (const text of ["{}", `{ "browser": { "autoApprove": "off" } }`]) {
      const plan = planConfigEdit({
        text,
        segments: ["browser", "neverCaptureOrigins"],
        op: { kind: "set", value: ["bank.example"] },
      });
      expect(plan.ok).toBe(true);
      if (plan.ok) expect(plan.text).toContain("bank.example");
    }
  });

  test("documented: the browser plugin only, the vault list in words, no computed default", () => {
    // Mutation: document it as the desktop's too, or default it to the vault list → red.
    const doc = keyDoc("browser.neverCaptureOrigins");
    expect(doc?.details).toContain("The browser plugin only");
    expect(doc?.details).toContain("password-manager vaults is ALWAYS in force");
    expect(doc?.default?.()).toEqual([]);
  });
});
