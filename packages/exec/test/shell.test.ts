import { describe, expect, test } from "bun:test";
import { POSIX_SH, hostShell, resolveShell, shellArgv } from "../src/shell.ts";

describe("resolveShell", () => {
  test("the first executable candidate wins", () => {
    expect(resolveShell(() => true)).toEqual({ path: "/bin/bash", kind: "bash" });
  });

  test("a later candidate is found when the earlier ones are not", () => {
    const found = resolveShell((path) => path === "/usr/local/bin/bash");
    expect(found).toEqual({ path: "/usr/local/bin/bash", kind: "bash" });
  });

  test("no bash at all falls back to /bin/sh", () => {
    expect(resolveShell(() => false)).toEqual({ path: "/bin/sh", kind: "sh" });
  });

  test("the fixed order is /bin, /usr/bin, /usr/local/bin — never PATH", () => {
    const asked: string[] = [];
    resolveShell((path) => {
      asked.push(path);
      return false;
    });
    expect(asked).toEqual(["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"]);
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
});

describe("hostShell", () => {
  test("names a real path and is cached (one resolution per process)", () => {
    const first = hostShell();
    expect(first.path.startsWith("/")).toBe(true);
    expect(hostShell()).toBe(first);
  });
});
