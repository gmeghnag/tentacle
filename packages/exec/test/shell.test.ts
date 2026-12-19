import { describe, expect, test } from "bun:test";
import { findCommandsInPathOnly } from "@tentacle/core";
import {
  NoPosixShellError,
  POSIX_SH,
  type ShellHost,
  hostShell,
  posixShell,
  requirePosixShell,
  resolvePosixShell,
  resolveShell,
  shellArgv,
  shellEnv,
} from "../src/shell.ts";

const posixHost: ShellHost = { platform: "darwin", env: {} };

/** A win32 host with the given env; the drive roots are the ones a real install has. */
function winHost(env: Record<string, string | undefined> = {}): ShellHost {
  return {
    platform: "win32",
    env: {
      ProgramW6432: "C:\\Program Files",
      ProgramFiles: "C:\\Program Files",
      LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
      SystemRoot: "C:\\Windows",
      ...env,
    },
  };
}

describe("resolveShell", () => {
  test("the first executable candidate wins", () => {
    expect(resolveShell(() => true, posixHost)).toEqual({ path: "/bin/bash", kind: "bash" });
  });

  test("a later candidate is found when the earlier ones are not", () => {
    const found = resolveShell((path) => path === "/usr/local/bin/bash", posixHost);
    expect(found).toEqual({ path: "/usr/local/bin/bash", kind: "bash" });
  });

  test("no bash at all falls back to /bin/sh", () => {
    expect(resolveShell(() => false, posixHost)).toEqual({ path: "/bin/sh", kind: "sh" });
  });

  test("the fixed order is /bin, /usr/bin, /usr/local/bin — never PATH", () => {
    const asked: string[] = [];
    resolveShell((path) => {
      asked.push(path);
      return false;
    }, posixHost);
    expect(asked).toEqual(["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"]);
  });
});

describe("resolveShell on win32 (docs/feat/windows-shell.md D2)", () => {
  test("Git Bash is <root>\\usr\\bin\\bash.exe, from ProgramW6432", () => {
    expect(resolveShell(() => true, winHost())).toEqual({
      path: "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
      kind: "bash",
      gitRoot: "C:\\Program Files\\Git",
    });
  });

  test("the native Program Files is probed when ProgramW6432 is absent", () => {
    const host = winHost({ ProgramW6432: undefined });
    const shell = resolveShell((path) => path.startsWith("C:\\Program Files\\Git"), host);
    expect(shell.gitRoot).toBe("C:\\Program Files\\Git");
  });

  test("winget's USER scope (%LOCALAPPDATA%\\Programs\\Git) is probed last", () => {
    const host = winHost({ ProgramW6432: undefined, ProgramFiles: undefined });
    const shell = resolveShell(
      (path) => path === "C:\\Users\\alice\\AppData\\Local\\Programs\\Git\\usr\\bin\\bash.exe",
      host,
    );
    expect(shell).toEqual({
      path: "C:\\Users\\alice\\AppData\\Local\\Programs\\Git\\usr\\bin\\bash.exe",
      kind: "bash",
      gitRoot: "C:\\Users\\alice\\AppData\\Local\\Programs\\Git",
    });
  });

  test("bin\\bash.exe and System32\\bash.exe (WSL) are never picked, even if executable", () => {
    const asked: string[] = [];
    const shell = resolveShell((path) => {
      asked.push(path);
      return true;
    }, winHost());
    expect(shell.path).toBe("C:\\Program Files\\Git\\usr\\bin\\bash.exe");
    expect(
      asked.some((path) => path.endsWith("\\bin\\bash.exe") && !path.includes("\\usr\\")),
    ).toBe(false);
    expect(asked.some((path) => path.includes("System32"))).toBe(false);
  });

  test("a relative or empty root is ignored — a planted Git is never a candidate", () => {
    const asked: string[] = [];
    const shell = resolveShell(
      (path) => {
        asked.push(path);
        return false;
      },
      winHost({ ProgramW6432: "Git", ProgramFiles: "", LOCALAPPDATA: "..\\..\\evil" }),
    );
    expect(asked).toEqual(["C:\\Program Files\\PowerShell\\7\\pwsh.exe"]);
    expect(shell.path).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  test("no Git → pwsh", () => {
    const shell = resolveShell(
      (path) => path === "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      winHost(),
    );
    expect(shell).toEqual({ path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", kind: "pwsh" });
  });

  test("no Git and no pwsh → powershell.exe, which is always present", () => {
    const shell = resolveShell(() => false, winHost());
    expect(shell).toEqual({
      path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      kind: "pwsh",
    });
  });

  test("no SystemRoot still yields an absolute powershell.exe", () => {
    const shell = resolveShell(() => false, winHost({ SystemRoot: undefined }));
    expect(shell.path.startsWith("C:\\")).toBe(true);
    expect(shell.kind).toBe("pwsh");
  });
});

describe("resolvePosixShell (docs/feat/windows-shell.md D1)", () => {
  test("POSIX is unchanged: /bin/sh", () => {
    expect(resolvePosixShell(() => true, posixHost)).toEqual(POSIX_SH);
    expect(resolvePosixShell(() => false, posixHost)).toEqual(POSIX_SH);
  });

  test("win32: Git Bash only", () => {
    expect(resolvePosixShell(() => true, winHost())).toEqual({
      path: "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
      kind: "bash",
      gitRoot: "C:\\Program Files\\Git",
    });
  });

  test("win32 without Git Bash is undefined — never /bin/sh, never PowerShell", () => {
    const host = winHost();
    expect(resolvePosixShell((path) => path.endsWith("pwsh.exe"), host)).toBeUndefined();
    expect(resolvePosixShell(() => false, host)).toBeUndefined();
  });
});

describe("shellArgv", () => {
  test("bash runs non-login, non-interactive, and not in POSIX mode", () => {
    expect(shellArgv({ path: "/bin/bash", kind: "bash" }, "echo hi")).toEqual([
      "/bin/bash",
      "--noprofile",
      "--norc",
      "-c",
      "echo hi",
    ]);
  });

  test("sh gets exactly -c", () => {
    expect(shellArgv(POSIX_SH, "echo hi")).toEqual(["/bin/sh", "-c", "echo hi"]);
  });

  test("PowerShell runs the command non-interactively, with no logo and no profile", () => {
    expect(shellArgv({ path: "C:\\pwsh.exe", kind: "pwsh" }, "Get-ChildItem")).toEqual([
      "C:\\pwsh.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-ChildItem",
    ]);
  });
});

describe("shellEnv", () => {
  // docs/fix/compiled-autoload.md: a command line the person typed finds programs as
  // in their own terminal. Mutation: pass the variable on → red.
  test("drops the variable tentacle set for its own lookups, keeps the person's", () => {
    const ours: Record<string, string | undefined> = { A: "1" };
    findCommandsInPathOnly("win32", ours);
    const theirs = { A: "1", NoDefaultCurrentDirectoryInExePath: "1" };
    for (const shell of [
      POSIX_SH,
      { path: "/bin/bash", kind: "bash" },
      { path: "C:\\pwsh.exe", kind: "pwsh" },
    ] as const) {
      expect(shellEnv(shell, ours)).toEqual({ A: "1" });
      expect(shellEnv(shell, theirs)).toEqual(theirs);
    }
  });

  const gitBash: ShellHost = winHost();
  const shell = resolveShell(() => true, gitBash);

  test("Git Bash prepends its two dirs to the EXISTING Path key, adding no PATH key", () => {
    const env = shellEnv(shell, { Path: "C:\\Windows\\System32", BASH_ENV: "x.sh" });
    expect(env.Path).toBe(
      "C:\\Program Files\\Git\\usr\\bin;C:\\Program Files\\Git\\mingw64\\bin;C:\\Windows\\System32",
    );
    expect(env.BASH_ENV).toBeUndefined();
    expect("PATH" in env).toBe(false);
  });

  test("Git Bash with no PATH key at all gets one holding Git's dirs", () => {
    const env = shellEnv(shell, { HOME: "C:\\Users\\u" });
    expect(env.PATH).toBe("C:\\Program Files\\Git\\usr\\bin;C:\\Program Files\\Git\\mingw64\\bin");
  });

  test("an inherited BASH_ENV is dropped for bash, and the base is not mutated", () => {
    const base = { PATH: "/usr/bin", BASH_ENV: "/tmp/env.sh" };
    const env = shellEnv({ path: "/bin/bash", kind: "bash" }, base);
    expect(env.BASH_ENV).toBeUndefined();
    expect(base.BASH_ENV).toBe("/tmp/env.sh");
  });

  test("sh and pwsh env is passed through untouched", () => {
    const base = { PATH: "/usr/bin:/bin", BASH_ENV: "/tmp/env.sh" };
    expect(shellEnv(POSIX_SH, base)).toEqual(base);
    expect(shellEnv({ path: "C:\\pwsh.exe", kind: "pwsh" }, base)).toEqual(base);
  });
});

describe("hostShell / posixShell", () => {
  test("hostShell names a real path and is cached (one resolution per process)", () => {
    const first = hostShell();
    const absolute = process.platform === "win32" ? /^[a-zA-Z]:[\\/]/ : /^\//;
    expect(absolute.test(first.path)).toBe(true);
    expect(hostShell()).toBe(first);
  });

  test("posixShell is cached and agrees with requirePosixShell", () => {
    const first = posixShell();
    expect(posixShell() === first).toBe(true);
    // Which answer is the pure `resolvePosixShell` tests' job; here: the cached
    // one, or (win32 without Git Bash) the typed refusal, never a /bin/sh ENOENT.
    if (first === undefined) {
      expect(() => requirePosixShell()).toThrow(NoPosixShellError);
    } else {
      expect(requirePosixShell()).toBe(first);
    }
  });
});
