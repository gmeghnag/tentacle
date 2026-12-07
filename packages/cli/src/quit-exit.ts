/**
 * The line a typed `/quit` earns (docs/fix/exit-resume-line.md): only the
 * command that comes back to the session, dimmed, written AFTER Ink unmounts.
 * The same command holds whether the daemon archived the session or refused the
 * `ifLast` close (another client is on it), so the line claims neither.
 */
import { dimIf } from "./streams.ts";

/** The exit line for a typed `/quit`'s session, or `null` when no close was asked. */
export function quitExitLine(id: string | null, colour: boolean): string | null {
  return id === null ? null : `${dimIf(`tentacle attach --resume ${id}`, colour)}\n`;
}

/**
 * Await a `/quit`'s close answer before the transport goes, bounded: the close
 * is fire-and-forget on the wire (`fire and forget` keeps a quit instant), but
 * the transport must not be disposed under it. `RemoteClient.closeSession` never
 * rejects and answers on a link error too; the bound covers a daemon that never
 * answers — `RemoteClient.drain` uses the same 1 s (`CLOSE_SESSIONS_TIMEOUT_MS`).
 */
export function settledQuitClose(close: Promise<boolean>, ms = 1000): Promise<boolean> {
  return Promise.race([
    close.catch(() => false),
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), ms);
    }),
  ]);
}
