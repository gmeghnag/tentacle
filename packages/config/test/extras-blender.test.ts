/**
 * The in-tree `extras/blender` package (docs/eval/blender-tool.md, T1): it is
 * a valid package whose one skill reaches the model through the real package
 * load + skill scan, stays small, teaches the look-and-present loop and never
 * asks for an always-allow rule.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPackage } from "../src/packages.ts";
import { scanSkills } from "../src/skills-scan.ts";
import { splitFrontmatter } from "../src/skills.ts";

const PACKAGE_DIR = join(import.meta.dir, "..", "..", "..", "extras", "blender");

describe("extras/blender package", () => {
  test("is a valid package named blender whose skills dir is found", async () => {
    // Installed as `<configDir>/packages/blender`: the dir name must match.
    const loaded = await loadPackage(PACKAGE_DIR, "blender");
    if ("error" in loaded) {
      throw new Error(`package rejected: ${loaded.error}`);
    }
    expect(loaded.info.name).toBe("blender");
    expect(loaded.info.skillsDir).toBe(join(PACKAGE_DIR, "skills"));
  });

  test("contributes exactly one valid skill, blender, with its notes file", async () => {
    const { candidates, diagnostics } = await scanSkills([
      { path: join(PACKAGE_DIR, "skills"), scope: "user" },
    ]);
    expect(diagnostics).toEqual([]);
    expect(candidates.map((s) => s.name)).toEqual(["blender"]);
    const skill = candidates[0];
    if (skill === undefined) {
      throw new Error("no skill");
    }
    expect(skill.modelInvocable).toBe(true);
    expect(skill.files).toContain("notes-5x.md");
    expect(skill.files).toContain("run.py");
  });

  test("body is small, teaches the view/present loop and never asks for always-allow", () => {
    const text = readFileSync(join(PACKAGE_DIR, "skills", "blender", "SKILL.md"), "utf8");
    const { body } = splitFrontmatter(text);
    expect(body.length).toBeLessThanOrEqual(8000);
    for (const word of ["present", "image_view", "fs_read", "fs_write", "fs_edit", "--version"]) {
      expect(body).toContain(word);
    }
    // The only mention of "always" is the warning NOT to ask for it.
    const asks = body
      .split("\n")
      .filter((line) => /always[- ]allow/i.test(line))
      .filter((line) => !/\b(never|do not|don't)\b/i.test(line));
    expect(asks).toEqual([]);
  });

  test("the notes stay small enough to read in one go", () => {
    const notes = readFileSync(join(PACKAGE_DIR, "skills", "blender", "notes-5x.md"), "utf8");
    expect(notes.length).toBeLessThanOrEqual(8000);
    expect(notes).toContain("fcurves");
  });
});
