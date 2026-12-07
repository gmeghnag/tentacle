/**
 * Windows side of `tentacle browser setup` (docs/feat/windows-browser-native.md).
 * Pure: no fs, no process, no spawn. On Windows Chrome finds a native-messaging
 * host through a REGISTRY key (HKCU\Software\<vendor>\NativeMessagingHosts\<name>,
 * default value = manifest path), and runs the manifest `path` — here a `.cmd`
 * that stands where the POSIX `#!/bin/sh` wrapper stands.
 */
import { isAbsolute, join } from "node:path";
import { BROWSER_HOST_SUBCOMMAND } from "@tentacle/browser";

/** Chrome and Chromium (parity with Linux; Edge is not supported anywhere else). */
export const WIN_BROWSERS = [
  { name: "Google Chrome", vendor: "Google\\Chrome", userData: ["Google", "Chrome", "User Data"] },
  { name: "Chromium", vendor: "Chromium", userData: ["Chromium", "User Data"] },
] as const;

/** `HKCU\Software\<vendor>\NativeMessagingHosts\<host>`. */
export function registryKey(vendor: string, hostName: string): string {
  return `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\${hostName}`;
}

export function regAddArgs(key: string, manifest: string): string[] {
  return ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"];
}

export function regDeleteArgs(key: string): string[] {
  return ["delete", key, "/f"];
}

export function regQueryArgs(key: string): string[] {
  return ["query", key, "/ve"];
}

/**
 * The default value out of `reg query <key> /ve`, or null. The «(Default)» label
 * is localized, so the value is the tail of the `REG_SZ` line, not the label.
 */
export function parseRegQueryDefault(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const m = /\sREG_SZ\s+(\S.*?)\s*$/.exec(line);
    if (m?.[1] !== undefined) return m[1];
  }
  return null;
}

/**
 * Does the value `reg query` printed name `want`? Piped `reg.exe` output is in
 * the OEM codepage, so a non-ASCII character comes back as 1+ other characters
 * (or `?`). Each run of non-ASCII / `?` collapses to one `?` on both sides; ASCII
 * stays exact (case-insensitive: Windows paths).
 */
export function regValueMatches(got: string, want: string): boolean {
  const skeleton = (s: string): string => s.toLowerCase().replace(/[\u0080-￿]+|\?+/g, "?");
  return skeleton(got) === skeleton(want);
}

/** A value that cannot sit inside a quoted cmd.exe word without changing meaning. */
function checkCmdSafe(s: string): string {
  if (/["%\r\n]/.test(s)) {
    throw new Error(
      `path cannot be written into a .cmd host wrapper (quote, percent or newline): ${s}`,
    );
  }
  return s;
}

/**
 * The `.cmd` Chrome runs as the host: pins the config dir (Chrome starts the host
 * with no tentacle env) and forwards Chrome's argv (the origin) with `%*`.
 * Throws on a `"` or `%` (`%` expands inside quotes in cmd): no silent mis-quote.
 */
export function cmdWrapper(self: readonly string[], configDir: string): string {
  const cmd = self.map((s) => `"${checkCmdSafe(s)}"`).join(" ");
  return [
    "@echo off",
    `set "TENTACLE_CONFIG_DIR=${checkCmdSafe(configDir)}"`,
    `${cmd} ${BROWSER_HOST_SUBCOMMAND} %*`,
    "",
  ].join("\r\n");
}

/** `%LOCALAPPDATA%` if absolute, else `<home>\AppData\Local` (relative/empty is ignored). */
export function winLocalAppData(
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const v = env.LOCALAPPDATA;
  if (v !== undefined && v !== "" && isAbsolute(v)) return v;
  return join(home, "AppData", "Local");
}
