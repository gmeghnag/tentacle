/**
 * The test home guard (docs/fix/test-real-home): a test's code must never reach
 * the DEVELOPER's home, whichever route it takes. `applyTestEnvGuard` can only
 * assign `process.env.HOME`/`USERPROFILE`; `os.homedir()` and `os.userInfo()`
 * answer the real home (measured: `os.homedir()`, `userInfo().homedir`, a
 * default-env child's `sh ~` and a child `bun`), and so does every
 * `Bun.spawn`/`Bun.spawnSync` child started with NO `env` — a mutated
 * `process.env` does not reach its env (docs/fix/test-real-home, facts 1–4).
 * Production code asks `os.homedir()` (e.g. `packages/cli/src/browser-install.ts`
 * built a real browser host manifest), so the scratch must be answered by the
 * API, not only by the variable.
 *
 * `applyHomeGuard` closes both routes without restarting the process:
 *
 * 1. `node:os` is mocked (`bun:test`'s `mock.module`) for ESM — named, namespace
 *    and dynamic `import()` — and the `require("node:os")` exports object is
 *    patched in place, which is what CJS `require` and a DEFAULT import read.
 *    Only `homedir`/`userInfo` change: `userInfo().username/uid/shell` stay real,
 *    the environment stays this file's protected one, and `mock.restore()` in a
 *    test does not undo it (module mocks are process-wide; last writer wins).
 * 2. `Bun.spawn`/`Bun.spawnSync` are wrapped so that options with NO `env`
 *    (or no options) become `{ ...process.env }` — the guarded, mutated env,
 *    captured at call time. An explicit `env` (even `{}`) passes through
 *    untouched, and `node:child_process` already inherits `process.env`.
 *    `Bun.$` needs no wrapper: measured, it already reads the mutated
 *    `process.env`.
 *
 * The live-docker opt-in (`TENTACLE_DOCKER_TESTS=1`) keeps the REAL home on
 * purpose (pulling images reads the real `~/.docker`), so it skips this guard —
 * the caller passes that decision in, from `applyTestEnvGuard`'s return.
 */
import { mock } from "bun:test";
import { createRequire } from "node:module";
import * as realOs from "node:os";

type Env = Record<string, string | undefined>;

/** Spawn options the guard inspects: only the presence of `env` matters. */
export type SpawnOptions = { env?: Env } & Record<string, unknown>;

/** The narrow shape of `Bun.spawn`/`Bun.spawnSync` this guard wraps. */
export type SpawnCall = (command: string | string[], options?: SpawnOptions) => unknown;

/** What the guard mutates: the global `Bun` object by default. */
export interface SpawnHost {
  spawn: SpawnCall;
  spawnSync: SpawnCall;
}

/** `require("node:os")`'s exports object (patched in place) and its `default`. */
interface MutableOsExports {
  homedir: unknown;
  userInfo: unknown;
  default?: { homedir: unknown; userInfo: unknown };
}

export interface HomeGuardDeps {
  /**
   * The live-docker opt-in's decision (`applyTestEnvGuard`'s `liveDocker`):
   * true keeps everything real, so there is nothing to patch.
   */
  liveDocker: boolean;
  /** The module the patched members copy from (tests inject a fake). */
  osModule?: typeof realOs;
  /** `bun:test`'s `mock.module`, injected so a unit test can see the factory. */
  mockModule?: (specifier: string, factory: () => Record<string, unknown>) => void;
  /** The `require("node:os")` exports object to patch (tests inject a fake). */
  requireOs?: () => MutableOsExports;
  /** The object holding `spawn`/`spawnSync` (tests inject a fake). */
  spawnHost?: SpawnHost;
}

/** `options` with the guarded env, unless the caller named its own `env`. */
function withGuardedEnv(options: SpawnOptions | undefined): SpawnOptions {
  if (options !== undefined && options.env !== undefined) return options;
  return { ...options, env: { ...process.env } };
}

export function applyHomeGuard(scratch: string, deps: HomeGuardDeps): void {
  if (deps.liveDocker) return;
  const os = deps.osModule ?? realOs;
  const mockModule =
    deps.mockModule ??
    ((specifier: string, factory: () => Record<string, unknown>) => {
      mock.module(specifier, factory);
    });
  const base = { ...os };
  const homedir = (): string => scratch;
  const userInfo = ((options?: unknown) => ({
    ...base.userInfo(options as never),
    homedir: scratch,
  })) as unknown as typeof os.userInfo;

  // ESM: named, namespace and dynamic `import()` — the factory copies the
  // originals FIRST (a live-namespace read would recurse).
  mockModule("node:os", () => ({ ...base, homedir, userInfo }));

  // CJS `require`, and a default import (which reads the same exports object).
  const requireOs = deps.requireOs ?? (() => createRequire(import.meta.url)("node:os"));
  const exports = requireOs();
  exports.homedir = homedir;
  exports.userInfo = userInfo;
  if (exports.default !== undefined) {
    exports.default.homedir = homedir;
    exports.default.userInfo = userInfo;
  }

  // Children started with no `env` get the guarded one.
  const host = deps.spawnHost ?? (Bun as unknown as SpawnHost);
  const spawn = host.spawn;
  const spawnSync = host.spawnSync;
  host.spawn = (command, options) => spawn.call(host, command, withGuardedEnv(options));
  host.spawnSync = (command, options) => spawnSync.call(host, command, withGuardedEnv(options));
}
