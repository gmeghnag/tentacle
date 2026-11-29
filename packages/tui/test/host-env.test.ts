/**
 * docs/feat/windows-wsl2.md D1 — WSL detection, through injected effects: no
 * test may depend on the host being, or not being, WSL.
 */
import { describe, expect, test } from "bun:test";
import { type HostEnv, isWsl } from "../src/host-env.ts";

/** The real `/proc/version` of each kernel family, shortened. */
const WSL2_VERSION =
  "Linux version 5.15.153.1-microsoft-standard-WSL2 (root@941d701f84f1) (gcc (GCC) 11.2.0) #1 SMP Fri Mar 29 23:14:13 UTC 2024";
const WSL1_VERSION =
  "Linux version 4.4.0-19041-Microsoft (Microsoft@Microsoft.com) (gcc version 5.4.0) #1237-Microsoft Sat Sep 11 14:32:00 PST 2021";
const PLAIN_VERSION =
  "Linux version 6.5.0-35-generic (buildd@lcy02-amd64-080) (x86_64-linux-gnu-gcc-12) #35-Ubuntu SMP";

/** A host whose `/proc/version` read is counted, so "not read" is provable. */
function host(platform: string, env: Record<string, string | undefined>, version: string) {
  const reads: string[] = [];
  const deps: Partial<HostEnv> = {
    platform,
    env,
    readFile: (path) => {
      reads.push(path);
      if (version === "EACCES") {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }
      return version;
    },
  };
  return { deps, reads };
}

describe("isWsl (docs/feat/windows-wsl2.md D1)", () => {
  test("darwin is never WSL, and /proc/version is not even read", () => {
    const h = host("darwin", { WSL_DISTRO_NAME: "Ubuntu" }, WSL2_VERSION);
    expect(isWsl(h.deps)).toBe(false);
    expect(h.reads).toEqual([]);
  });

  test("linux + the env var Windows puts in every interop shell ⇒ WSL", () => {
    const h = host("linux", { WSL_DISTRO_NAME: "Ubuntu" }, PLAIN_VERSION);
    expect(isWsl(h.deps)).toBe(true);
  });

  test("an env-less shell (sudo, a service, ssh) is decided by the kernel string", () => {
    const h = host("linux", {}, WSL2_VERSION);
    expect(isWsl(h.deps)).toBe(true);
    expect(h.reads).toEqual(["/proc/version"]);
  });

  test("WSL1's `Microsoft` marker counts too", () => {
    expect(isWsl(host("linux", {}, WSL1_VERSION).deps)).toBe(true);
  });

  test("a plain Linux kernel with no env var is not WSL", () => {
    expect(isWsl(host("linux", {}, PLAIN_VERSION).deps)).toBe(false);
  });

  test("an EMPTY env var (not undefined) still falls through to the kernel string", () => {
    expect(isWsl(host("linux", { WSL_DISTRO_NAME: "" }, PLAIN_VERSION).deps)).toBe(false);
    expect(isWsl(host("linux", { WSL_DISTRO_NAME: "" }, WSL2_VERSION).deps)).toBe(true);
  });

  test("an unreadable /proc/version ⇒ false, never a throw", () => {
    expect(isWsl(host("linux", {}, "EACCES").deps)).toBe(false);
    expect(
      isWsl({
        platform: "linux",
        env: {},
        readFile: () => {
          throw new Error("boom");
        },
      }),
    ).toBe(false);
  });

  test("the defaults are the process's own (platform/process.env/readFileSync)", () => {
    // No fake: only that it answers a boolean without throwing on this host.
    expect(typeof isWsl()).toBe("boolean");
  });
});
