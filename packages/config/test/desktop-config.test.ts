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

// docs/feat/never-capture-origins.md OD1/T3, moved to the browser plugin's own key
// by browser-asks-simplify R2-4 / R3-3: file or profile, this host; config keeps
// only the person's entries (the built-in vault list is the browser's, added there).
describe("browser.neverCaptureOrigins", () => {
  // Mutation: merging the vault list back into config → it appears here → red.
  test("the person's entries, as written; `[]` and unset are empty", () => {
    expect(resolve({}).browser.neverCaptureOrigins).toEqual([]);
    expect(resolve({ browser: { neverCaptureOrigins: [] } }).browser.neverCaptureOrigins).toEqual(
      [],
    );
    expect(
      resolve({
        browser: { neverCaptureOrigins: ["bank.example", "https://*.notes.example"] },
      }).browser.neverCaptureOrigins,
    ).toEqual(["bank.example", "https://*.notes.example"]);
    expect(resolve({}).sources.browserNeverCaptureOrigins).toBe("default");
    expect(
      resolve({ browser: { neverCaptureOrigins: [] } }).sources.browserNeverCaptureOrigins,
    ).toBe("file");
  });

  // Mutation: appending without a key → the same site appears twice → red.
  test("an entry already written is not repeated (scheme, case, trailing dot)", () => {
    expect(
      resolve({
        browser: {
          neverCaptureOrigins: ["HTTPS://Bank.Example.", "bank.example", "notes.example"],
        },
      }).browser.neverCaptureOrigins,
    ).toEqual(["HTTPS://Bank.Example.", "notes.example"]);
  });

  // OD1: a silently dropped entry would look protected and not be. Mutation:
  // filtering invalid entries out instead of refusing → red.
  test("an invalid entry is a config error naming it", () => {
    for (const bad of ["https://x.example/vault", "*.com", "*", "not a host"]) {
      const parsed = FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: [bad] } });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.map((i) => i.message).join(" ")).toContain(bad);
      }
    }
    // A profile's own entry is checked too, even when it is not selected.
    const profiled = FileConfigSchema.safeParse({
      profiles: { p: { browser: { neverCaptureOrigins: ["*.com"] } } },
    });
    expect(profiled.success).toBe(false);
  });

  test("a strict section: an array of strings only", () => {
    expect(
      FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: ["a.example"] } }).success,
    ).toBe(true);
    expect(
      FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: "a.example" } }).success,
    ).toBe(false);
    expect(FileConfigSchema.safeParse({ browser: { neverCaptureOrigins2: [] } }).success).toBe(
      false,
    );
  });

  // Review round 1, finding 6: the hub's hello refuses > 500 entries of > 300
  // chars, so an UNCAPPED config made a valid file a `bad hello` that killed
  // every browser tool. The config schema carries the same caps (Files item 3).
  test("the caps the hub hello enforces are the config's own", () => {
    const many = Array.from({ length: 501 }, (_, i) => `s${i}.example`);
    const over = FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: many } });
    expect(over.success).toBe(false);
    expect(
      FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: many.slice(0, 500) } }).success,
    ).toBe(true);
    expect(
      FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: [`${"a".repeat(301)}.test`] } })
        .success,
    ).toBe(false);
    expect(
      FileConfigSchema.safeParse({ browser: { neverCaptureOrigins: [`${"a".repeat(290)}.test`] } })
        .success,
    ).toBe(true);
    // A profile's own list is capped too.
    const profiled = FileConfigSchema.safeParse({
      profiles: { p: { browser: { neverCaptureOrigins: many } } },
    });
    expect(profiled.success).toBe(false);
  });

  test("a profile replaces the person's list; the defaults still apply", () => {
    const applied = applyProfile(
      {
        browser: { neverCaptureOrigins: ["bank.example"] },
        profiles: { p: { browser: { neverCaptureOrigins: ["notes.example"] } } },
      },
      "p",
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.config.browser?.neverCaptureOrigins).toEqual(["notes.example"]);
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
