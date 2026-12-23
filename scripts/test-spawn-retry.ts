/**
 * Test-support only (never imported by product code): retry a `Bun.spawn` /
 * `Bun.spawnSync` call that THROWS Bun's Linux `epoll_ctl` EINVAL/EBADF fault
 * (docs/library-bugs.md, "Bun spawn epoll_ctl"). Only that throw is retried: a
 * non-zero exit, any other error, or the same error after the bound passes
 * through untouched.
 */

/** Total attempts (the first call + 2 retries). */
export const SPAWN_RETRY_ATTEMPTS = 3;

/** True for the one fault this helper retries: `EINVAL`/`EBADF` raised by `epoll_ctl`. */
export function isEpollSpawnFault(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const text = typeof message === "string" ? message : "";
  if (!text.includes("epoll_ctl")) return false;
  return code === "EINVAL" || code === "EBADF" || /\b(EINVAL|EBADF)\b/.test(text);
}

/** Run `call`, retrying (synchronously) only on the epoll_ctl fault, up to `attempts` tries. */
export function retryOnEpollFault<T>(call: () => T, attempts = SPAWN_RETRY_ATTEMPTS): T {
  for (let n = 1; ; n++) {
    try {
      return call();
    } catch (error) {
      if (n >= attempts || !isEpollSpawnFault(error)) throw error;
    }
  }
}

type AnyCall = (...args: never[]) => unknown;
interface SpawnHost {
  spawn: AnyCall;
  spawnSync: AnyCall;
}

/** Wrap `host.spawn`/`host.spawnSync` (Bun, by default) with the retry. Returns the restore. */
export function installSpawnRetry(host: SpawnHost = Bun as unknown as SpawnHost): () => void {
  const { spawn, spawnSync } = host;
  const wrap =
    (fn: AnyCall): AnyCall =>
    (...args) =>
      retryOnEpollFault(() => fn.apply(host, args));
  host.spawn = wrap(spawn);
  host.spawnSync = wrap(spawnSync);
  return () => {
    host.spawn = spawn;
    host.spawnSync = spawnSync;
  };
}
