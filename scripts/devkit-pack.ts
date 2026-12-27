/**
 * The devkit's contents check (docs/feat/tentacle-devkit.md «Design — S3b» 8):
 * build, then `npm pack --dry-run --json` in `.publish/`, and assert the file
 * list is EXACTLY `packages/kernel/pack-files.txt`, the unpacked size is under
 * the cap, and the name/version are publish.json's. Needs npm, so it runs in
 * the devkit CI and the release build, not in `bun run check`. Never publishes.
 *
 *   bun run devkit:pack                  build + check
 *   bun run devkit:pack --update         build + rewrite pack-files.txt (review the diff)
 *   bun run devkit:pack --placeholder    the README-only 0.0.0 («First publish» 1b)
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { KERNEL, OUT, build, readPublishJson } from "./devkit-build.ts";

const LIST = resolve(KERNEL, "pack-files.txt");
/** Measured 2026-12-27: 264 960 B (S3 round 2, JS without comments) + 25%. Raise it deliberately, never silently. */
export const MAX_UNPACKED_BYTES = 331_000;

interface PackResult {
  readonly name: string;
  readonly version: string;
  readonly unpackedSize: number;
  readonly files: readonly { readonly path: string }[];
}

function fail(message: string): never {
  console.error(`devkit:pack: ${message}`);
  process.exit(1);
}

const placeholder = process.argv.includes("--placeholder");
const manifest = build({ placeholder });
const npm = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
  cwd: OUT,
  encoding: "utf8",
});
if (npm.status !== 0) {
  fail(`npm pack failed:\n${npm.stderr}`);
}
const [pack] = JSON.parse(npm.stdout) as PackResult[];
if (pack === undefined) {
  fail("npm pack printed no result");
}
const files = pack.files.map((f) => f.path).sort();
const publish = readPublishJson();
const expectedVersion = placeholder ? "0.0.0" : publish.version;
if (pack.name !== publish.name || pack.name !== "@tentacle-so/devkit") {
  fail(`name ${pack.name} ≠ ${publish.name}`);
}
if (pack.version !== expectedVersion || manifest.version !== expectedVersion) {
  fail(`version ${pack.version} ≠ ${expectedVersion}`);
}
if (placeholder) {
  const want = ["LICENSE", "NOTICE", "README.md", "package.json"];
  if (JSON.stringify(files) !== JSON.stringify(want)) {
    fail(`placeholder files ${files.join(", ")} ≠ ${want.join(", ")}`);
  }
} else if (process.argv.includes("--update")) {
  writeFileSync(LIST, `${files.join("\n")}\n`);
  console.log(`pack-files.txt rewritten (${files.length} files): review the diff`);
} else {
  const want = readFileSync(LIST, "utf8")
    .split("\n")
    .filter((l) => l !== "");
  const extra = files.filter((f) => !want.includes(f));
  const missing = want.filter((f) => !files.includes(f));
  if (extra.length > 0 || missing.length > 0) {
    fail(
      `file list ≠ pack-files.txt\n  extra: ${extra.join(", ")}\n  missing: ${missing.join(", ")}`,
    );
  }
  const bad = files.filter(
    (f) =>
      f.startsWith("src/") ||
      f.startsWith("test/") ||
      f.includes("internal") ||
      (f.endsWith(".ts") && !f.endsWith(".d.ts")),
  );
  if (bad.length > 0) {
    fail(`forbidden files: ${bad.join(", ")}`);
  }
}
if (pack.unpackedSize > MAX_UNPACKED_BYTES) {
  fail(`unpacked ${pack.unpackedSize} B > cap ${MAX_UNPACKED_BYTES} B`);
}
console.log(
  `devkit:pack OK — ${pack.name}@${pack.version}: ${files.length} files, ${pack.unpackedSize} B unpacked (cap ${MAX_UNPACKED_BYTES})`,
);
