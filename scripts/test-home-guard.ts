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
 * `applyHomeGuard` closes every route without restarting the process:
 *
 * 1. `node:os` is mocked (`bun:test`'s `mock.module`) for ESM — named, namespace
 *    and dynamic `import()` — and the `require("node:os")` exports object is
 *    patched in place, which is what CJS `require` and a DEFAULT import read.
 *    Only `homedir`/`userInfo` change: `userInfo().username/uid/shell` stay real,
 *    the environment stays this file's protected one, and `mock.restore()` in a
 *    test does not undo it (module mocks are process-wide; last writer wins).
 * 2. `Bun.spawn`/`Bun.spawnSync` are wrapped so that options with NO `env`
 *    (or no options) become `{ ...process.env }` — the guarded, mutated env,
 *    captured at call time. The OBJECT form (`Bun.spawn({ cmd })`) carries its
 *    env on the command, so that object gets `env` when it has none; an explicit
 *    `env` (even `{}`) passes through untouched either way, and
 *    `node:child_process` already inherits `process.env`. `Bun.$` needs no
 *    wrapper: measured, it already reads the mutated `process.env`.
 * 3. `Worker` is wrapped so that every worker inherits the guarded env AND
 *    preloads `scripts/test-home-guard-worker.ts`, which re-applies this same
 *    patch inside the worker's fresh realm (measured: a Worker's default env
 *    comes from the OS, and the parent's `node:os` mock does not reach it). An
 *    explicit worker `env` is honoured and only gets the preload.
 *
 * The live-docker opt-in (`TENTACLE_DOCKER_TESTS=1`) keeps the REAL home on
 * purpose (pulling images reads the real `~/.docker`), so it skips this guard —
 * the caller passes that decision in, from `applyTestEnvGuard`'s return.
 */
import { mock } from "bun:test";
import { createRequire } from "node:module";
import * as realOs from "node:os";
import { join } from "node:path";

type Env = Record<string, string | undefined>;

/** Spawn options the guard inspects: only the presence of `env` matters. */
export type SpawnOptions = { env?: Env } & Record<string, unknown>;

/** Bun's object form (`Bun.spawn({ cmd, env })`): the env lives on the command. */
export type SpawnObject = { cmd: string | string[]; env?: Env } & Record<string, unknown>;

/** The narrow shape of `Bun.spawn`/`Bun.spawnSync` this guard wraps. */
export type SpawnCall = (
  command: string | string[] | SpawnObject,
  options?: SpawnOptions,
) => unknown;

/** What the guard mutates: the global `Bun` object by default. */
export interface SpawnHost {
  spawn: SpawnCall;
  spawnSync: SpawnCall;
}

/** Worker options the guard touches (`env`, `preload`): the rest passes through. */
export type WorkerOptions = { env?: Env; preload?: string[] } & Record<string, unknown>;

/** The narrow shape of the global `Worker` this guard wraps. */
export type WorkerConstructor = new (script: string | URL, options?: WorkerOptions) => object;

/** What the guard mutates: the global scope holding `Worker` by default. */
export interface WorkerHost {
  Worker: WorkerConstructor;
}

/**
 * The env marker a guarded worker's preload reads for its scratch: a worker's
 * default env comes from the OS, not from the guard's mutated `process.env`.
 */
export const WORKER_SCRATCH_ENV = "TENTACLE_TEST_HOME";

/** What every guarded worker preloads: the worker-side half of this guard. */
export const workerGuardPath = join(import.meta.dir, "test-home-guard-worker.ts");

/** `require("node:os")`'s exports object (patched in place) and its `default`. */
interface MutableOsExports {
  homedir: unknown;
  userInfo: unknown;
  default?: { homedir: unknown; userInfo: unknown };
}

/** The seams a unit test injects; production uses the realm's own globals. */
export interface RealmGuardDeps {
  /** The module the patched members copy from (tests inject a fake). */
  osModule?: typeof realOs;
  /** `bun:test`'s `mock.module`, injected so a unit test can see the factory. */
  mockModule?: (specifier: string, factory: () => Record<string, unknown>) => void;
  /** The `require("node:os")` exports object to patch (tests inject a fake). */
  requireOs?: () => MutableOsExports;
  /** The object holding `spawn`/`spawnSync` (tests inject a fake). */
  spawnHost?: SpawnHost;
  /** The object holding `Worker` (tests inject a fake). */
  workerHost?: WorkerHost;
  /** The module each guarded worker preloads (tests inject a fake path). */
  preloadPath?: string;
}

export interface HomeGuardDeps extends RealmGuardDeps {
  /**
   * The live-docker opt-in's decision (`applyTestEnvGuard`'s `liveDocker`):
   * true keeps everything real, so there is nothing to patch.
   */
  liveDocker: boolean;
}

/** `options` with the guarded env, unless the caller named its own `env`. */
function withGuardedEnv(options: SpawnOptions | undefined): SpawnOptions {
  if (options !== undefined && options.env !== undefined) return options;
  return { ...options, env: { ...process.env } };
}

/** The object form's command with the guarded env, unless it named its own. */
function withGuardedObjectEnv(command: SpawnObject): SpawnObject {
  if (command.env !== undefined) return command;
  return { ...command, env: { ...process.env } };
}

function isObjectForm(command: unknown): command is SpawnObject {
  return typeof command === "object" && command !== null && !Array.isArray(command);
}

/** A guard for `node:os` in this realm: ESM mock plus the CJS exports object. */
function patchOs(scratch: string, deps: RealmGuardDeps): void {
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
}

/** Children started with no `env` (either form) get the guarded one. */
function wrapSpawn(host: SpawnHost): void {
  const spawn = host.spawn;
  const spawnSync = host.spawnSync;
  host.spawn = (command, options) =>
    isObjectForm(command)
      ? spawn.call(host, withGuardedObjectEnv(command), options)
      : spawn.call(host, command, withGuardedEnv(options));
  host.spawnSync = (command, options) =>
    isObjectForm(command)
      ? spawnSync.call(host, withGuardedObjectEnv(command), options)
      : spawnSync.call(host, command, withGuardedEnv(options));
}

/**
 * Every `Worker` gets the guarded env (when it named none) — carrying the
 * scratch marker, since a worker's env is built from the OS — and the guard's
 * preload, FIRST: a worker's own preloads then run under the patch.
 */
function wrapWorker(host: WorkerHost, preloadPath: string, scratch: string): void {
  const Base = host.Worker;
  host.Worker = new Proxy(Base, {
    construct: (target, args, newTarget) => {
      const [script, options] = args as [string | URL, WorkerOptions | undefined];
      const preload = [preloadPath, ...(options?.preload ?? [])];
      const next =
        options?.env === undefined
          ? { ...options, env: { ...process.env, [WORKER_SCRATCH_ENV]: scratch }, preload }
          : { ...options, preload };
      return Reflect.construct(
        target as never,
        [script, next] as never,
        newTarget as never,
      ) as object;
    },
  }) as WorkerConstructor;
}

/** Patch THIS realm: `node:os`, default-env spawns, and every worker. */
export function applyRealmGuard(scratch: string, deps: RealmGuardDeps = {}): void {
  patchOs(scratch, deps);
  wrapSpawn(deps.spawnHost ?? (Bun as unknown as SpawnHost));
  wrapWorker(
    deps.workerHost ?? (globalThis as unknown as WorkerHost),
    deps.preloadPath ?? workerGuardPath,
    scratch,
  );
}

export function applyHomeGuard(scratch: string, deps: HomeGuardDeps): void {
  if (deps.liveDocker) return;
  applyRealmGuard(scratch, deps);
}
