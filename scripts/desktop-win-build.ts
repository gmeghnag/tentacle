#!/usr/bin/env bun
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
/**
 * Build the Windows desktop helper (docs/feat/desktop-control-d5.md, Files 7).
 *
 * A SEPARATE step from `bun run check`, like `desktop-build.ts` and `voice-build.ts`:
 * the helper is a Rust build for Windows only, cargo is not on the macOS/Linux
 * gate, and the gate has to stay green without it.
 *
 * Usage: `bun run desktop:build:win` (and `bun run desktop:test:win` for its own
 * tests). CI (`build.yml`, job `desktop-windows`) calls `cargo` directly so it can
 * also cross-compile arm64.
 *
 * **The version is the handshake.** `native/desktop-win/build.rs` bakes
 * `TENTACLE_VERSION` into the `--version` line (`tentacle-desktop <cli version>
 * protocol 2`), and `scripts/install.ps1` compares that line to the installed
 * `tentacle`, so a helper can never drift from the CLI it ships with. Left unset,
 * build.rs falls back to the crate's own 0.0.0 — never what a release should carry.
 */
import { $ } from "bun";

const root = join(import.meta.dir, "..");
const manifest = join(root, "native", "desktop-win", "Cargo.toml");

if (process.platform !== "win32") {
  // Not a failure: the helper is Windows-only and the caller may be the Mac gate.
  console.log("desktop:build:win: skipped (the Windows helper builds on Windows)");
  process.exit(0);
}

const cliVersion = JSON.parse(await readFile(join(root, "packages", "cli", "package.json"), "utf8"))
  .version as string;

console.log(
  `desktop:build:win: TENTACLE_VERSION=${cliVersion} cargo build --release --manifest-path native/desktop-win/Cargo.toml`,
);
await $`cargo build --release --manifest-path ${manifest}`.env({
  ...process.env,
  TENTACLE_VERSION: cliVersion,
});

const exe = join(root, "native", "desktop-win", "target", "release", "tentacle-desktop.exe");
const size = (await stat(exe)).size;
console.log(`desktop:build:win: wrote ${exe} (${(size / 1_000_000).toFixed(1)} MB)`);
