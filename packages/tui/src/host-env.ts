/**
 * Is this host Windows seen through WSL2? (docs/feat/windows-wsl2.md D1)
 *
 * WSL2 runs a Linux kernel, so everything but host integration already works;
 * the opener and the clipboard need to know they can reach the Windows tools.
 * One module, pure behind injected effects, because the TUI is the only
 * consumer (D2).
 */
import { readFileSync } from "node:fs";

export interface HostEnv {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `/proc/version` as text; the default throws on a read error. */
  readonly readFile: (path: string) => string;
}

const defaults = (): HostEnv => ({
  platform: process.platform,
  env: process.env,
  readFile: (path) => readFileSync(path, "utf8"),
});

/** The process's own host, as `HostEnv`; `clipboard.ts` builds on the same one. */
export const hostEnv = (): HostEnv => defaults();

/** Distro-agnostic marker: WSL1 says `Microsoft`, WSL2 `microsoft-standard-WSL2`. */
const WSL_KERNEL_RE = /microsoft/i;

/** `/proc/version` and nothing else: a WSL2 kernel names Microsoft in it. */
const PROC_VERSION = "/proc/version";

/** WSL ⇔ Linux **and** (a distro in the env **or** a Microsoft kernel string). */
export function isWsl(over: Partial<HostEnv> = {}): boolean {
  const { platform, env, readFile } = { ...defaults(), ...over };
  if (platform !== "linux") {
    return false;
  }
  // Set by Windows in every interop shell; absent under sudo, a service or ssh.
  if (env.WSL_DISTRO_NAME) {
    return true;
  }
  try {
    return WSL_KERNEL_RE.test(readFile(PROC_VERSION));
  } catch {
    // A container may hide /proc/version: unknown, so not WSL.
    return false;
  }
}
