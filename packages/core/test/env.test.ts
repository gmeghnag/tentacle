import { describe, expect, test } from "bun:test";
import {
  findCommandsInPathOnly,
  isOwnPathOnlyVariable,
  isSensitiveEnvKey,
  scrubSensitiveEnv,
} from "../src/env.ts";

describe("isSensitiveEnvKey", () => {
  test("flags keys that look like secrets", () => {
    for (const key of [
      "TENTACLE_MODEL_API_KEY",
      "OPENAI_API_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "TENTACLE_REMOTE_TOKEN",
      "GITHUB_TOKEN",
      "DB_PASSWORD",
      "SOME_PRIVATE_KEY",
      "GOOGLE_CREDENTIALS",
      "TENTACLE_POD_TLS_KEY",
      "TENTACLE_POD_TLS_CERT",
      "TENTACLE_POD_TLS_CA",
    ]) {
      expect(isSensitiveEnvKey(key)).toBe(true);
    }
  });

  test("leaves ordinary vars alone", () => {
    for (const key of [
      "PATH",
      "HOME",
      "LANG",
      "TERM",
      "PWD",
      "SHELL",
      "TENTACLE_POD_TLS_INSECURE",
    ]) {
      expect(isSensitiveEnvKey(key)).toBe(false);
    }
  });
});

describe("scrubSensitiveEnv", () => {
  test("drops secret keys and undefined values, keeps the rest", () => {
    const scrubbed = scrubSensitiveEnv({
      PATH: "/usr/bin",
      HOME: "/home/u",
      TENTACLE_MODEL_API_KEY: "sk-secret",
      GITHUB_TOKEN: "ghp_x",
      TENTACLE_POD_TLS_CA: "ca-pem",
      TENTACLE_POD_TLS_INSECURE: "1",
      EMPTY: undefined,
    });
    expect(scrubbed).toEqual({ PATH: "/usr/bin", HOME: "/home/u", TENTACLE_POD_TLS_INSECURE: "1" });
    expect(scrubbed).not.toHaveProperty("TENTACLE_MODEL_API_KEY");
    expect(scrubbed).not.toHaveProperty("GITHUB_TOKEN");
    expect(scrubbed).not.toHaveProperty("TENTACLE_POD_TLS_CA");
  });
});

describe("scrubSensitiveEnv: tentacle-scoped vars (docs/feat/hook-env-dirs.md)", () => {
  test("an inherited TENTACLE_PACKAGE_DIR never reaches a child; tentacle sets it per child", () => {
    expect(scrubSensitiveEnv({ PATH: "/bin", TENTACLE_PACKAGE_DIR: "/stale" })).toEqual({
      PATH: "/bin",
    });
  });
});

// docs/fix/compiled-autoload.md: on Windows a plain name is looked up in the
// current folder first. The lookup itself is the system's: `scripts/smoke-binary.ts`
// checks it there on the real binary; `exec/test/shell.test.ts` the person's shell.
describe("findCommandsInPathOnly", () => {
  test("win32: sets the variable, and a program tentacle starts itself inherits it", () => {
    const env: Record<string, string | undefined> = { PATH: "x" };
    findCommandsInPathOnly("win32", env);
    expect(env).toEqual({ PATH: "x", NoDefaultCurrentDirectoryInExePath: "tentacle" });
    expect(scrubSensitiveEnv(env)).toEqual(env as Record<string, string>);
  });

  test("win32: a value the person set stays, and is not taken for ours", () => {
    const env = { NoDefaultCurrentDirectoryInExePath: "1" };
    findCommandsInPathOnly("win32", env);
    expect(env).toEqual({ NoDefaultCurrentDirectoryInExePath: "1" });
    expect(isOwnPathOnlyVariable("NoDefaultCurrentDirectoryInExePath", "1")).toBe(false);
  });

  test("elsewhere: nothing is set", () => {
    const env = {};
    findCommandsInPathOnly("darwin", env);
    findCommandsInPathOnly("linux", env);
    expect(env).toEqual({});
  });
});
