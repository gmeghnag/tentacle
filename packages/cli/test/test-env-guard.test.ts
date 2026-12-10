import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NONEXISTENT,
  applyTestEnvGuard,
  testScratchBase,
} from "../../../scripts/test-env-guard.ts";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { UNICODE_GLYPHS, glyphSet } from "../../tui/src/glyphs.ts";

const SHELL = {
  TENTACLE_POD_IMAGE: "img",
  TENTACLE_ENGINE: "docker",
  TENTACLE_PROFILE: "p",
  TENTACLE_K8S_TOKEN: "t",
  KUBECONFIG: "/real/kubeconfig",
  DOCKER_HOST: "tcp://real:2375",
  DOCKER_CONTEXT: "prod",
  CONTAINER_HOST: "ssh://real",
  HOME: "/Users/real",
  // win32: `os.homedir()` reads USERPROFILE, not HOME (TRIAGE §2).
  USERPROFILE: "C:\\Users\\real",
};

describe("applyTestEnvGuard", () => {
  test("blanks the env that can reach real infrastructure", () => {
    const env: Record<string, string | undefined> = { ...SHELL };
    // The POSIX endpoint shape: pinned (win32's guard names a pipe instead).
    applyTestEnvGuard(env, "/scratch", "linux");
    expect(env.TENTACLE_POD_IMAGE).toBeUndefined();
    expect(env.TENTACLE_ENGINE).toBeUndefined();
    expect(env.TENTACLE_PROFILE).toBeUndefined();
    expect(env.TENTACLE_K8S_TOKEN).toBeUndefined();
    expect(env.DOCKER_CONTEXT).toBeUndefined();
    expect(env.KUBECONFIG).toStartWith(NONEXISTENT);
    expect(env.DOCKER_HOST).toContain(NONEXISTENT);
    expect(env.CONTAINER_HOST).toContain(NONEXISTENT);
    expect(env.HOME).toBe("/scratch");
    expect(env.USERPROFILE).toBe("/scratch");
  });

  test("pins WT_SESSION so the TUI glyphs are Unicode on any host", () => {
    for (const before of [undefined, "", "real"]) {
      const env: Record<string, string | undefined> = { ...SHELL, WT_SESSION: before };
      applyTestEnvGuard(env, "/scratch");
      expect(env.WT_SESSION).toBeTruthy();
    }
    // The process's own host (preloaded guard) renders the Unicode set even as win32.
    expect(glyphSet({ platform: "win32", env: process.env })).toEqual(UNICODE_GLYPHS);
  });

  test("live-k8s opt-in keeps its server/token, never the image or engine", () => {
    const env: Record<string, string | undefined> = {
      ...SHELL,
      TENTACLE_K8S_SERVER: "https://k:6443",
    };
    applyTestEnvGuard(env, "/scratch");
    expect(env.TENTACLE_K8S_SERVER).toBe("https://k:6443");
    expect(env.TENTACLE_K8S_TOKEN).toBe("t");
    expect(env.TENTACLE_POD_IMAGE).toBeUndefined();
    expect(env.TENTACLE_ENGINE).toBeUndefined();
  });

  test("live-docker opt-in keeps the docker client env and HOME", () => {
    const env: Record<string, string | undefined> = {
      ...SHELL,
      TENTACLE_DOCKER_TESTS: "1",
      TENTACLE_DOCKER_IMAGE: "busybox",
    };
    applyTestEnvGuard(env, "/scratch");
    expect(env.TENTACLE_DOCKER_IMAGE).toBe("busybox");
    expect(env.DOCKER_HOST).toBe("tcp://real:2375");
    expect(env.HOME).toBe("/Users/real");
    expect(env.USERPROFILE).toBe("C:\\Users\\real");
    expect(env.TENTACLE_POD_IMAGE).toBeUndefined();
  });

  test("slow opt-in is kept", () => {
    const env: Record<string, string | undefined> = { ...SHELL, TENTACLE_SLOW_TESTS: "1" };
    applyTestEnvGuard(env, "/scratch");
    expect(env.TENTACLE_SLOW_TESTS).toBe("1");
  });

  // Mutation: drop the keep → the contract test silently runs against the fake
  // on a Mac that asked for the real helper (a green run that proves nothing).
  test("the desktop-helper opt-in keeps its path, and nothing else desktop-ish", () => {
    const env: Record<string, string | undefined> = {
      ...SHELL,
      TENTACLE_DESKTOP_HELPER: "/opt/bin/tentacle-desktop",
      TENTACLE_DESKTOP_OTHER: "x",
    };
    applyTestEnvGuard(env, "/scratch");
    expect(env.TENTACLE_DESKTOP_HELPER).toBe("/opt/bin/tentacle-desktop");
    expect(env.TENTACLE_DESKTOP_OTHER).toBeUndefined();
    // Unset stays unset: the contract test reads it as "not opted in".
    const none: Record<string, string | undefined> = { ...SHELL };
    applyTestEnvGuard(none, "/scratch");
    expect(none.TENTACLE_DESKTOP_HELPER).toBeUndefined();
  });

  // docs/fix/process-tests-parallel-flake.md T1: a child must never boot under
  // the system temp dir (Bun reads every ancestor of its script and cwd), so the
  // guard points the platform's temp variable(s) into the private scratch.
  test("redirects the temp dir into the scratch, on every platform and opt-in", () => {
    const posix: Record<string, string | undefined> = { ...SHELL };
    applyTestEnvGuard(posix, "/scratch", "linux");
    expect(posix.TMPDIR).toBe("/scratch-tmp");
    const win: Record<string, string | undefined> = { ...SHELL };
    applyTestEnvGuard(win, "/scratch", "win32");
    expect(win.TEMP).toBe("/scratch-tmp");
    expect(win.TMP).toBe("/scratch-tmp");
    // The live-docker opt-in keeps the docker env and HOME, never the system temp dir.
    const live: Record<string, string | undefined> = { ...SHELL, TENTACLE_DOCKER_TESTS: "1" };
    applyTestEnvGuard(live, "/scratch", "darwin");
    expect(live.TMPDIR).toBe("/scratch-tmp");
    expect(live.HOME).toBe("/Users/real");
  });

  test("the scratch base is /tmp on POSIX, the OS temp dir on win32", () => {
    expect(testScratchBase("linux")).toBe("/tmp");
    expect(testScratchBase("darwin")).toBe("/tmp");
    expect(testScratchBase("win32")).toBe(tmpdir());
  });
});

describe("the preload is active in this process", () => {
  test("no shell endpoint reaches the tests", () => {
    if (process.env.TENTACLE_DOCKER_TESTS === "1" || process.env.TENTACLE_K8S_SERVER) return;
    expect(process.env.TENTACLE_POD_IMAGE).toBeUndefined();
    expect(process.env.TENTACLE_ENGINE).toBeUndefined();
    expect(process.env.KUBECONFIG).toStartWith(NONEXISTENT);
    expect(process.env.HOME).toContain("tentacle-test-home-");
    // `os.homedir()` itself is snapshotted by bun at process start, so the
    // guard cannot move it in-process; it protects the profile a CHILD reads,
    // which is what the assertions below pin on every host.
    expect(process.env.USERPROFILE).toContain("tentacle-test-home-");
  });

  test("a child process reads the scratch profile, never the real one", () => {
    if (process.env.TENTACLE_DOCKER_TESTS === "1" || process.env.TENTACLE_K8S_SERVER) return;
    const child = spawnSync(process.execPath, ["-e", "console.log(require('os').homedir())"], {
      encoding: "utf8",
    });
    expect(child.stdout).toContain("tentacle-test-home-");
  });

  // T2 — the exact property that kills the flake: this process's temp dir (what
  // every test's `mkdtemp(join(tmpdir(), …))` and so every child's script/cwd
  // derive from) is the private scratch's sibling under /tmp, not the system temp
  // dir — and it is NOT inside HOME (the product's "outside the home" fallback).
  posixOnly("os")("tmpdir() is the scratch's sibling under /tmp, never the system temp dir", () => {
    if (process.env.TENTACLE_DOCKER_TESTS === "1") return;
    const tmp = realpathSync(tmpdir());
    const home = realpathSync(process.env.HOME ?? "");
    expect(tmp).toStartWith(`${realpathSync("/tmp")}/tentacle-test-home-`);
    expect(tmp).toBe(`${home}-tmp`);
    expect(tmp.startsWith(`${home}/`)).toBe(false);
  });
});
