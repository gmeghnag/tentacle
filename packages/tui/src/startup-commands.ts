/**
 * `tentacle --remote-control` / `--pair` (docs/feat/remote-access-pair.md
 * OD5/OD6): the TUI's own commands, dispatched at mount through the SAME
 * `dispatchCommand` a typed one goes through (P3) — this module only decides
 * WHICH, and WHEN. Pure, React-free.
 */

/** Where the session starts: in the worker (a local session) or already on the daemon. */
export type StartupPlace = "worker" | "daemon";

/**
 * The ordered commands to run at mount. A session that STARTS on the daemon
 * has `--remote-control` satisfied already, so nothing is dispatched for it
 * (OD5); `/pair` comes after `/remote-control` (OD6).
 */
export function startupCommands(
  flags: { readonly remoteControl: boolean; readonly pair: boolean },
  place: StartupPlace,
): string[] {
  const commands: string[] = [];
  if (flags.remoteControl && place === "worker") commands.push("/remote-control");
  if (flags.pair) commands.push("/pair");
  return commands;
}

/**
 * The next command to dispatch, or null to wait: never while a hop is in
 * flight or queued (OD6: `/pair` after the hop SETTLES, success or failure, so
 * an offline window never holds the lock `ensureDaemon` needs — P5), and never
 * while a `/pair` view is open.
 */
export function nextStartup(
  queue: readonly string[],
  state: { readonly hopBusy: boolean; readonly pairOpen: boolean },
): string | null {
  if (state.hopBusy || state.pairOpen) return null;
  return queue[0] ?? null;
}
