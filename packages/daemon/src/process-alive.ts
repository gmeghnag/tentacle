/**
 * Is `pid` a live process? One copy for the persistence path
 * (docs/feat/windows-persistence-fs.md, W7): the session log store's lock
 * takeover and temp sweep, the persister's store lock and the blob sweep used a
 * private copy each.
 *
 * `kill(pid, 0)` has the same meaning on win32 as on POSIX (proven natively:
 * an exited child answers `ESRCH`, a protected system pid `EPERM`, itself no
 * throw), so this is a MOVE, not a semantic change: throw-free or `EPERM` means
 * alive, anything else (`ESRCH`) dead.
 */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}
