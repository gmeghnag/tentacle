/**
 * Where a project's session files live (docs/feat/remote-access-u0b.md design
 * 1): ONE per-project directory for the laptop TUI and `tentacle daemon` alike,
 * `<configDir>/sessions/<projectKey(cwd)>/`. Who owns a session is not the
 * directory but its sidecar (`daemon/src/session-owner.ts`), so a laptop
 * writer/reader is built through `laptopSessionStore` — the one factory that
 * turns the ownership view ON (a forgotten opt-in would silently write a
 * daemon session's files).
 *
 * The daemon-only per-project state stays in `daemonStoreDir` (`.lock`,
 * `relay.json`, `deleted-sessions`): that is not a session file, and recreating
 * `relay.json` elsewhere would hand every paired phone a new relay id.
 */
import { join } from "node:path";
import { projectKey } from "@tentacle/agent";
import { LogSessionStore, type LogSessionStoreOptions } from "@tentacle/daemon";

/** `<configDir>/sessions`: every project's session directory (a project is a subdirectory). */
export function sessionsRoot(configDir: string): string {
  return join(configDir, "sessions");
}

/** The session directory of ONE project: `<configDir>/sessions/<projectKey(cwd)>/`. */
export function sessionStoreDir(configDir: string, cwd: string): string {
  return join(sessionsRoot(configDir), projectKey(cwd));
}

/**
 * The laptop's store of `dir` — the SAME directory the daemon writes. `laptop:
 * true` re-reads each session's sidecar and refuses to write (or offer) one the
 * daemon hosts.
 */
export function laptopSessionStore(
  dir: string,
  options: Omit<LogSessionStoreOptions, "laptop"> = {},
): LogSessionStore {
  return new LogSessionStore(dir, { ...options, laptop: true });
}
