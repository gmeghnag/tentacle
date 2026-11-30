import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FileTooLargeError } from "@tentacle/core";
import { HostExecution } from "../src/index.ts";
import { NoPosixShellError, hostShell, posixShell, resolveShell } from "../src/shell.ts";

/** The POSIX role's path on this host: `/bin/sh` on POSIX, Git Bash on win32. */
function posixPath(): string {
  return posixShell()?.path ?? "/bin/sh";
}

/**
 * The shell's own name as the shell reports it (`$0`): win32 MSYS answers
 * `/usr/bin/bash` for the `C:\…\usr\bin\bash.exe` we spawned, so comparing the
 * full paths would compare the two worlds' spellings, not the shell.
 */
function shellName(path: string): string {
  return (path.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "");
}

let dir: string;
let env: HostExecution;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-exec-"));
  env = new HostExecution({ cwd: dir });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("HostExecution", () => {
  test("captures stdout and a zero exit code", async () => {
    const r = await env.exec("echo hello");
    expect(r.stdout.trim()).toBe("hello");
    expect(r.exitCode).toBe(0);
  });

  test("writes options.stdin to the child and closes it", async () => {
    const r = await env.exec("cat", { stdin: "hello" });
    expect(r.stdout).toBe("hello");
    expect(r.exitCode).toBe(0);
  });

  test("without options.stdin the child's stdin is empty (ignored)", async () => {
    const r = await env.exec("cat");
    expect(r.stdout).toBe("");
  });

  test("reports a non-zero exit code and stderr", async () => {
    const r = await env.exec("echo oops 1>&2; exit 3");
    expect(r.exitCode).toBe(3);
    expect(r.stderr.trim()).toBe("oops");
  });

  test("runs in the configured working directory", async () => {
    const r = await env.exec("pwd");
    // macOS temp dirs are symlinked (/var -> /private/var), so compare the
    // unique basename rather than the full path.
    expect(basename(r.stdout.trim())).toBe(basename(dir));
  });

  test("write then read round-trips a relative path", async () => {
    await env.writeFile("note.txt", "content here");
    expect(await env.readFile("note.txt")).toBe("content here");
  });

  test("a timeout aborts a long-running command", async () => {
    const r = await env.exec("sleep 5", { timeoutMs: 100 });
    expect(r.exitCode).not.toBe(0);
  });

  test("an external abort signal kills the command", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const r = await env.exec("sleep 5", { signal: ac.signal });
    expect(r.exitCode).not.toBe(0);
  });
});

describe("readBytes", () => {
  test("round-trips a file's bytes and refuses nothing under the limit", async () => {
    const path = join(dir, "bytes.bin");
    await writeFile(path, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]));
    const bytes = await env.readBytes(path, { maxBytes: 1024 });
    expect([...bytes]).toEqual([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]);
  });

  test("readLimitBytes returns only the head", async () => {
    const path = join(dir, "head.bin");
    await writeFile(path, "0123456789");
    expect(new TextDecoder().decode(await env.readBytes(path, { readLimitBytes: 4 }))).toBe("0123");
  });

  test("a relative path resolves against the configured cwd, as readFile does", async () => {
    await writeFile(join(dir, "relative.txt"), "via cwd");
    expect(new TextDecoder().decode(await env.readBytes("relative.txt"))).toBe("via cwd");
  });

  test("a file over maxBytes is refused before its content is read", async () => {
    const path = join(dir, "big.bin");
    const handle = await open(path, "w");
    await handle.truncate(4096);
    await handle.close();

    const realFile = Bun.file;
    let opens = 0;
    Bun.file = ((...args: Parameters<typeof realFile>) => {
      opens += 1;
      return realFile(...args);
    }) as typeof Bun.file;
    let error: unknown;
    try {
      await env.readBytes(path, { maxBytes: 1024 });
    } catch (caught) {
      error = caught;
    } finally {
      Bun.file = realFile;
    }
    expect(error).toBeInstanceOf(FileTooLargeError);
    expect((error as FileTooLargeError).sizeBytes).toBe(4096);
    expect((error as Error).message).toContain("MiB limit");
    expect(opens).toBe(0);
  });

  test("a missing file explains itself with the configured readHint", async () => {
    const hinted = new HostExecution({
      cwd: dir,
      readHint: () => "that spilled output was removed with its session",
    });
    await expect(hinted.readBytes(join(dir, "gone.bin"))).rejects.toThrow(
      /removed with its session/,
    );
    await expect(hinted.readFile(join(dir, "gone.bin"))).rejects.toThrow(
      /removed with its session/,
    );
  });

  test("a directory is not a regular file", async () => {
    await expect(env.readBytes(dir)).rejects.toThrow(/not a regular file/);
  });
});

describe("which shell a command runs in (docs/fix/shell-bash.md)", () => {
  /** The host's own answer — the same one the shell tool's description carries. */
  const shell = hostShell();

  test("a model shell call runs in the host's preferred shell, not /bin/sh", async () => {
    if (shell.kind === "pwsh") {
      // win32 without Git Bash: the model role is PowerShell, and this proves it.
      const r = await env.exec("Write-Output $PSVersionTable.PSVersion.Major", {
        modelShell: true,
      });
      expect(r.exitCode).toBe(0);
      expect(Number(r.stdout.trim())).toBeGreaterThan(0);
      return;
    }
    // A real bashism: `a=(x y)` is a syntax error in dash (and in bash's POSIX
    // mode), so this proves WHICH shell ran, not just what `$0` says.
    const r = await env.exec('echo "$0"; a=(x y); echo "${a[1]}"', { modelShell: true });
    expect(shellName(r.stdout.split("\n")[0]?.trim() ?? "")).toBe(shellName(shell.path));
    expect(r.exitCode).toBe(0);
    expect(r.stdout.split("\n")[1]?.trim()).toBe("y");
  });

  test("that shell is plain bash, not POSIX mode", async () => {
    if (shell.kind !== "bash") {
      return; // no bash on this host: the fallback IS /bin/sh
    }
    // bash answers 1 (not in POSIX mode); bash-as-sh answers 0.
    const r = await env.exec("[[ -o posix ]]", { modelShell: true });
    expect(r.exitCode).toBe(1);
  });

  test("a background job runs in the preferred shell too", async () => {
    if (shell.kind === "pwsh") {
      return; // covered by the model-shell test above; `$0` is not a thing in PowerShell
    }
    const handle = env.spawnBackground('echo "$0"');
    const text = await new Response(handle.stdout).text();
    await handle.exited;
    expect(shellName(text.trim())).toBe(shellName(shell.path));
  });

  test("a command that is not a model shell call stays on the POSIX role", async () => {
    const r = await env.exec('echo "$0"');
    // `/bin/sh` on POSIX; Git Bash on win32 (docs/feat/windows-shell.md D1).
    expect(shellName(r.stdout.trim())).toBe(shellName(posixPath()));
  });

  test("the shell is a seam: a model call uses the configured shell", async () => {
    const fallback = resolveShell(() => false);
    const noBash = new HostExecution({ cwd: dir, shell: fallback });
    if (fallback.kind === "pwsh") {
      // win32: no Git, no pwsh → the last resort is powershell.exe, never /bin/sh (D2).
      const r = await noBash.exec("Write-Output 7", { modelShell: true });
      expect(r.stdout.trim()).toBe("7");
      return;
    }
    const r = await noBash.exec('echo "$0"', { modelShell: true });
    expect(r.stdout.trim()).toBe("/bin/sh");
  });

  test("a host without a POSIX shell refuses with NoPosixShellError, not ENOENT (D1)", async () => {
    // The win32-without-Git answer, injected so it runs on every host.
    const noGit = new HostExecution({ cwd: dir, posixShell: null });
    await expect(noGit.exec("true")).rejects.toThrow(NoPosixShellError);
    await expect(noGit.exec("true")).rejects.toThrow(/winget install Git\.Git/);
    // The model role is NOT the POSIX role: it still runs.
    const r = await noGit.exec("echo ok", { modelShell: true });
    expect(r.stdout.trim()).toBe("ok");
  });

  test("an inherited BASH_ENV is dropped for a model shell; an explicit one is honoured", async () => {
    const marker = join(dir, "bash-env-marker.sh");
    await writeFile(marker, 'echo "sourced-marker"\n');
    const saved = process.env.BASH_ENV;
    process.env.BASH_ENV = marker;
    try {
      // Non-interactive bash sources BASH_ENV; sh never did. Leaving it in place
      // would run code the approved command never named.
      const inherited = await env.exec("true", { modelShell: true });
      expect(inherited.stdout).not.toContain("sourced-marker");
      // An explicit value is a caller opt-in (same policy as `options.env`).
      if (shell.kind === "bash") {
        const explicit = await env.exec("true", { modelShell: true, env: { BASH_ENV: marker } });
        expect(explicit.stdout).toContain("sourced-marker");
      }
    } finally {
      if (saved === undefined) {
        Reflect.deleteProperty(process.env, "BASH_ENV");
      } else {
        process.env.BASH_ENV = saved;
      }
    }
  });
});

describe("child env scrubbing", () => {
  const SECRET = "leak-me";

  // Set env vars for the duration of `fn`, then restore their exact prior
  // state (so the suite stays hermetic regardless of the host environment).
  async function withEnv(vars: Record<string, string>, fn: () => Promise<void>): Promise<void> {
    const saved: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(vars)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    try {
      await fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key as string];
        } else {
          process.env[key] = value;
        }
      }
    }
  }

  test("exec does not leak inherited secret-looking vars (PATH still present)", async () => {
    await withEnv({ TENTACLE_MODEL_API_KEY: SECRET, MY_ACCESS_TOKEN: SECRET }, async () => {
      const r = await env.exec("printenv");
      const lines = r.stdout.split("\n");
      expect(lines).not.toContain(`TENTACLE_MODEL_API_KEY=${SECRET}`);
      expect(lines).not.toContain(`MY_ACCESS_TOKEN=${SECRET}`);
      // Ordinary vars the child needs must survive the scrub.
      expect(lines.some((l) => l.startsWith("PATH="))).toBe(true);
    });
  });

  test("spawnBackground does not leak inherited secret-looking vars either", async () => {
    await withEnv({ TENTACLE_MODEL_API_KEY: SECRET }, async () => {
      const handle = env.spawnBackground("printenv");
      const text = await new Response(handle.stdout).text();
      await handle.exited;
      expect(text).not.toContain(`TENTACLE_MODEL_API_KEY=${SECRET}`);
      expect(text.split("\n").some((l) => l.startsWith("PATH="))).toBe(true);
    });
  });

  test("an explicit options.env var is still honoured (even if secret-looking)", async () => {
    // Pins the policy: only the *ambient* env is scrubbed; an explicit
    // caller value is an opt-in (same as the MCP stdio transport).
    const r = await env.exec('echo "${MY_CUSTOM_TOKEN:-unset}"', {
      env: { MY_CUSTOM_TOKEN: "explicit" },
    });
    expect(r.stdout.trim()).toBe("explicit");
  });
});

describe("a command this instance killed is reported as killed (D6)", () => {
  test("exec maps a kill to 124", async () => {
    const r = await env.exec("sleep 5", { timeoutMs: 150 });
    expect(r.exitCode).toBe(124);
  });

  test("a background job killed while running keeps a null exit code", async () => {
    const handle = env.spawnBackground("echo started; sleep 10");
    const reader = handle.stdout.getReader();
    await reader.read(); // "started" — the child is up
    reader.releaseLock();
    expect(handle.kill()).toBe(true);
    // null, not the OS's code for a terminated process: the caller must still
    // see "killed", not a clean exit (win32's TerminateJobObject reports one).
    expect(await handle.exited).toBeNull();
  });
});
