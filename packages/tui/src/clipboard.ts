/**
 * Best-effort clipboard read/write across platforms (pbcopy/pbpaste, wl-copy/
 * wl-paste, xclip, xsel, clip/PowerShell). Rejects if no clipboard tool is
 * available; callers surface that gracefully.
 *
 * On Windows through WSL2 (docs/feat/windows-wsl2.md D6–D8) the Windows tools
 * come first: `clip.exe` for the write (UTF-16LE, no BOM — UTF-8 mangles
 * accents there), a constant PowerShell command for the read; today's Linux
 * tools follow, for interop off or a Windows PATH not appended.
 */
import { type HostEnv, hostEnv, isWsl } from "./host-env.ts";

export type ClipboardDeps = HostEnv & {
  /** Spawn `argv`, write `bytes` to its stdin (then EOF). Resolves to its exit code. */
  readonly write: (argv: readonly string[], bytes: Uint8Array) => Promise<number>;
  /** Spawn `argv`, capture its stdout. Resolves to the exit code and the text read. */
  readonly read: (
    argv: readonly string[],
  ) => Promise<{ readonly code: number; readonly out: string }>;
};

/**
 * The default seams: one child process per candidate, its own stdin for the
 * write and its own stdout for the read, stderr always ignored. Exported so the
 * adapter itself is testable without the real clipboard.
 */
export const spawnClipboard: Pick<ClipboardDeps, "write" | "read"> = {
  async write(argv, bytes) {
    const proc = Bun.spawn([...argv], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
    proc.stdin.write(bytes);
    await proc.stdin.end();
    return await proc.exited;
  },
  async read(argv) {
    const proc = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    return { code, out };
  },
};

const defaults = (): ClipboardDeps => ({ ...hostEnv(), ...spawnClipboard });

/** How a write candidate expects its bytes (D6). */
type Encoding = "utf8" | "utf16le";

interface WriteCandidate {
  readonly argv: readonly string[];
  readonly encoding: Encoding;
}

/** Windows' `clip.exe` reads UTF-16LE, BOM-less; the Linux tools take UTF-8. */
const CLIP_EXE: WriteCandidate = { argv: ["clip.exe"], encoding: "utf16le" };

/**
 * The PowerShell read (D7): ONE constant command, with no data interpolated into
 * it, and `Out.Write` rather than `Write-Output` so no newline is added.
 */
const POWERSHELL_READ: readonly string[] = [
  "powershell.exe",
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Out.Write((Get-Clipboard -Raw))",
];

const utf8 = (argv: readonly string[]): WriteCandidate => ({ argv, encoding: "utf8" });

/** WSL puts the Windows tool FIRST, then today's list (D8). */
function writeCandidates(platform: string, wsl: boolean): WriteCandidate[] {
  if (platform === "darwin") {
    return [utf8(["pbcopy"])];
  }
  if (platform === "win32") {
    // Native Windows (W2, D6) takes the SAME constants as WSL: `clip.exe` reads
    // UTF-16LE (UTF-8 mangles accents), and the read is the constant command.
    return [CLIP_EXE];
  }
  const linux = [
    utf8(["wl-copy"]),
    utf8(["xclip", "-selection", "clipboard"]),
    utf8(["xsel", "--clipboard", "--input"]),
  ];
  return wsl ? [CLIP_EXE, ...linux] : linux;
}

function readCandidates(platform: string, wsl: boolean): (readonly string[])[] {
  if (platform === "darwin") {
    return [["pbpaste"]];
  }
  if (platform === "win32") {
    return [POWERSHELL_READ];
  }
  const linux = [
    ["wl-paste"],
    ["xclip", "-selection", "clipboard", "-o"],
    ["xsel", "--clipboard", "--output"],
  ];
  return wsl ? [POWERSHELL_READ, ...linux] : linux;
}

export async function copyToClipboard(
  text: string,
  over: Partial<ClipboardDeps> = {},
): Promise<void> {
  const deps = { ...defaults(), ...over };
  const errors: string[] = [];
  for (const { argv, encoding } of writeCandidates(deps.platform, isWsl(deps))) {
    try {
      // Copied into a plain `Uint8Array`: bun-types' `Buffer` is not assignable
      // to lib's `Uint8Array<ArrayBufferLike>` (its `slice()` narrows `buffer`).
      const code = await deps.write(argv, new Uint8Array(Buffer.from(text, encoding)));
      if (code === 0) {
        return;
      }
      errors.push(`${argv[0]} exited ${code}`);
    } catch (error) {
      errors.push(`${argv[0]}: ${String(error)}`);
    }
  }
  throw new Error(`no clipboard tool available (${errors.join("; ")})`);
}

/** Read the OS clipboard. Rejects if no clipboard tool is available. */
export async function readClipboard(over: Partial<ClipboardDeps> = {}): Promise<string> {
  const deps = { ...defaults(), ...over };
  const errors: string[] = [];
  for (const argv of readCandidates(deps.platform, isWsl(deps))) {
    try {
      const { code, out } = await deps.read(argv);
      if (code === 0) {
        return out;
      }
      errors.push(`${argv[0]} exited ${code}`);
    } catch (error) {
      errors.push(`${argv[0]}: ${String(error)}`);
    }
  }
  throw new Error(`no clipboard tool available (${errors.join("; ")})`);
}
