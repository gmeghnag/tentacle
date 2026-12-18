// Started by a `new Worker(...)` in scripts/test/test-home-guard.test.ts: a
// FRESH realm. `Worker`'s default env comes from the OS (not the guard's
// mutated `process.env`) and the parent's `node:os` mock does not reach it, so
// the guard must hand this realm the guarded env AND preload its patch
// (docs/fix/test-real-home, fix round 1). Posts one snapshot of every route.
// `GUARD_PROBE_DEPTH=1` stops a grandchild from nesting further; the nested
// worker is started with an EXPLICIT env (the caller's values must survive),
// which still carries the guard's scratch marker.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as os from "node:os";

type Snapshot = Record<string, unknown>;

/**
 * Bun's `Worker` honours `env`, but a program that also loads the DOM lib (the
 * root tsc program does, through a dependency's `/// <reference lib="dom">`)
 * types the global `Worker`/`WorkerOptions` as the DOM pair, which has no
 * `env`. Cast the constructor to the shape this fixture relies on.
 */
const EnvWorker = Worker as unknown as new (
  script: string | URL,
  options?: { env: Record<string, string | undefined> },
) => Worker;

const post = (value: unknown): void => {
  (globalThis as unknown as { postMessage: (v: unknown) => void }).postMessage(value);
};

const posix = process.platform !== "win32";
const seen: Snapshot = {
  env: process.env.HOME ?? "",
  homedir: os.homedir(),
  userInfo: os.userInfo().homedir,
  cjs: (createRequire(import.meta.url)("node:os") as typeof os).homedir(),
  sh: posix ? spawnSync("sh", ["-c", "printf %s ~"]).stdout.toString() : "",
  bunSpawn: posix
    ? await new Response(
        Bun.spawn(["sh", "-c", "printf %s $HOME"], { stdout: "pipe" }).stdout,
      ).text()
    : "",
};

if (process.env.GUARD_PROBE_DEPTH === "1") {
  post(seen);
} else {
  const nested = await new Promise<Snapshot>((resolve) => {
    const worker = new EnvWorker(new URL("./worker.fixture.ts", import.meta.url).href, {
      env: { ...process.env, GUARD_PROBE_DEPTH: "1" },
    });
    worker.onmessage = (event: MessageEvent) => {
      resolve(event.data as Snapshot);
      worker.terminate();
    };
    worker.onerror = (event: ErrorEvent) => {
      resolve({ error: String(event.message) });
      worker.terminate();
    };
  });
  post({ ...seen, nested });
}
