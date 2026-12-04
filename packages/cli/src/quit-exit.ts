/**
 * The `[remote]` line a typed `/quit` earns (docs/feat/session-verbs.md D3):
 * written AFTER Ink unmounts, from the daemon's OWN answer to the close. A
 * `/quit` is `session/close{ifLast}` unless the person answered «close it for
 * all», so the daemon may well have refused it — another client (the phone) is
 * attached and the session keeps running for it. Claiming «ended and archived»
 * there sent the person to a session that was never archived.
 */
export interface QuitCloseOutcome {
  readonly id: string;
  /** The daemon ANSWERED `closed: true`: this quit ended (and archived) it. */
  readonly closed: boolean;
}

/** The exit line for a typed `/quit`'s close, or `null` when no close was asked. */
export function quitExitLine(outcome: QuitCloseOutcome | null): string | null {
  if (outcome === null) {
    return null;
  }
  const { id, closed } = outcome;
  return closed
    ? `[remote] session ${id} ended and archived — reopen: tentacle attach --resume ${id} (or /sessions)\n`
    : `[remote] left session ${id} — it stays open for the other client — resume: tentacle attach --resume ${id} (or /sessions)\n`;
}

/**
 * Await a `/quit`'s close answer before the transport goes, bounded: the close
 * is fire-and-forget on the wire (`fire and forget` keeps a quit instant), but
 * the exit line needs its answer. `RemoteClient.closeSession` never rejects and
 * answers on a link error too; the bound covers a daemon that never answers —
 * `RemoteClient.drain` uses the same 1 s (`CLOSE_SESSIONS_TIMEOUT_MS`).
 */
export function settledQuitClose(close: Promise<boolean>, ms = 1000): Promise<boolean> {
  return Promise.race([
    close.catch(() => false),
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), ms);
    }),
  ]);
}
