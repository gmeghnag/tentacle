/**
 * docs/feat/windows-platform-core.md D7 — the markers cannot grow quietly.
 *
 * A `posixOnly` marker HIDES a Windows failure, so the set of them is a
 * decision, not a convenience: this test pins how many of each reason exist
 * over every test file (a new one must be added here, on purpose, with its
 * baseline cause), and refuses any OTHER form of win32 skip — a bare
 * `test.skipIf(process.platform === "win32")` beside the helper would bypass it.
 *
 * Non-vacuity: bump one pin by one, or add a bare win32 `skipIf` to a test
 * file, and this goes red (Execution records both runs).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const HELPER = join(ROOT, "scripts", "test", "support", "posix-only.ts");
/** Directories with no test of ours (deps, build output, scratch repros). */
const SKIP_DIRS = new Set(["node_modules", ".git", ".tentacle", "dist", "build", "coverage"]);

/** Every `*.test.ts(x)` in the repo, as repo-relative POSIX paths, sorted. */
function testFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const at = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...testFiles(at));
      continue;
    }
    if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(relative(ROOT, at).split("\\").join("/"));
    }
  }
  return out.sort();
}

/** The markers of one test file: how many, and of which reason. */
function markersIn(source: string, reason: "bin" | "mode"): number {
  return source.match(new RegExp(`posixOnly\\("${reason}"\\)`, "g"))?.length ?? 0;
}

/**
 * A win32 skip written by hand: a `skipIf` whose condition names Windows (or a
 * win32 flag), outside the helper. `skipIf(isRoot)` / `skipIf(!SERVER)` are the
 * gate's own opt-ins and are not Windows at all.
 */
const BARE_WIN32_SKIP = /skipIf\([^)]*(win32|windows|isWindows|isWin32)/i;

const FILES = testFiles();
/** This file names the forbidden forms in prose, so it never scans itself. */
const SCANNED = FILES.filter((file) => file !== "scripts/test/posix-only.test.ts");

describe("the posixOnly markers are pinned (D7)", () => {
  // The pinned counts: `bin` = a POSIX fixture spawn (or a POSIX-by-design
  // script), `mode` = POSIX permission bits. A change here is a decision.
  const PINS: Readonly<Record<"bin" | "mode", number>> = { bin: 5, mode: 3 };

  for (const reason of ["bin", "mode"] as const) {
    test(`exactly ${PINS[reason]} "${reason}" markers over every test file`, () => {
      const sites: string[] = [];
      for (const file of SCANNED) {
        const count = markersIn(readFileSync(join(ROOT, file), "utf8"), reason);
        for (let i = 0; i < count; i++) {
          sites.push(file);
        }
      }
      // The list, not just the number: a moved marker is as much a decision.
      expect(sites).toEqual([...PINNED[reason]]);
      expect(sites.length).toBe(PINS[reason]);
    });
  }

  test("no test writes a win32 skip of its own, outside the helper", () => {
    const offenders = SCANNED.filter(
      (file) => BARE_WIN32_SKIP.test(readFileSync(join(ROOT, file), "utf8")) === true,
    );
    expect(offenders).toEqual([]);
    // The helper itself IS the one place allowed to skip on win32 — and with
    // exactly one form, so a second bypass there is red too.
    const helper = readFileSync(HELPER, "utf8");
    const code = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code.match(/skipIf\(/g)?.length).toBe(1);
    expect(code).toContain("test.skipIf(onWindows())");
  });

  test("the helper is the only definition of the two markers", () => {
    const definitions = SCANNED.filter((file) =>
      /function posixOnly|function expectPosixMode/.test(readFileSync(join(ROOT, file), "utf8")),
    );
    expect(definitions).toEqual([]);
  });
});

/** The marked sites, by file, in scan order — the pinned list. */
const PINNED: Readonly<Record<"bin" | "mode", readonly string[]>> = {
  bin: [
    "packages/cli/test/kept-cmd.test.ts",
    "packages/cli/test/pod-install-dir.test.ts",
    "packages/tui/test/clipboard.test.ts",
    "scripts/test/install.test.ts",
    "scripts/test/install.test.ts",
  ],
  mode: [
    "packages/cli/test/kept-cmd.test.ts",
    "packages/cli/test/kept-cmd.test.ts",
    "packages/cli/test/kept-cmd.test.ts",
  ],
};
