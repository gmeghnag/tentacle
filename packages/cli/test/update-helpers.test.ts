/**
 * docs/fix/update-desktop-helper.md: `tentacle update` also replaces the
 * helpers already installed beside tentacle (desktop on Mac and Windows, voice
 * on Mac), with the same SHA256SUMS check, and a helper failure never breaks
 * the update of tentacle.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rename as fsRename, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";
import type { FetchLike } from "../src/pod-binary-download.ts";
import { createVoice } from "../src/say.ts";
import { EXIT_UPDATE_AVAILABLE, type UpdateDeps, runUpdate } from "../src/update.ts";
import { findVersionMarker } from "../src/version-marker.ts";
import { formatVersionMarker } from "../src/version.ts";

const REPO = "gmeghnag/tentacle";
const P = DESKTOP_HELPER_PROTOCOL;
const MAC_SELF = "tentacle-bun-darwin-arm64";
const WIN_SELF = "tentacle-bun-windows-x64.exe";
const PODS = ["tentacle-bun-linux-x64", "tentacle-bun-linux-arm64"] as const;
const DESK = "tentacle-desktop-darwin";
const VOICE = "tentacle-voice-darwin";
const WIN_DESK = "tentacle-desktop-windows-x64.exe";
const INSTALL = "curl -fsSL tentacle.so/install | sh";

const binary = (asset: string, version: string): string =>
  `${asset}:${"_".repeat(100)}${formatVersionMarker(version)}${"_".repeat(20)}`;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
/** A fake desktop helper that answers `--version` like the real one. */
const desk = (version: string, protocol: number = P): string => `DESK:${version}:${protocol}`;
/** A fake whose `--version` prints exactly `text` (odd outputs). */
const raw = (text: string): string => `RAW:${text}`;

type Assets = Record<string, string>;

function fakeGitHub(releases: Record<string, Assets>, latest: string, badSum?: string) {
  const urls: string[] = [];
  const override = new Map<string, () => Response>();
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    const custom = override.get(url);
    if (custom) {
      return custom();
    }
    if (url === `https://github.com/${REPO}/releases/latest`) {
      return new Response(null, {
        status: 302,
        headers: { location: `https://github.com/${REPO}/releases/tag/${latest}` },
      });
    }
    const m = new RegExp(`^https://github.com/${REPO}/releases/download/([^/]+)/(.+)$`).exec(url);
    const assets = m?.[1] ? releases[m[1]] : undefined;
    const name = m?.[2];
    if (!assets || !name) {
      return new Response("Not Found", { status: 404 });
    }
    if (name === "SHA256SUMS") {
      return new Response(
        Object.entries(assets)
          .map(([n, body]) => `${n === badSum ? "0".repeat(64) : sha(body)}  ${n}`)
          .join("\n"),
      );
    }
    const body = assets[name];
    return body === undefined ? new Response("Not Found", { status: 404 }) : new Response(body);
  };
  const downloads = () =>
    urls.filter((u) => u.includes("/download/") && !u.endsWith("/SHA256SUMS"));
  const downloaded = (asset: string): boolean => downloads().some((u) => u.endsWith(`/${asset}`));
  return { fetch, urls, override, downloads, downloaded };
}

const macRelease = (version: string, extra: Assets = {}): Assets => ({
  [MAC_SELF]: binary(MAC_SELF, version),
  [PODS[0]]: binary(PODS[0], version),
  [PODS[1]]: binary(PODS[1], version),
  [DESK]: desk(version),
  [VOICE]: `VOICE:${version}`,
  ...extra,
});
const winRelease = (version: string, extra: Assets = {}): Assets => ({
  [WIN_SELF]: binary(WIN_SELF, version),
  [PODS[0]]: binary(PODS[0], version),
  [PODS[1]]: binary(PODS[1], version),
  [WIN_DESK]: desk(version),
  ...extra,
});

let root: string;
let installDir: string;
let configDir: string;
let execPath: string;
let out: string[];
let err: string[];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tentacle-update-helpers-"));
  installDir = join(root, "install");
  configDir = join(root, "config");
  execPath = join(installDir, "tentacle");
  mkdirSync(installDir, { recursive: true });
  out = [];
  err = [];
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The current install: CLI at `cli`, both pods at `cli` (so only the CLI/helpers move). */
function install(cli: string, selfAsset = MAC_SELF, exe = execPath): void {
  mkdirSync(join(configDir, "bin"), { recursive: true });
  writeFileSync(exe, binary(selfAsset, cli));
  for (const p of PODS) {
    writeFileSync(join(configDir, "bin", p), binary(p, cli));
  }
}
const put = (file: string, body: string, dir: string = installDir): string => {
  const path = join(dir, file);
  writeFileSync(path, body);
  return path;
};
const read = (file: string, dir: string = installDir): string =>
  readFileSync(join(dir, file), "utf8");
const selfVersion = (): string | undefined =>
  findVersionMarker(new Uint8Array(readFileSync(execPath)));
const temps = (): string[] => readdirSync(installDir).filter((f) => f.includes(".tmp"));
const errText = (): string => err.join("");

/** `--version` of a fake: the CLI by its marker, a helper by its body. */
const runVersion = async (path: string): Promise<string> => {
  const body = readFileSync(path, "utf8");
  if (body.startsWith("DESK:")) {
    const [, v, p] = body.split(":");
    return `tentacle-desktop ${v} protocol ${p}\n`;
  }
  if (body.startsWith("VOICE:")) {
    return "tentacle-voice protocol 3\n";
  }
  if (body.startsWith("RAW:")) {
    return body.slice(4);
  }
  if (body.startsWith("BOOM:")) {
    throw new Error("exited 1");
  }
  return `tentacle ${findVersionMarker(new Uint8Array(readFileSync(path))) ?? "?"}\n`;
};

function deps(gh: ReturnType<typeof fakeGitHub>, extra: Partial<UpdateDeps> = {}): UpdateDeps {
  return {
    appVersion: "0.3.0",
    execPath,
    configDir,
    platform: "darwin",
    arch: "arm64",
    fetch: gh.fetch,
    repo: REPO,
    runVersion,
    sudoOwner: null,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    say: createVoice({ colour: false }),
    ...extra,
  };
}

describe("tentacle update — the helpers already installed (mac)", () => {
  test("T1: an old desktop helper is replaced AFTER the CLI; the result and the permission line say so", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0");
    const renames: string[] = [];
    const code = await runUpdate(
      { check: false },
      deps(gh, {
        rename: async (from, to) => {
          renames.push(to);
          await fsRename(from, to);
        },
      }),
    );
    expect(code).toBe(0);
    expect(selfVersion()).toBe("0.4.0");
    expect(read("tentacle-desktop")).toBe(desk("0.4.0"));
    expect(renames.indexOf(execPath)).toBeGreaterThanOrEqual(0);
    expect(renames.indexOf(execPath)).toBeLessThan(
      renames.indexOf(join(installDir, "tentacle-desktop")),
    );
    expect(out.join("")).toContain("; helpers tentacle-desktop → 0.4.0");
    expect(errText()).toContain("Screen Recording");
    expect(errText()).toContain("Accessibility");
    expect(errText()).toContain("restart tentacle daemon");
    expect(temps()).toEqual([]);
  });

  test("T2: a helper at the right version is kept: not downloaded, no permission line", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.4.0"));
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(gh.downloaded(DESK)).toBe(false);
    expect(read("tentacle-desktop")).toBe(desk("0.4.0"));
    expect(errText()).not.toContain("Screen Recording");
    expect(out.join("")).not.toContain("helpers tentacle-desktop");
  });

  test("T2: voice with equal bytes is kept, different bytes are replaced (no permission line)", async () => {
    install("0.3.0");
    const gh = fakeGitHub({ "v0.3.0": macRelease("0.3.0") }, "v0.3.0");
    put("tentacle-voice", "VOICE:0.3.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(gh.downloaded(VOICE)).toBe(false);
    put("tentacle-voice", "VOICE:0.2.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(read("tentacle-voice")).toBe("VOICE:0.3.0");
    expect(out.join("")).toContain("helpers tentacle-voice → 0.3.0");
    expect(errText()).not.toContain("Screen Recording");
  });

  test("T3: no helper installed → none created, no request for its asset", async () => {
    install("0.3.0");
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(existsSync(join(installDir, "tentacle-desktop"))).toBe(false);
    expect(existsSync(join(installDir, "tentacle-voice"))).toBe(false);
    expect(gh.downloaded(DESK) || gh.downloaded(VOICE)).toBe(false);
  });

  const failures: [string, Assets, ((gh: ReturnType<typeof fakeGitHub>) => void) | null, string][] =
    [
      ["staged --version fails", macRelease("0.4.0", { [DESK]: "BOOM:" }), null, "does not run"],
      [
        "staged reports another version",
        macRelease("0.4.0", { [DESK]: desk("0.9.9") }),
        null,
        "reports",
      ],
      ["staged prints nothing", macRelease("0.4.0", { [DESK]: raw("") }), null, "reports"],
      [
        "staged prints extra lines",
        macRelease("0.4.0", { [DESK]: raw("tentacle-desktop 0.4.0 protocol 5\nx\n") }),
        null,
        "reports",
      ],
      [
        "staged protocol is not a number",
        macRelease("0.4.0", { [DESK]: raw("tentacle-desktop 0.4.0 protocol x\n") }),
        null,
        "reports",
      ],
      [
        "staged has no protocol",
        macRelease("0.4.0", { [DESK]: raw("tentacle-desktop 0.4.0\n") }),
        null,
        "reports",
      ],
      [
        "download 404",
        macRelease("0.4.0"),
        (gh) =>
          gh.override.set(
            `https://github.com/${REPO}/releases/download/v0.4.0/${DESK}`,
            () => new Response("nope", { status: 404 }),
          ),
        "404",
      ],
    ];
  for (const [name, assets, setup, why] of failures) {
    test(`T4: ${name} → helper untouched, exit 0, CLI new, one warning with the installer line`, async () => {
      install("0.3.0");
      put("tentacle-desktop", desk("0.3.0"));
      const gh = fakeGitHub({ "v0.4.0": assets }, "v0.4.0");
      setup?.(gh);
      expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
      expect(selfVersion()).toBe("0.4.0");
      expect(read("tentacle-desktop")).toBe(desk("0.3.0"));
      expect(errText()).toContain("Couldn't replace tentacle-desktop");
      expect(errText()).toContain(INSTALL);
      expect(errText()).toContain(why);
      expect(errText().match(/Couldn't replace tentacle-desktop/g)?.length).toBe(1);
      expect(errText()).not.toContain("Screen Recording");
      expect(temps()).toEqual([]);
    });
  }

  test("T4: a wrong checksum → helper untouched, warning names the mismatch", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0", DESK);
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(selfVersion()).toBe("0.4.0");
    expect(read("tentacle-desktop")).toBe(desk("0.3.0"));
    expect(errText()).toContain("checksum mismatch");
    expect(temps()).toEqual([]);
  });

  test("T4: an asset not in the release is an info line (kept), never a warning", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const assets = macRelease("0.4.0");
    delete assets[DESK];
    const gh = fakeGitHub({ "v0.4.0": assets }, "v0.4.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(errText()).toContain("tentacle-desktop not in v0.4.0; kept");
    expect(errText()).not.toContain("Couldn't replace");
    expect(read("tentacle-desktop")).toBe(desk("0.3.0"));
  });

  test("T4: a directory named tentacle-desktop is not a helper: not replaced, one warning", async () => {
    install("0.3.0");
    mkdirSync(join(installDir, "tentacle-desktop"));
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(gh.downloaded(DESK)).toBe(false);
    expect(errText()).toContain("Couldn't replace tentacle-desktop");
    expect(selfVersion()).toBe("0.4.0");
  });

  test("T4: SHA256SUMS unreadable after the CLI landed → one warning, CLI stays new", async () => {
    install("0.3.0");
    put("tentacle-voice", "VOICE:0.2.0");
    const gh = fakeGitHub({ "v0.3.0": macRelease("0.3.0") }, "v0.3.0");
    gh.override.set(
      `https://github.com/${REPO}/releases/download/v0.3.0/SHA256SUMS`,
      () => new Response("x", { status: 500 }),
    );
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(errText()).toContain("Couldn't check the helpers");
    expect(read("tentacle-voice")).toBe("VOICE:0.2.0");
  });

  test("T5 the trap: the CLI moves and the new helper speaks ANOTHER protocol → still installed", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const gh = fakeGitHub(
      { "v0.4.0": macRelease("0.4.0", { [DESK]: desk("0.4.0", P + 7) }) },
      "v0.4.0",
    );
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(read("tentacle-desktop")).toBe(desk("0.4.0", P + 7));
    expect(errText()).not.toContain("Couldn't replace");
  });

  test("T5 the trap: an installed helper at the final version with the NEW protocol is kept when the CLI moves", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.4.0", P + 7));
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(gh.downloaded(DESK)).toBe(false);
    expect(read("tentacle-desktop")).toBe(desk("0.4.0", P + 7));
  });

  test("T6: CLI current + stale helper → helper replaced, tentacle untouched", async () => {
    install("0.3.0");
    const before = readFileSync(execPath, "utf8");
    put("tentacle-desktop", desk("0.2.0"));
    const gh = fakeGitHub({ "v0.3.0": macRelease("0.3.0") }, "v0.3.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(read("tentacle-desktop")).toBe(desk("0.3.0"));
    expect(readFileSync(execPath, "utf8")).toBe(before);
    expect(gh.downloaded(MAC_SELF)).toBe(false);
    expect(out.join("")).toContain(
      "updated: tentacle 0.3.0 (unchanged); helpers tentacle-desktop → 0.3.0",
    );
  });

  test("T6: CLI current, helper at the right version but another protocol → stale, replaced", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0", P + 1));
    const gh = fakeGitHub({ "v0.3.0": macRelease("0.3.0") }, "v0.3.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(read("tentacle-desktop")).toBe(desk("0.3.0"));
  });

  test("T6: --check with a stale helper → exit 10, reports it, downloads and writes nothing", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.2.0"));
    const gh = fakeGitHub({ "v0.3.0": macRelease("0.3.0") }, "v0.3.0");
    expect(await runUpdate({ check: true }, deps(gh))).toBe(EXIT_UPDATE_AVAILABLE);
    expect(out.join("")).toContain("tentacle-desktop: 0.2.0 → 0.3.0");
    expect(gh.downloads()).toEqual([]);
    expect(read("tentacle-desktop")).toBe(desk("0.2.0"));
  });

  test("T6: --check with an up to date helper → exit 0", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.3.0": macRelease("0.3.0") }, "v0.3.0");
    expect(await runUpdate({ check: true }, deps(gh))).toBe(0);
    expect(out.join("")).toContain("tentacle-desktop: up to date");
  });

  test("T6: ahead → nothing fetched, the helper is left alone", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.1.0"));
    put("tentacle-voice", "VOICE:0.1.0");
    const gh = fakeGitHub({ "v0.2.0": macRelease("0.2.0") }, "v0.2.0");
    expect(await runUpdate({ check: false }, deps(gh))).toBe(0);
    expect(gh.urls.filter((u) => u.includes("/download/"))).toEqual([]);
    expect(read("tentacle-desktop")).toBe(desk("0.1.0"));
  });

  test("T7: a downgrade pairs the helper of the older release", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.2.0": macRelease("0.2.0") }, "v0.3.0");
    expect(await runUpdate({ check: false, version: "v0.2.0" }, deps(gh))).toBe(0);
    expect(selfVersion()).toBe("0.2.0");
    expect(read("tentacle-desktop")).toBe(desk("0.2.0"));
  });

  test("T10: under sudo the replaced helper is handed back to the user (the dir is theirs)", async () => {
    install("0.3.0");
    put("tentacle-desktop", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.4.0": macRelease("0.4.0") }, "v0.4.0");
    const chowned: string[] = [];
    const uid = process.getuid?.() ?? 0;
    await runUpdate(
      { check: false },
      deps(gh, {
        sudoOwner: { uid, gid: 0 },
        chown: async (path) => {
          chowned.push(path);
        },
      }),
    );
    expect(chowned).toContain(join(installDir, "tentacle-desktop"));
  });
});

describe("tentacle update — the desktop helper on Windows", () => {
  const exe = (): string => join(installDir, "tentacle.exe");
  const winDeps = (gh: ReturnType<typeof fakeGitHub>, extra: Partial<UpdateDeps> = {}) =>
    deps(gh, { platform: "win32", arch: "x64", execPath: exe(), ...extra });
  /** A running image cannot be overwritten: EPERM over an existing file. */
  const epermOverExisting = async (from: string, to: string): Promise<void> => {
    if (to.endsWith(".exe") && existsSync(to)) {
      throw Object.assign(new Error(`EPERM: rename '${from}' -> '${to}'`), { code: "EPERM" });
    }
    await fsRename(from, to);
  };
  const asides = (): string[] =>
    readdirSync(installDir).filter((n) => /^\..+\.[0-9a-f]{12}\.old$/.test(n));

  test("T8: the old .exe goes aside, the new one takes its place; no permission line, only the restart hint", async () => {
    install("0.3.0", WIN_SELF, exe());
    put("tentacle-desktop.exe", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.4.0": winRelease("0.4.0") }, "v0.4.0");
    expect(await runUpdate({ check: false }, winDeps(gh, { rename: epermOverExisting }))).toBe(0);
    expect(read("tentacle-desktop.exe")).toBe(desk("0.4.0"));
    expect(asides().some((n) => n.startsWith(".tentacle-desktop.exe."))).toBe(true);
    expect(errText()).not.toContain("Screen Recording");
    expect(errText()).toContain("tentacle-desktop.exe replaced: restart tentacle daemon");
    expect(out.join("")).toContain("helpers tentacle-desktop.exe → 0.4.0");
  });

  test("T8: the rename refused → warning, the old helper is back, CLI new", async () => {
    install("0.3.0", WIN_SELF, exe());
    put("tentacle-desktop.exe", desk("0.3.0"));
    const gh = fakeGitHub({ "v0.4.0": winRelease("0.4.0") }, "v0.4.0");
    const refuse = async (from: string, to: string): Promise<void> => {
      if (to.endsWith("tentacle-desktop.exe") && /\.tmp\.exe$/.test(from)) {
        throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      }
      await epermOverExisting(from, to);
    };
    expect(await runUpdate({ check: false }, winDeps(gh, { rename: refuse }))).toBe(0);
    expect(read("tentacle-desktop.exe")).toBe(desk("0.3.0"));
    expect(errText()).toContain("Couldn't replace tentacle-desktop.exe");
    expect(readFileSync(exe(), "utf8")).toContain("0.4.0");
    expect(temps()).toEqual([]);
  });

  test("T8: a helper aside is swept next run; a fresh helper temp is kept", async () => {
    install("0.3.0", WIN_SELF, exe());
    put("tentacle-desktop.exe", desk("0.3.0"));
    put(".tentacle-desktop.exe.0123456789ab.old", "old");
    const fresh = put(".tentacle-desktop-windows-x64.aaaaaaaaaaaa.tmp.exe", "fresh");
    const stale = put(".tentacle-desktop-windows-x64.bbbbbbbbbbbb.tmp.exe", "stale");
    const long = new Date(Date.now() - 2 * 60 * 60_000);
    utimesSync(stale, long, long);
    const gh = fakeGitHub({ "v0.3.0": winRelease("0.3.0") }, "v0.3.0");
    expect(await runUpdate({ check: false }, winDeps(gh))).toBe(0);
    expect(existsSync(join(installDir, ".tentacle-desktop.exe.0123456789ab.old"))).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(stale)).toBe(false);
  });

  test("T9: a package-managed tentacle: the helper beside it is NOT replaced", async () => {
    const managedDir = join(root, "WinGet", "Links");
    mkdirSync(managedDir, { recursive: true });
    const managed = join(managedDir, "tentacle.exe");
    install("0.3.0", WIN_SELF, managed);
    put("tentacle-desktop.exe", desk("0.1.0"), managedDir);
    const gh = fakeGitHub({ "v0.4.0": winRelease("0.4.0") }, "v0.4.0");
    expect(await runUpdate({ check: false }, winDeps(gh, { execPath: managed }))).toBe(0);
    expect(errText()).toContain("managed by winget");
    expect(read("tentacle-desktop.exe", managedDir)).toBe(desk("0.1.0"));
    expect(gh.downloaded(WIN_DESK)).toBe(false);
  });
});
