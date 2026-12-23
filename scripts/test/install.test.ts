import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DESKTOP_HELPER_PROTOCOL } from "../../packages/tools/src/desktop-wire.ts";
import { posixOnly } from "./support/posix-only.ts";

// scripts/install.sh run for real (sh, curl) against a fake release server.
// The "tentacle" asset is a shell stub: `--version` prints its version and
// `update …` logs its arguments, so the hand-off to `tentacle update` is seen.

const SCRIPT = resolve(import.meta.dir, "../install.sh");

// Almost every test here is a whole real `sh install.sh` (curl, checksum, chmod),
// which under load passes Bun's 5 s per-test default. Nothing is polled because
// nothing is raced: `await p.exited` is already the condition. A hung script
// still fails.
const SHELL_RUN_BUDGET_MS = 30_000;
setDefaultTimeout(SHELL_RUN_BUDGET_MS);

function hostTarget(): string {
  const os = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  return `bun-${os}-${arch}`;
}
const ASSET = `tentacle-${hostTarget()}`;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const stub = (version: string, log: string) =>
  `#!/bin/sh\ncase "$1" in\n  --version) echo "tentacle ${version}" ;;\n  update) echo "$*" >> "${log}" ;;\nesac\n`;

let dir: string;
let server: ReturnType<typeof Bun.serve>;
let hits: string[];
let assets: Record<string, string>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tentacle-install-"));
  hits = [];
  assets = {};
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const name = new URL(req.url).pathname.slice(1);
      hits.push(name);
      const body = assets[name];
      return body === undefined ? new Response("nope", { status: 404 }) : new Response(body);
    },
  });
});
afterEach(async () => {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

function publish(version: string, opts: { badSum?: boolean } = {}): void {
  const bin = stub(version, join(dir, "update.log"));
  assets[ASSET] = bin;
  assets.SHA256SUMS = `${opts.badSum ? sha("other") : sha(bin)}  ${ASSET}\n`;
}

async function install(env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(["sh", SCRIPT], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      TENTACLE_INSTALL_DIR: join(dir, "bin"),
      TENTACLE_CONFIG_DIR: join(dir, "cfg"),
      TENTACLE_DOWNLOAD_BASE: `http://127.0.0.1:${server.port}`,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
  return { code: await p.exited, out };
}

// A failed install must say WHY in the test output: the script's own message is
// the only evidence a gate run leaves behind (a bare `toBe(0)` throws it away).
function expectInstalled(r: { code: number; out: string }): void {
  expect(r.code === 0 ? "" : `exit ${r.code}:\n${r.out}`).toBe("");
}

// `installOk` for the cases that must succeed. The fake release server lives in
// THIS process, so a loaded suite (1962 files in parallel, two gates at once) can
// starve the worker's own event loop under the first request: curl sees a refused
// connection, install.sh exits 1 after ~40 ms having downloaded nothing. That is
// the harness, not the installer, so it is retried ONCE — and only when the run
// never reached the server, or died without printing a single line, i.e. before
// any of the script's own logic. An installer regression always prints its reason
// (or hits the server), so it is never retried and stays red.
type InstallResult = { code: number; out: string };

async function installOk(env: Record<string, string> = {}): Promise<InstallResult> {
  const before = hits.length;
  let r = await install(env);
  if (r.code !== 0 && (hits.length === before || r.out.trim() === "")) r = await install(env);
  expectInstalled(r);
  return r;
}

const installed = () => join(dir, "bin", "tentacle");
const leftovers = () =>
  existsSync(join(dir, "bin"))
    ? readdirSync(join(dir, "bin")).filter((f) => f.startsWith("."))
    : [];
const updateLog = () =>
  existsSync(join(dir, "update.log")) ? readFileSync(join(dir, "update.log"), "utf8") : "";

describe("scripts/install.sh", () => {
  // The script under test IS a POSIX shell script, and stays one (its Windows
  // twin is W11, docs/feat/windows-platform-core.md D7 "bin").
  const onSh = posixOnly("bin");
  onSh(
    "installs the verified CLI, then hands the pod binaries to `tentacle update` for that version",
    async () => {
      publish("0.1.0");
      const r = await installOk();
      expect(readFileSync(installed(), "utf8")).toBe(assets[ASSET] ?? "");
      expect(updateLog()).toBe("update --version v0.1.0\n");
      expect(leftovers()).toEqual([]);
    },
  );

  onSh("a checksum mismatch installs nothing and leaves no staged file", async () => {
    publish("0.1.0", { badSum: true });
    writeFileSync(join(dir, "keep"), "");
    const r = await install();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("checksum mismatch");
    expect(existsSync(installed())).toBe(false);
    expect(leftovers()).toEqual([]);
    expect(updateLog()).toBe("");
  });

  onSh("a failed install keeps the existing tentacle untouched", async () => {
    publish("0.1.0", { badSum: true });
    await install({ TENTACLE_NO_POD_BINARIES: "1" }); // creates bin/ (fails)
    writeFileSync(installed(), "old tentacle");
    const r = await install();
    expect(r.code).not.toBe(0);
    expect(readFileSync(installed(), "utf8")).toBe("old tentacle");
  });

  onSh("a version before 0.1.0 is refused before any download", async () => {
    publish("0.1.0-beta.1");
    for (const v of ["v0.1.0-beta.1", "0.0.9", "latest-ish"]) {
      const r = await install({ TENTACLE_VERSION: v });
      expect(r.code).not.toBe(0);
    }
    expect(hits).toEqual([]);
  });

  onSh("a pinned version must match what the release actually contains", async () => {
    publish("0.1.0");
    const r = await install({ TENTACLE_VERSION: "v0.2.0" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("asked for v0.2.0 but the release contains tentacle 0.1.0");
    expect(existsSync(installed())).toBe(false);
  });

  onSh("latest resolving to a pre-0.1.0 build is refused", async () => {
    publish("0.1.0-beta.1");
    const r = await install();
    expect(r.code).not.toBe(0);
    expect(existsSync(installed())).toBe(false);
  });

  onSh("TENTACLE_NO_POD_BINARIES=1 skips `tentacle update`", async () => {
    publish("0.1.0");
    const r = await installOk({ TENTACLE_NO_POD_BINARIES: "1" });
    expect(updateLog()).toBe("");
    expect(r.out).toContain("pod binaries skipped");
  });
});

// The macOS voice helper (docs/feat/voice-release.md). `uname` is faked on PATH,
// so the Darwin path runs on a Linux CI host too (every asset is a shell stub).
describe("scripts/install.sh — the voice helper", () => {
  // Same POSIX script (D7 "bin").
  const onSh = posixOnly("bin");
  const VOICE = "tentacle-voice-darwin";
  const voiceStub = (runs = true) =>
    runs
      ? '#!/bin/sh\n[ "$1" = --version ] && echo "tentacle-voice protocol 1"\n'
      : "#!/bin/sh\nexit 1\n"; // what dyld does on a Mac older than the helper's macOS 26

  function fakeUname(os: string, arch: string): string {
    const bin = join(dir, "fakebin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo ${os} ;; -m) echo ${arch} ;; esac\n`,
    );
    chmodSync(join(bin, "uname"), 0o755);
    return `${bin}:${process.env.PATH ?? ""}`;
  }

  /** A release for `target`, optionally with the helper (listed, and with a good or bad sum). */
  function publishFor(
    target: string,
    voice: { body?: string; badSum?: boolean; listedOnly?: boolean } | null,
  ): void {
    const cli = stub("0.1.0", join(dir, "update.log"));
    const name = `tentacle-${target}`;
    assets[name] = cli;
    let sums = `${sha(cli)}  ${name}\n`;
    if (voice) {
      const body = voice.body ?? voiceStub();
      if (!voice.listedOnly) assets[VOICE] = body;
      sums += `${voice.badSum ? sha("other") : sha(body)}  ${VOICE}\n`;
    }
    assets.SHA256SUMS = sums;
  }

  const helper = () => join(dir, "bin", "tentacle-voice");
  const mac = () => ({ PATH: fakeUname("Darwin", "arm64"), TENTACLE_NO_POD_BINARIES: "1" });

  onSh("on macOS the verified helper is installed next to tentacle, executable", async () => {
    publishFor("bun-darwin-arm64", {});
    const r = await installOk(mac());
    expect(readFileSync(installed(), "utf8")).toBe(assets["tentacle-bun-darwin-arm64"] ?? "");
    expect(readFileSync(helper(), "utf8")).toBe(assets[VOICE] ?? "");
    expect(statSync(helper()).mode & 0o111).not.toBe(0);
    expect(r.out).toContain(`✓ ${helper()}`);
    expect(leftovers()).toEqual([]);
  });

  onSh(
    "a release without the helper (older) installs the CLI and says so in one line",
    async () => {
      publishFor("bun-darwin-arm64", null);
      const r = await installOk(mac());
      expect(existsSync(installed())).toBe(true);
      expect(existsSync(helper())).toBe(false);
      expect(hits).not.toContain(VOICE); // known absent from SHA256SUMS: not even requested
      expect(r.out.split("\n").filter((l) => l.includes("voice helper"))).toHaveLength(1);
    },
  );

  onSh("a helper checksum mismatch keeps the old helper, installs the CLI, exits 0", async () => {
    publishFor("bun-darwin-arm64", { badSum: true });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(helper(), "old helper");
    const r = await installOk(mac());
    expect(existsSync(installed())).toBe(true);
    expect(readFileSync(helper(), "utf8")).toBe("old helper");
    expect(r.out).toContain("checksum mismatch for tentacle-voice-darwin");
    expect(leftovers()).toEqual([]);
  });

  onSh("a helper listed but not downloadable is skipped, not fatal", async () => {
    publishFor("bun-darwin-arm64", { listedOnly: true });
    const r = await installOk(mac());
    expect(existsSync(installed())).toBe(true);
    expect(existsSync(helper())).toBe(false);
    expect(r.out).toContain("voice helper");
    expect(leftovers()).toEqual([]);
  });

  onSh("a helper that does not run here (macOS older than 26) is not installed", async () => {
    publishFor("bun-darwin-arm64", { body: voiceStub(false) });
    const r = await installOk(mac());
    expect(existsSync(installed())).toBe(true);
    expect(existsSync(helper())).toBe(false);
    expect(r.out).toContain("macOS 26");
    expect(leftovers()).toEqual([]);
  });

  onSh(
    "the helper is installed before the pod binaries, so their failure does not lose it",
    async () => {
      publishFor("bun-darwin-arm64", {});
      // The CLI stub fails `update`, as a network error fetching the pod binaries would.
      const failing =
        '#!/bin/sh\ncase "$1" in\n  --version) echo "tentacle 0.1.0" ;;\n  *) exit 1 ;;\nesac\n';
      assets["tentacle-bun-darwin-arm64"] = failing;
      assets.SHA256SUMS = `${sha(failing)}  tentacle-bun-darwin-arm64\n${sha(voiceStub())}  ${VOICE}\n`;
      const r = await install({ PATH: fakeUname("Darwin", "arm64") });
      expect(r.code).not.toBe(0);
      expect(readFileSync(helper(), "utf8")).toBe(voiceStub());
    },
    30_000,
  );

  onSh(
    "the asset name is one truth: CI builds, uploads and requires the name install.sh fetches",
    () => {
      const yml = readFileSync(
        resolve(import.meta.dir, "../../.github/workflows/build.yml"),
        "utf8",
      );
      const sh = readFileSync(SCRIPT, "utf8");
      expect(sh).toContain(`asset=${VOICE}`);
      expect(yml).toContain(`mv dist/tentacle-voice dist/${VOICE}`);
      expect(yml).toMatch(new RegExp(`upload-artifact@v4\\s+with:\\s+name: ${VOICE}\\b`));
      // The release job refuses to publish without it, and it lands in SHA256SUMS
      // through the `tentacle-*` download pattern + `sha256sum tentacle-*`.
      expect(yml).toMatch(new RegExp(`for f in [^;]*\\b${VOICE}\\b[^;]*; do`));
      expect(yml).toContain("needs: [build, build-darwin, macos-helpers, desktop-windows]");
    },
  );

  onSh("on Linux the helper is never fetched, even when the release lists it", async () => {
    publishFor("bun-linux-x64", {});
    const r = await installOk({
      PATH: fakeUname("Linux", "x86_64"),
      TENTACLE_NO_POD_BINARIES: "1",
    });
    expect(existsSync(installed())).toBe(true);
    expect(hits).not.toContain(VOICE);
    expect(existsSync(helper())).toBe(false);
    expect(r.out).not.toContain("voice helper");
  });
});

// The macOS desktop-control helper (docs/feat/desktop-control-d2.md C). Same
// shape as the voice helper, plus the one rule of its own: a rebuild LOSES the
// person's two TCC grants (an ad-hoc signature is keyed to the binary's hash), so
// an installed helper that already reports this CLI's version is KEPT untouched.
describe("scripts/install.sh — the desktop helper", () => {
  const onSh = posixOnly("bin");
  const DESKTOP = "tentacle-desktop-darwin";
  const desktopStub = (version: string) =>
    `#!/bin/sh\n[ "$1" = --version ] && echo "tentacle-desktop ${version} protocol ${DESKTOP_HELPER_PROTOCOL}"\n`;

  function fakeUname(os: string, arch: string): string {
    const bin = join(dir, "fakebin-desktop");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo ${os} ;; -m) echo ${arch} ;; esac\n`,
    );
    chmodSync(join(bin, "uname"), 0o755);
    return `${bin}:${process.env.PATH ?? ""}`;
  }

  /** A release for `target`, optionally with the desktop helper. */
  function publishDesktop(
    target: string,
    helper: { body?: string; badSum?: boolean; listedOnly?: boolean } | null,
    cliVersion = "0.1.0",
  ): void {
    const cli = stub(cliVersion, join(dir, "update.log"));
    const name = `tentacle-${target}`;
    assets[name] = cli;
    let sums = `${sha(cli)}  ${name}\n`;
    if (helper) {
      const body = helper.body ?? desktopStub("0.1.0");
      if (!helper.listedOnly) assets[DESKTOP] = body;
      sums += `${helper.badSum ? sha("other") : sha(body)}  ${DESKTOP}\n`;
    }
    assets.SHA256SUMS = sums;
  }

  const helperPath = () => join(dir, "bin", "tentacle-desktop");
  const mac = () => ({ PATH: fakeUname("Darwin", "arm64"), TENTACLE_NO_POD_BINARIES: "1" });

  onSh("on macOS it is installed next to tentacle, executable", async () => {
    publishDesktop("bun-darwin-arm64", {});
    const r = await installOk(mac());
    expect(readFileSync(helperPath(), "utf8")).toBe(desktopStub("0.1.0"));
    expect(statSync(helperPath()).mode & 0o111).not.toBe(0);
    expect(r.out).toContain(`✓ ${helperPath()}`);
    expect(leftovers()).toEqual([]);
  });

  // Mutation: drop the kept-if-current branch → every reinstall replaces the
  // helper, an ad-hoc rebuild changes its hash and BOTH grants are lost → red.
  onSh("an installed helper of this same version is kept, file untouched", async () => {
    publishDesktop("bun-darwin-arm64", {});
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(helperPath(), desktopStub("0.1.0"));
    chmodSync(helperPath(), 0o755);
    const before = statSync(helperPath());
    const r = await installOk(mac());
    const after = statSync(helperPath());
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(r.out).toContain("kept");
  });

  // The other half: a helper of a different CLI version must be replaced, or the
  // CLI would refuse it as a version mismatch forever.
  onSh("a helper of another version is replaced", async () => {
    publishDesktop("bun-darwin-arm64", {});
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(helperPath(), desktopStub("0.0.9"));
    chmodSync(helperPath(), 0o755);
    const r = await installOk(mac());
    expect(readFileSync(helperPath(), "utf8")).toBe(desktopStub("0.1.0"));
  });

  onSh("not in this release → one line, no file, the install succeeds", async () => {
    publishDesktop("bun-darwin-arm64", null);
    const r = await installOk(mac());
    expect(existsSync(installed())).toBe(true);
    expect(existsSync(helperPath())).toBe(false);
    expect(hits).not.toContain(DESKTOP);
    expect(r.out.split("\n").filter((l) => l.includes("desktop helper"))).toHaveLength(1);
  });

  onSh("a checksum mismatch keeps the old helper and installs the CLI", async () => {
    publishDesktop("bun-darwin-arm64", { badSum: true });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(helperPath(), desktopStub("0.0.1"));
    const r = await installOk(mac());
    expect(readFileSync(helperPath(), "utf8")).toBe(desktopStub("0.0.1"));
    expect(r.out).toContain(`checksum mismatch for ${DESKTOP}`);
    expect(leftovers()).toEqual([]);
  });

  onSh("a helper that does not run here (macOS older than 14) is not installed", async () => {
    publishDesktop("bun-darwin-arm64", { body: "#!/bin/sh\nexit 1\n" });
    const r = await installOk(mac());
    expect(existsSync(installed())).toBe(true);
    expect(existsSync(helperPath())).toBe(false);
    expect(r.out).toContain("macOS 14");
    expect(leftovers()).toEqual([]);
  });

  onSh("a helper of another tentacle version is skipped, not installed", async () => {
    publishDesktop("bun-darwin-arm64", { body: desktopStub("9.9.9") });
    const r = await installOk(mac());
    expect(existsSync(helperPath())).toBe(false);
    expect(r.out).toContain("9.9.9");
    expect(leftovers()).toEqual([]);
  });

  onSh("on Linux nothing is fetched", async () => {
    publishDesktop("bun-linux-x64", {});
    const r = await installOk({
      PATH: fakeUname("Linux", "x86_64"),
      TENTACLE_NO_POD_BINARIES: "1",
    });
    expect(hits).not.toContain(DESKTOP);
    expect(existsSync(helperPath())).toBe(false);
    expect(r.out).not.toContain("desktop helper");
  });

  onSh("the asset name is one truth: CI builds the name install.sh fetches", () => {
    const yml = readFileSync(resolve(import.meta.dir, "../../.github/workflows/build.yml"), "utf8");
    const sh = readFileSync(SCRIPT, "utf8");
    expect(sh).toContain(`asset=${DESKTOP}`);
    expect(yml).toContain(`mv dist/tentacle-desktop dist/${DESKTOP}`);
    expect(yml).toMatch(new RegExp(`upload-artifact@v4\\s+with:\\s+name: ${DESKTOP}\\b`));
    expect(yml).toMatch(new RegExp(`for f in [^;]*\\b${DESKTOP}\\b[^;]*; do`));
  });
});
