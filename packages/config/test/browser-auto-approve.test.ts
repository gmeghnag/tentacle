import { describe, expect, test } from "bun:test";
import { keyDoc } from "../src/key-docs.ts";
import { PROFILE_KEY_SCOPE } from "../src/profile-session.ts";
import { applyProfile } from "../src/profile.ts";
import { resolveConfig } from "../src/resolve.ts";
import { FileConfigSchema } from "../src/schema.ts";

// `browser.autoApprove` (docs/feat/browser-auto-approve.md D1): a host-only
// setting, settable per profile, unset = off.
describe("browser.autoApprove", () => {
  test("the three values are accepted at top level and in a profile; anything else is an error", () => {
    // Mutation: drop `browser` from the schema → every `success` below is false.
    for (const autoApprove of ["off", "navigation", "navigation+forms"]) {
      expect(FileConfigSchema.safeParse({ browser: { autoApprove } }).success).toBe(true);
      expect(
        FileConfigSchema.safeParse({ profiles: { p: { browser: { autoApprove } } } }).success,
      ).toBe(true);
    }
    for (const bad of ["on", "forms", true, "Navigation"]) {
      expect(FileConfigSchema.safeParse({ browser: { autoApprove: bad } }).success).toBe(false);
    }
    // Strict: a typo is an error, never silently ignored.
    expect(FileConfigSchema.safeParse({ browser: { autoapprove: "navigation" } }).success).toBe(
      false,
    );
  });

  test("resolve passes it through; a profile's value wins; unset stays unset", () => {
    const parsed = FileConfigSchema.safeParse({
      browser: { autoApprove: "navigation" },
      profiles: { web: { browser: { autoApprove: "navigation+forms" } } },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const at = (profile: string | undefined) => {
      const applied = applyProfile(parsed.data, profile);
      if (!applied.ok) throw new Error(applied.reason);
      return resolveConfig({ fileConfig: applied.config, env: {}, defaultCwd: "/w" }).browser;
    };
    expect(at(undefined)).toEqual({ autoApprove: "navigation" });
    expect(at("web")).toEqual({ autoApprove: "navigation+forms" });
    expect(resolveConfig({ fileConfig: {}, env: {}, defaultCwd: "/w" }).browser).toBeUndefined();
  });

  test("documented: never carried, default off, a session-scope profile key", () => {
    const doc = keyDoc("browser.autoApprove");
    expect(doc?.carried).toBe("no");
    expect(doc?.default?.()).toBe("off");
    expect(PROFILE_KEY_SCOPE.browser).toBe("session");
  });
});
