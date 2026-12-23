/**
 * Test-support only (never imported by product code). On Linux, Bun creates the
 * isolated event loop of `Bun.spawnSync` (its own epoll fd, kept for the life of
 * the VM) lazily, at the first `spawnSync`. Created mid-file, that epoll fd takes
 * a just-freed descriptor number, and under `bun test --parallel` something in the
 * worker later closes that number again: from then on EVERY `spawnSync` (and
 * `node:child_process` sync call) in the worker throws `EBADF`, then `EINVAL`, from
 * `epoll_ctl` — retrying does not help (docs/fix/ci-epoll-linux.md,
 * docs/library-bugs.md "Bun spawn epoll_ctl").
 *
 * The preload creates the loop FIRST, before any test runs: its fd is then a low
 * number held from the start, never freed, so a stray close cannot land on it.
 */

type SpawnSync = (cmd: string[], opts: { stdio: ["ignore", "ignore", "ignore"] }) => unknown;

/** Create `spawnSync`'s isolated loop now (Linux only; elsewhere a no-op). */
export function warmSpawnSyncLoop(
  platform: NodeJS.Platform = process.platform,
  spawnSync: SpawnSync = Bun.spawnSync as unknown as SpawnSync,
): boolean {
  if (platform !== "linux") return false;
  spawnSync(["true"], { stdio: ["ignore", "ignore", "ignore"] });
  return true;
}
