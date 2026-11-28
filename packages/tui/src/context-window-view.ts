/**
 * The context window, as `/context`, the meter and the one-time notice show it
 * (docs/feat/context-exhaustion-s2.md D6). Pure: no React, no I/O.
 */

/** `session/context`'s `window`: configured, the server's when reported, the effective one. */
export interface ContextWindowInfo {
  readonly configured: number;
  readonly server?: number | undefined;
  readonly effective: number;
}

/** `130048` → `130k`, `113900` → `113.9k`; below 1000 the plain number. */
export function kTokens(n: number): string {
  if (n < 1000) {
    return String(Math.max(0, Math.round(n)));
  }
  const k = Math.round(n / 100) / 10;
  return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
}

/**
 * `/context`'s line: `configured 115k · server 130k · in use 115k · 12% full (13.8k)`.
 * No `info` (an older daemon) → the window the TUI knows, server unknown.
 */
export function describeContextWindow(
  info: ContextWindowInfo | undefined,
  used: number | null,
  contextWindow: number,
): string {
  const window = info?.effective ?? contextWindow;
  const fill =
    used === null || !(window > 0)
      ? ""
      : ` · ${Math.min(999, Math.round((used / window) * 100))}% full (${kTokens(used)})`;
  if (info === undefined) {
    return `in use ${kTokens(contextWindow)} (server window unknown)${fill}`;
  }
  const server = info.server !== undefined ? kTokens(info.server) : "unknown";
  return `configured ${kTokens(info.configured)} · server ${server} · in use ${kTokens(info.effective)}${fill}`;
}

/** The one notice per session when the server's window is SMALLER than configured (Q3); else `null`. */
export function serverWindowNotice(info: ContextWindowInfo | undefined): string | null {
  if (info?.server === undefined || info.server >= info.configured) {
    return null;
  }
  return `Server context is ${kTokens(info.server)} (config says ${kTokens(info.configured)}) · using ${kTokens(info.effective)}`;
}

/**
 * The meter's window: the effective one while it describes the SAME model the
 * view shows (its configured window matches), else the view's — a `/model`
 * switch since the read made it stale.
 */
export function meterWindow(contextWindow: number, info: ContextWindowInfo | undefined): number {
  return info !== undefined && info.configured === contextWindow ? info.effective : contextWindow;
}
