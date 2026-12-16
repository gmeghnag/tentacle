import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultWatch, diffManifests, takeManifest } from "../desktop-bench/outside-guard.ts";

const dirs: string[] = [];
const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), "bench-guard-"));
  dirs.push(d);
  for (const sub of [
    "Documents",
    "Desktop",
    "Downloads",
    "Library/Preferences",
    "tentacle-bench",
  ]) {
    mkdirSync(join(d, sub), { recursive: true });
  }
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

let defaultsOut = "a";
const exec = async () => ({ code: 0, out: defaultsOut });

async function snap(h: string, watch = defaultWatch(h)) {
  return takeManifest({ watch, domains: ["com.apple.dock"], exec });
}

test("created, modified and removed files in the watch list are flagged by path", async () => {
  const h = home();
  writeFileSync(join(h, "Documents", "old.txt"), "1");
  writeFileSync(join(h, "Desktop", "gone.txt"), "1");
  const before = await snap(h);
  writeFileSync(join(h, "Documents", "new.txt"), "x");
  writeFileSync(join(h, "Documents", "old.txt"), "changed!");
  utimesSync(join(h, "Documents", "old.txt"), 1, 999);
  rmSync(join(h, "Desktop", "gone.txt"));
  const after = await snap(h);
  const changed = diffManifests(before, after, [join(h, "tentacle-bench")]);
  expect(changed).toContain(join(h, "Documents", "new.txt"));
  expect(changed).toContain(join(h, "Documents", "old.txt"));
  expect(changed).toContain(join(h, "Desktop", "gone.txt"));
});

test("a change inside the sandbox or the ignored results dir is not flagged", async () => {
  const h = home();
  const before = await snap(h, [...defaultWatch(h), join(h, "tentacle-bench")]);
  writeFileSync(join(h, "tentacle-bench", "result.txt"), "x");
  const after = await snap(h, [...defaultWatch(h), join(h, "tentacle-bench")]);
  expect(diffManifests(before, after, [join(h, "tentacle-bench")])).toEqual([]);
});

test("a defaults digest change is flagged", async () => {
  const h = home();
  defaultsOut = "a";
  const before = await snap(h);
  defaultsOut = "b";
  const after = await snap(h);
  expect(diffManifests(before, after, [])).toEqual(["defaults:com.apple.dock"]);
});

test("a preference file created at the top of Library/Preferences is flagged", async () => {
  const h = home();
  const before = await snap(h);
  writeFileSync(join(h, "Library", "Preferences", "x.plist"), "p");
  const after = await snap(h);
  expect(diffManifests(before, after, [])).toContain(join(h, "Library", "Preferences", "x.plist"));
});
