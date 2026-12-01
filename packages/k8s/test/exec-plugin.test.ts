import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ExecPluginHost,
  execPluginEnv,
  execPluginSpawn,
  runExecPlugin,
} from "../src/kube-auth.ts";

const IS_WIN = process.platform === "win32";

/** A win32-only world: `isFile` answers from `files` (exact strings, so the Mac gate can pin them). */
function winHost(env: Record<string, string | undefined>, files: readonly string[]) {
  const calls: string[] = [];
  const host: ExecPluginHost = {
    platform: "win32",
    env,
    isFile: (path) => {
      calls.push(path);
      return files.includes(path);
    },
  };
  return { host, calls };
}

// feat/windows-k8s D2/OD2 (T3): the plugin command is resolved by us on win32 —
// PATH × PATHEXT, Go's `exec.LookPath` shape (no current-directory search) —
// because Bun's / CreateProcess's win32 argv0 semantics are unverified here, and
// a pure function of `(platform, env, isFile)` is testable on any host.
describe("execPluginSpawn resolution", () => {
  test("a bare name is found on Path, skipping empty entries", () => {
    const { host } = winHost({ Path: "C:\\a;;C:\\b" }, ["C:\\b\\kubelogin.EXE"]);
    expect(
      execPluginSpawn({ command: "kubelogin", args: ["get-token", "--login", "devicecode"] }, host),
    ).toEqual({ argv: ["C:\\b\\kubelogin.EXE", "get-token", "--login", "devicecode"] });
  });

  test("`PATH` spells the same variable as `Path`", () => {
    const { host } = winHost({ PATH: "C:\\b", PATHEXT: ".exe" }, ["C:\\b\\plug.exe"]);
    expect(execPluginSpawn({ command: "plug" }, host).argv).toEqual(["C:\\b\\plug.exe"]);
  });

  // Review round 1, finding 1: Windows' real key is `Path`, a kubeconfig writes
  // `PATH`; a plain spread keeps both and the inherited one wins the lookup.
  test("a plugin `PATH` override beats the host's `Path` (win32 keys ignore case)", () => {
    const { host } = winHost({ Path: "C:\\Windows\\System32", PATHEXT: ".EXE" }, [
      "C:\\tools\\kubelogin.EXE",
      "C:\\Windows\\System32\\kubelogin.EXE",
    ]);
    const spawn = execPluginSpawn(
      { command: "kubelogin", env: [{ name: "PATH", value: "C:\\tools" }] },
      host,
    );
    expect(spawn.argv).toEqual(["C:\\tools\\kubelogin.EXE"]);
  });

  test("PATHEXT unset ⇒ `.COM;.EXE;.BAT;.CMD`, in that order; set ⇒ its own order", () => {
    const unset = winHost({ Path: "C:\\b" }, ["C:\\b\\plug.EXE", "C:\\b\\plug.COM"]);
    expect(execPluginSpawn({ command: "plug" }, unset.host).argv).toEqual(["C:\\b\\plug.COM"]);
    const own = winHost({ Path: "C:\\b", PATHEXT: ".exe;.cmd" }, [
      "C:\\b\\plug.cmd",
      "C:\\b\\plug.exe",
    ]);
    expect(execPluginSpawn({ command: "plug" }, own.host).argv).toEqual(["C:\\b\\plug.exe"]);
  });

  test("an explicit extension is never re-suffixed (either case)", () => {
    const lower = winHost({ Path: "C:\\b" }, ["C:\\b\\kubelogin.exe"]);
    expect(execPluginSpawn({ command: "kubelogin.exe" }, lower.host).argv).toEqual([
      "C:\\b\\kubelogin.exe",
    ]);
    // `.EXE` is recognised as an extension: `kubelogin.EXE.COM` is never tried.
    const upper = winHost({ Path: "C:\\b" }, ["C:\\b\\kubelogin.EXE"]);
    expect(execPluginSpawn({ command: "kubelogin.EXE" }, upper.host).argv).toEqual([
      "C:\\b\\kubelogin.EXE",
    ]);
  });

  test("a command with a separator is taken as given, never searched on Path", () => {
    const notSearched = winHost({ Path: "C:\\b", PATHEXT: ".EXE" }, ["C:\\b\\kubelogin.EXE"]);
    expect(() => execPluginSpawn({ command: "C:\\tools\\kubelogin" }, notSearched.host)).toThrow(
      /not found/,
    );
    expect(notSearched.calls.some((path) => path.startsWith("C:\\b"))).toBe(false);
    const asGiven = winHost({ Path: "C:\\b", PATHEXT: ".exe" }, ["C:\\tools\\kubelogin.exe"]);
    expect(execPluginSpawn({ command: "C:\\tools\\kubelogin" }, asGiven.host).argv).toEqual([
      "C:\\tools\\kubelogin.exe",
    ]);
  });

  test("not found names the command and the extensions it searched", () => {
    const { host } = winHost({ Path: "C:\\b", PATHEXT: ".EXE" }, []);
    expect(() => execPluginSpawn({ command: "nope" }, host)).toThrow(
      /exec credential plugin "nope" not found \(searched PATH with \.EXE\)/,
    );
  });
});

// The plugin's `env` entries are overrides on BOTH envs: the one it RUNS in (the
// process env) and the one its command is resolved in (the host's). On win32 a
// key is not case-sensitive, so the base's spelling must be dropped, not kept
// alongside the override where the first match would win.
describe("execPluginEnv", () => {
  test("win32: an override replaces the base key whatever its case", () => {
    const env = execPluginEnv(
      { Path: "C:\\Windows\\System32", HOME: "C:\\Users\\u" },
      { PATH: "C:\\tools" },
      "win32",
    );
    expect(env).toEqual({ HOME: "C:\\Users\\u", PATH: "C:\\tools" });
  });

  test("POSIX: keys are case-sensitive, so both spellings stay", () => {
    expect(execPluginEnv({ path: "/a" }, { PATH: "/b" }, "linux")).toEqual({
      path: "/a",
      PATH: "/b",
    });
  });

  test("the override wins over an identically-spelled base key too", () => {
    expect(execPluginEnv({ PATH: "C:\\a" }, { PATH: "C:\\b" }, "win32")).toEqual({
      PATH: "C:\\b",
    });
  });
});

// OD1: a `.cmd`/`.bat` cannot be started directly with a trustworthy argv, so it
// goes through `%SystemRoot%\System32\cmd.exe /d /s /c` with the whole command
// line handed over VERBATIM (one quoting dialect, no `%` expansion of our own).
describe("execPluginSpawn .cmd/.bat (OD1)", () => {
  const cmdHost = (env: Record<string, string | undefined> = {}) =>
    winHost({ Path: "C:\\b", PATHEXT: ".COM;.EXE;.BAT;.cmd", ...env }, ["C:\\b\\plug.cmd"]);

  test("runs through cmd.exe, verbatim, every token quoted, the line itself quoted", () => {
    expect(execPluginSpawn({ command: "plug", args: ["a b", "c"] }, cmdHost().host)).toEqual({
      argv: ["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", '""C:\\b\\plug.cmd" "a b" "c""'],
      windowsVerbatimArguments: true,
    });
  });

  test("SystemRoot decides cmd.exe; unset ⇒ C:\\Windows", () => {
    expect(
      execPluginSpawn({ command: "plug" }, cmdHost({ SystemRoot: "D:\\Win" }).host).argv[0],
    ).toBe("D:\\Win\\System32\\cmd.exe");
    expect(execPluginSpawn({ command: "plug" }, cmdHost().host).argv[0]).toBe(
      "C:\\Windows\\System32\\cmd.exe",
    );
  });

  test("what cmd.exe would reinterpret is refused, before any spawn", () => {
    expect(() => execPluginSpawn({ command: "plug", args: ["%Path%"] }, cmdHost().host)).toThrow(
      /argument 1 contains %/,
    );
    expect(() => execPluginSpawn({ command: "plug", args: ["ok", 'a"b'] }, cmdHost().host)).toThrow(
      /argument 2 contains "/,
    );
    expect(() => execPluginSpawn({ command: "plug", args: ["x\ny"] }, cmdHost().host)).toThrow(
      /argument 1 contains/,
    );
    // The resolved PATH may hold one too (`C:\100%\plug.cmd`).
    const pct = winHost({ Path: "C:\\100%\\b", PATHEXT: ".cmd" }, ["C:\\100%\\b\\plug.cmd"]);
    expect(() => execPluginSpawn({ command: "plug" }, pct.host)).toThrow(/contains %/);
  });

  // Review round 3: dropping `!` from CMD_UNSAFE survived the Mac gate, so each
  // remaining character is pinned by its own assertion.
  test("`!`, CR and NUL are refused too (all expand or end a cmd.exe line)", () => {
    expect(() => execPluginSpawn({ command: "plug", args: ["a!b"] }, cmdHost().host)).toThrow(
      /argument 1 contains !/,
    );
    expect(() => execPluginSpawn({ command: "plug", args: ["a\rb"] }, cmdHost().host)).toThrow(
      /argument 1 contains CR/,
    );
    expect(() => execPluginSpawn({ command: "plug", args: ["a\0b"] }, cmdHost().host)).toThrow(
      /argument 1 contains NUL/,
    );
  });

  // Review round 3: a case-sensitive `.cmd` match survived the gate, leaving
  // `.CMD` / `.BAT` unguarded except by the native PC run (T4).
  test("the batch route matches `.CMD` and `.BAT`, whatever the case", () => {
    const upper = winHost({ Path: "C:\\b", PATHEXT: ".EXE;.CMD" }, ["C:\\b\\plug.CMD"]);
    expect(execPluginSpawn({ command: "plug", args: ["a"] }, upper.host)).toEqual({
      argv: ["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", '""C:\\b\\plug.CMD" "a""'],
      windowsVerbatimArguments: true,
    });
    const bat = winHost({ Path: "C:\\b", PATHEXT: ".BAT" }, ["C:\\b\\plug.BAT"]);
    expect(execPluginSpawn({ command: "plug" }, bat.host).windowsVerbatimArguments).toBe(true);
  });
});

describe("execPluginSpawn on POSIX", () => {
  test("byte-identical: the argv as given, and no resolution at all", () => {
    const { host, calls } = winHost({}, []);
    expect(
      execPluginSpawn(
        { command: "kubelogin", args: ["get-token"] },
        { ...host, platform: "linux" },
      ),
    ).toEqual({ argv: ["kubelogin", "get-token"] });
    expect(calls).toEqual([]);
  });
});

/** A real host, with `dir` first on the plugin search path (the twin of production's default). */
function nativeHost(dir: string): ExecPluginHost {
  const path = `${dir};${process.env.Path ?? process.env.PATH ?? ""}`;
  return {
    platform: process.platform,
    env: { ...process.env, Path: path, PATH: path },
    isFile: (candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile() === true,
  };
}

// feat/windows-k8s T4: the one native fact left — a REAL spawn. Each host runs its
// own twin, so no test is skipped anywhere.
describe("runExecPlugin (real spawn)", () => {
  test(IS_WIN
    ? "win32: a bare `plug` resolving to plug.cmd keeps its argument intact"
    : "posix: a plugin script by absolute path yields its token", () => {
    const dir = mkdtempSync(join(tmpdir(), "tentacle-exec-plugin-"));
    // win32: a BARE name, so `PATH` × `PATHEXT` and the `.cmd` route are both real.
    // posix: the script by absolute path (no resolution there).
    let command = "plug";
    if (IS_WIN) {
      writeFileSync(join(dir, "plug.cmd"), '@echo off\r\necho {"status":{"token":"%~1"}}\r\n');
    } else {
      command = join(dir, "plug");
      writeFileSync(command, `#!/bin/sh\nprintf '{"status":{"token":"%s"}}' "$1"\n`);
      chmodSync(command, 0o755);
    }
    const status = runExecPlugin({ command, args: ["a b"] }, nativeHost(dir));
    expect(status.token).toBe("a b");
  });

  test(IS_WIN
    ? "win32: a failing .cmd surfaces its stderr"
    : "posix: a failing plugin surfaces its stderr", () => {
    const dir = mkdtempSync(join(tmpdir(), "tentacle-exec-plugin-"));
    const file = join(dir, IS_WIN ? "boom.cmd" : "boom");
    writeFileSync(
      file,
      IS_WIN
        ? "@echo off\r\necho boom 1>&2\r\nexit /b 3\r\n"
        : "#!/bin/sh\necho boom 1>&2\nexit 3\n",
    );
    if (!IS_WIN) {
      chmodSync(file, 0o755);
    }
    expect(() => runExecPlugin({ command: IS_WIN ? "boom" : file }, nativeHost(dir))).toThrow(
      /failed: boom/,
    );
  });
});
