import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { laptopAsset } from "../../packages/cli/src/update-plan.ts";
import { allManifests, scoopManifest, wingetManifests } from "../windows-manifests.ts";

const X64 = laptopAsset("win32", "x64");
const ARM64 = laptopAsset("win32", "arm64");
const SUM_X64 = "1".repeat(64);
const SUM_ARM64 = "a".repeat(64);

/** A release's SHA256SUMS: the two Windows assets (+ an unrelated one). */
const SHA256SUMS = [
  `${SUM_X64}  ${X64}`,
  `${SUM_ARM64}  ${ARM64}`,
  `${"b".repeat(64)}  tentacle-bun-linux-x64`,
].join("\n");

const sums = new Map([
  [X64, SUM_X64],
  [ARM64, SUM_ARM64],
]);

describe("scoop manifest (D8)", () => {
  test("both arches point at the release's own hashes, one bin, github checkver", () => {
    const { name, content } = scoopManifest({ version: "0.10.0", sums });
    expect(name).toBe("tentacle.json");
    const json = JSON.parse(content);
    expect(json.version).toBe("0.10.0");
    expect(json.bin).toBe("tentacle.exe");
    expect(json.checkver).toBe("github");
    expect(json.architecture["64bit"]).toEqual({
      url: `https://github.com/gmeghnag/tentacle/releases/download/v0.10.0/${X64}`,
      hash: SUM_X64,
    });
    expect(json.architecture.arm64).toEqual({
      url: `https://github.com/gmeghnag/tentacle/releases/download/v0.10.0/${ARM64}`,
      hash: SUM_ARM64,
    });
    // autoupdate keeps the assets' `.exe` name visible to scoop's bin.
    expect(json.autoupdate.architecture["64bit"].url).toContain(`${X64}#/tentacle.exe`);
  });

  test("a release missing one arch throws instead of emitting a hole", () => {
    const half = new Map([[X64, SUM_X64]]);
    expect(() => scoopManifest({ version: "0.10.0", sums: half })).toThrow(/arm64\.exe is not in/);
  });
});

describe("winget manifests (1.9.0 multi-file, D8)", () => {
  test("version + installer (portable, both arches, Commands) + en-US locale", () => {
    const files = wingetManifests({ version: "0.10.0", sums });
    expect(files.map((f) => f.name)).toEqual([
      "gmeghnag.tentacle.yaml",
      "gmeghnag.tentacle.installer.yaml",
      "gmeghnag.tentacle.locale.en-US.yaml",
    ]);
    const [version, installer, locale] = files.map((f) => f.content);
    expect(version).toContain("PackageVersion: 0.10.0");
    expect(version).toContain("ManifestType: version");
    expect(installer).toContain("InstallerType: portable");
    expect(installer).toContain("Commands:\n  - tentacle");
    expect(installer).toContain("  - Architecture: x64");
    expect(installer).toContain("  - Architecture: arm64");
    expect(installer).toContain(
      `InstallerUrl: https://github.com/gmeghnag/tentacle/releases/download/v0.10.0/${X64}`,
    );
    expect(installer).toContain(`InstallerSha256: ${SUM_X64.toUpperCase()}`);
    expect(installer).toContain(`InstallerSha256: ${SUM_ARM64.toUpperCase()}`);
    expect(locale).toContain("PackageLocale: en-US");
  });
});

describe("windows:manifests CLI (D8)", () => {
  test("writes the release's own SHA256SUMS into --out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tentacle-manifests-"));
    try {
      const sumsFile = join(dir, "SHA256SUMS");
      await writeFile(sumsFile, `${SHA256SUMS}\n`);
      const out = join(dir, "manifests");
      const run = Bun.spawnSync(
        [
          process.execPath,
          join(import.meta.dir, "..", "windows-manifests.ts"),
          "--version",
          "v0.10.0",
          "--sums",
          sumsFile,
          "--out",
          out,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      const written = (await import("node:fs")).readdirSync(out).sort();
      expect(written).toEqual([
        "gmeghnag.tentacle.installer.yaml",
        "gmeghnag.tentacle.locale.en-US.yaml",
        "gmeghnag.tentacle.yaml",
        "tentacle.json",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("no arguments is a usage error, not a silent empty run", async () => {
    const run = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "..", "windows-manifests.ts")],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("usage: bun run windows:manifests");
  });

  test("allManifests emits all four files in one call", () => {
    expect(allManifests({ version: "0.10.0", sums }).map((f) => f.name)).toHaveLength(4);
  });
});
