/**
 * `desktop.neverCapture` (docs/feat/desktop-control-d1.md E, orchestrator
 * decision 4): the password-manager defaults are always in force; the person's
 * list EXTENDS them and can never remove one. A strict section, file-only.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_NEVER_CAPTURE } from "../src/defaults.ts";
import { applyProfile, resolveConfig } from "../src/index.ts";
import { FileConfigSchema } from "../src/schema.ts";

const resolve = (fileConfig: Parameters<typeof resolveConfig>[0]["fileConfig"]) =>
  resolveConfig({ fileConfig, env: {}, defaultCwd: "/work" });

describe("desktop.liveVideo (owner 2026-12-17: the every-2-s report is opt-in)", () => {
  // Mutation: read a bare `true` as diagnostics on → the default-ish second
  // expectation fails → red.
  test("absent is off; `true` is live video with the report OFF", () => {
    expect(resolve({}).desktop.liveVideo).toBe(false);
    expect(resolve({}).desktop.liveVideoDiagnostics).toBe(false);
    const on = resolve({ desktop: { liveVideo: true } });
    expect(on.desktop.liveVideo).toBe(true);
    expect(on.desktop.liveVideoDiagnostics).toBe(false);
  });

  // Mutation: resolve the object form as off → live video never turns on → red.
  test("`{ diagnostics: true }` is live video with the report on; the section is strict", () => {
    const on = resolve({ desktop: { liveVideo: { diagnostics: true } } });
    expect(on.desktop.liveVideo).toBe(true);
    expect(on.desktop.liveVideoDiagnostics).toBe(true);
    expect(FileConfigSchema.safeParse({ desktop: { liveVideo: {} } }).success).toBe(true);
    expect(
      FileConfigSchema.safeParse({ desktop: { liveVideo: { diagnostic: true } } }).success,
    ).toBe(false);
  });
});

describe("desktop.neverCapture", () => {
  // Mutation: resolving `[]` for an absent key → the password managers would be
  // captured → red.
  test("the defaults are in force with no config at all", () => {
    expect(resolve({}).desktop.neverCapture).toEqual([...DEFAULT_NEVER_CAPTURE]);
    expect(DEFAULT_NEVER_CAPTURE).toContain("1Password");
    expect(DEFAULT_NEVER_CAPTURE).toContain("Keychain Access");
    expect(resolve({}).sources.desktopNeverCapture).toBe("default");
  });

  // Mutation: REPLACING the defaults with the user's list → `[]` silently drops
  // the password-manager protection → red (decision 4).
  test("an empty list keeps every default", () => {
    expect(resolve({ desktop: { neverCapture: [] } }).desktop.neverCapture).toEqual([
      ...DEFAULT_NEVER_CAPTURE,
    ]);
  });

  test("the person's entries are added to the defaults", () => {
    const list = resolve({ desktop: { neverCapture: ["Signal", "Notes"] } }).desktop.neverCapture;
    expect(list).toContain("Signal");
    expect(list).toContain("Notes");
    for (const name of DEFAULT_NEVER_CAPTURE) expect(list).toContain(name);
    expect(list.length).toBe(DEFAULT_NEVER_CAPTURE.length + 2);
  });

  // Mutation: no de-duplication → a default repeated by the person appears twice
  // in the listing's count and in the matching table → red.
  test("a name already in the defaults is not repeated (any spelling of the case)", () => {
    const list = resolve({ desktop: { neverCapture: ["1password", " 1Password "] } }).desktop
      .neverCapture;
    expect(list.filter((n) => n.toLowerCase() === "1password")).toEqual(["1Password"]);
    expect(list.length).toBe(DEFAULT_NEVER_CAPTURE.length);
  });

  test("a strict section: an unknown key is refused", () => {
    expect(FileConfigSchema.safeParse({ desktop: { neverCapture: ["Signal"] } }).success).toBe(
      true,
    );
    expect(FileConfigSchema.safeParse({ desktop: { neverCapture: "Signal" } }).success).toBe(false);
    expect(FileConfigSchema.safeParse({ desktop: { neverCapture2: [] } }).success).toBe(false);
    expect(FileConfigSchema.safeParse({ desktop: { helperPath: "/x" } }).success).toBe(false);
  });

  test("a profile merges over the base (the resolved list still extends the defaults)", () => {
    const applied = applyProfile(
      {
        desktop: { neverCapture: ["Signal"] },
        profiles: { p: { desktop: { neverCapture: ["Slack"] } } },
      },
      "p",
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.config.desktop?.neverCapture).toEqual(["Slack"]);
  });
});

// docs/feat/live-lv1c.md: EXPERIMENTAL, off by default, file-only, never carried.
describe("desktop.liveVideo", () => {
  test("off by default; `true` in the file turns it on", () => {
    expect(resolve({}).desktop.liveVideo).toBe(false);
    expect(resolve({}).sources.desktopLiveVideo).toBe("default");
    const on = resolve({ desktop: { liveVideo: true } });
    expect(on.desktop.liveVideo).toBe(true);
    expect(on.sources.desktopLiveVideo).toBe("file");
  });

  test("strict: a boolean only", () => {
    expect(FileConfigSchema.safeParse({ desktop: { liveVideo: true } }).success).toBe(true);
    expect(FileConfigSchema.safeParse({ desktop: { liveVideo: "yes" } }).success).toBe(false);
  });
});
