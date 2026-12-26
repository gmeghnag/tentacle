import { describe, expect, test } from "bun:test";
import { DEFAULT_TOKEN_RATE } from "@tentacle/core";
import { keyDoc } from "../src/key-docs.ts";
import { applyProfile } from "../src/profile.ts";
import { resolveConfig } from "../src/resolve.ts";
import { FileConfigSchema } from "../src/schema.ts";

// `tui.tokenRate` (docs/feat/tui-tokens-per-second.md): live | summary | both |
// off, default `both` (DEFAULT_TOKEN_RATE, applied where the TUI is launched). LAPTOP-ONLY display.
describe("tui.tokenRate", () => {
  test("the four values are accepted in the file and in a profile; anything else is an error", () => {
    for (const tokenRate of ["live", "summary", "both", "off"]) {
      expect(FileConfigSchema.safeParse({ tui: { tokenRate } }).success).toBe(true);
      expect(FileConfigSchema.safeParse({ profiles: { p: { tui: { tokenRate } } } }).success).toBe(
        true,
      );
    }
    expect(FileConfigSchema.safeParse({ tui: { tokenRate: "on" } }).success).toBe(false);
    expect(FileConfigSchema.safeParse({ tui: { tokenRate: true } }).success).toBe(false);
    expect(FileConfigSchema.safeParse({ tui: { tokenRate: "Live" } }).success).toBe(false);
  });

  test("resolved from the file and merged per key by a profile; absent when unset", () => {
    const file = FileConfigSchema.parse({
      tui: { theme: "dark", tokenRate: "live" },
      profiles: { p: { tui: { tokenRate: "both" } } },
    });
    expect(resolveConfig({ fileConfig: file, env: {}, defaultCwd: "/w" }).tui).toEqual({
      theme: "dark",
      tokenRate: "live",
    });
    const p = applyProfile(file, "p");
    expect(p.ok && p.config.tui).toEqual({ theme: "dark", tokenRate: "both" });
    expect("tui" in resolveConfig({ fileConfig: {}, env: {}, defaultCwd: "/w" })).toBe(false);
  });

  test("the key is documented: default both (the shared constant), never carried to a pod", () => {
    const doc = keyDoc("tui.tokenRate");
    expect(doc).toBeDefined();
    expect(doc?.carried).toBe("no");
    expect(doc && "default" in doc ? doc.default?.() : undefined).toBe(DEFAULT_TOKEN_RATE);
    expect(DEFAULT_TOKEN_RATE).toBe("both");
  });
});
