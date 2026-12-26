#!/usr/bin/env bun
import { cp, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
/**
 * Build the voice helper and put it next to `tentacle` (docs/feat/voice-dictation.md
 * §7). It is a SEPARATE step from `bun run check` on purpose: the helper is a
 * Swift/SwiftPM build for macOS only, and the gate has to stay green on Linux CI.
 *
 * Usage: `bun run voice:build [--universal] [--signed "Developer ID Application: …"]`
 *        (and `bun run voice:test` for its own tests).
 * Output: `dist/tentacle-voice`, ad-hoc signed like `dist/tentacle` unless `--signed`.
 *
 * `--signed` (the release build, docs/feat/desktop-helper-signing.md): a Developer
 * ID signature with a STABLE identifier, the hardened runtime and a secure
 * timestamp, so a TCC grant keyed to its designated requirement survives a
 * rebuild. The hardened runtime turns the microphone off unless the
 * `audio-input` entitlement is signed in, hence `TentacleVoice.entitlements`.
 */
import { $ } from "bun";

const root = join(import.meta.dir, "..");
const pkg = join(root, "native", "voice-mac");
const out = join(root, "dist");

if (process.platform !== "darwin") {
  // Not a failure: the feature is macOS-only and the caller may be CI.
  console.log("voice:build: skipped (voice dictation is macOS-only)");
  process.exit(0);
}

// `--universal`: one arm64 + x86_64 binary — what CI ships as the release asset
// `tentacle-voice-darwin` (docs/feat/voice-release.md). Default: this Mac's arch.
const arch = process.argv.includes("--universal") ? ["--arch", "arm64", "--arch", "x86_64"] : [];
const signingIndex = process.argv.indexOf("--signed");
const signingIdentity = signingIndex >= 0 ? process.argv[signingIndex + 1] : undefined;
if (signingIndex >= 0 && (signingIdentity === undefined || signingIdentity.startsWith("--"))) {
  console.error("voice:build: --signed needs a Developer ID Application identity");
  process.exit(1);
}

console.log(`voice:build: swift build -c release ${arch.join(" ")}`.trimEnd());
await $`swift build -c release ${arch} --package-path ${pkg}`;

const binPath = (
  await $`swift build -c release ${arch} --show-bin-path --package-path ${pkg}`
).stdout
  .toString()
  .trim();
const built = join(binPath, "tentacle-voice");
await mkdir(out, { recursive: true });
const target = join(out, "tentacle-voice");
await cp(built, target);

// Ad-hoc sign by default, exactly as `scripts/build.ts` does for `dist/tentacle`:
// an unsigned binary is refused by the microphone TCC prompt on Apple Silicon.
// `--signed` REFUSES an identity that is not a Developer ID (the desktop-build rule):
// a grant that dies at the next rebuild is not what a release ships.
if (signingIdentity === undefined) {
  await $`codesign --force --sign - ${target}`.quiet().nothrow();
} else {
  const entitlements = join(pkg, "TentacleVoice.entitlements");
  await $`codesign --force --sign ${signingIdentity} --identifier dev.tentacle.voice --options runtime --timestamp --entitlements ${entitlements} ${target}`;
  const details = (await $`codesign -dv --verbose=2 ${target}`.quiet().nothrow()).stderr.toString();
  if (!details.includes("Developer ID Application")) {
    console.error(
      "voice:build: --signed is not a Developer ID Application identity — grants would not survive an upgrade. Use a Developer ID, or build ad-hoc (no --signed).",
    );
    process.exit(1);
  }
}

const size = (await stat(target)).size;
console.log(`voice:build: wrote ${target} (${(size / 1_000_000).toFixed(1)} MB)`);
console.log(`voice:build: ${dirname(target)}`);
