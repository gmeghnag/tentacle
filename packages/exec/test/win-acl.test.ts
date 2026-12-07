import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { judgePathPrivate, readAcl } from "../src/index.ts";

/**
 * Real `GetNamedSecurityInfoW` layout check (docs/feat/windows-secrets.md D6,
 * Tests "Native"): a fresh file under the profile is private; the same file
 * after granting Everyone (S-1-1-0) read is not.
 */
describe.skipIf(process.platform !== "win32")("DACL of a path on win32 (native)", () => {
  // The test preload points USERPROFILE at a scratch dir; judge against that.
  const profile = homedir();
  const base = join(profile, ".tentacle-acl-test");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "t-"));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  test("readAcl returns real ACEs for a file", () => {
    const f = join(dir, "own.txt");
    writeFileSync(f, "x");
    const facts = readAcl(f);
    expect(facts.kind).toBe("dacl");
    if (facts.kind === "dacl") {
      expect(facts.aces.length).toBeGreaterThan(0);
      expect(facts.aces.every((a) => /^S-1-/.test(a.sid))).toBe(true);
    }
  });

  test("a private file is private; granting Everyone read makes it not", () => {
    const f = join(dir, "p.txt");
    writeFileSync(f, "x");
    // strip inheritance so the verdict reflects only the ACEs set here
    const strip = Bun.spawnSync([
      "icacls",
      f,
      "/inheritance:r",
      "/grant:r",
      `${process.env.USERNAME}:F`,
    ]);
    expect(strip.exitCode).toBe(0);
    expect(judgePathPrivate(f, profile)).toEqual({ private: true });
    const g = Bun.spawnSync(["icacls", f, "/grant", "*S-1-1-0:R"]);
    expect(g.exitCode).toBe(0);
    const verdict = judgePathPrivate(f, profile);
    expect(verdict.private).toBe(false);
    if (!verdict.private) {
      expect(verdict.broad).toContain("Everyone");
    }
  });

  test("a missing path is an error fact, not a throw", () => {
    expect(readAcl(join(dir, "nope.txt")).kind).toBe("error");
  });
});
