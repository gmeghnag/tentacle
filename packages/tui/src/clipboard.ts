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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withHiddenWindow } from "@tentacle/core";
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

/** The image reader's seams (feat/tui-clipboard-image). */
export interface ClipboardImageDeps extends ClipboardDeps {
  /** Run a command that writes the PNG itself (Windows/macOS). Extra env only. */
  readonly run: (argv: readonly string[], env: Readonly<Record<string, string>>) => Promise<number>;
  /** Spawn a command and capture stdout BYTES (Linux). */
  readonly readBytes: (
    argv: readonly string[],
  ) => Promise<{ readonly code: number; readonly out: Uint8Array }>;
  /** Write the captured bytes to the temp PNG (Linux). */
  readonly writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  /** A fresh temp PNG path (its directory exists). */
  readonly imagePath: () => string;
}

/** The env var the Windows/macOS child reads its output path from. */
const CLIP_IMAGE_ENV = "TENTACLE_CLIP_OUT";

/**
 * Windows: ONE constant script, no data interpolated into it. `-STA` is
 * required by WinForms' clipboard; exit 3 means "no image" (not an error).
 */
const POWERSHELL_IMAGE_READ: readonly string[] = [
  "powershell.exe",
  "-NoProfile",
  "-NonInteractive",
  "-STA",
  "-Command",
  "Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if($i){$i.Save($env:TENTACLE_CLIP_OUT,[System.Drawing.Imaging.ImageFormat]::Png); exit 0} else {exit 3}",
];

/**
 * macOS: read `«class PNGf»` and write it to the env path. Fixed args, no
 * interpolation; a clipboard without a PNG makes osascript exit non-zero.
 */
const OSASCRIPT_IMAGE_READ: readonly string[] = [
  "osascript",
  "-e",
  `set out to POSIX file (system attribute "${CLIP_IMAGE_ENV}")`,
  "-e",
  "set png to (the clipboard as «class PNGf»)",
  "-e",
  "set f to open for access out with write permission",
  "-e",
  "set eof f to 0",
  "-e",
  "write png to f",
  "-e",
  "close access f",
];

/** Linux: raw PNG bytes on stdout; the first tool that has an image wins. */
const LINUX_IMAGE_READS: readonly (readonly string[])[] = [
  ["wl-paste", "-t", "image/png"],
  ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"],
];

/**
 * One `0700` dir per process under the OS temp dir (the `os-open.ts` pattern),
 * removed at exit. The path is handed to the child only through the env.
 */
let imageDir: string | null = null;
let imageCounter = 0;
function defaultImagePath(): string {
  let dir = imageDir;
  if (dir === null) {
    dir = mkdtempSync(join(tmpdir(), "tentacle-clipboard-"));
    imageDir = dir;
    const made = dir;
    process.once("exit", () => {
      try {
        rmSync(made, { recursive: true, force: true });
      } catch {
        // Best effort at exit: the OS temp dir is the backstop.
      }
    });
  }
  imageCounter += 1;
  return join(dir, `clip-${imageCounter}.png`);
}

/** The production seams, exported for the adapter's own tests. */
export const spawnClipboardImage: Pick<
  ClipboardImageDeps,
  "run" | "readBytes" | "writeFile" | "imagePath"
> = {
  async run(argv, env) {
    // Windows: no console window over the TUI (the flag is ignored elsewhere).
    const proc = Bun.spawn(
      [...argv],
      withHiddenWindow({
        env: { ...process.env, ...env },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
    return await proc.exited;
  },
  async readBytes(argv) {
    const proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const out = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    const code = await proc.exited;
    return { code, out };
  },
  async writeFile(path, bytes) {
    await Bun.write(path, bytes);
  },
  imagePath: defaultImagePath,
};

const imageDefaults = (): ClipboardImageDeps => ({ ...defaults(), ...spawnClipboardImage });

/** Windows/macOS: the child writes the file itself; trust its exit code. */
async function readImageViaFile(
  deps: ClipboardImageDeps,
  argv: readonly string[],
): Promise<string | null> {
  const path = deps.imagePath();
  try {
    const code = await deps.run(argv, { [CLIP_IMAGE_ENV]: path });
    return code === 0 ? path : null;
  } catch {
    return null;
  }
}

/**
 * Read an image from the OS clipboard into a temp PNG and resolve its path,
 * or `null` when the clipboard has no image (or no tool could read one). The
 * caller feeds the path to the existing attachment route; nothing is thrown
 * for an empty clipboard.
 *
 * Windows writes through a fixed `-STA` PowerShell script, macOS through a
 * fixed osascript, Linux captures `wl-paste`/`xclip` bytes and writes them.
 */
export async function readClipboardImage(
  over: Partial<ClipboardImageDeps> = {},
): Promise<string | null> {
  const deps = { ...imageDefaults(), ...over };
  if (deps.platform === "win32") {
    return readImageViaFile(deps, POWERSHELL_IMAGE_READ);
  }
  if (deps.platform === "darwin") {
    return readImageViaFile(deps, OSASCRIPT_IMAGE_READ);
  }
  for (const argv of LINUX_IMAGE_READS) {
    try {
      const { code, out } = await deps.readBytes(argv);
      if (code === 0 && out.length > 0) {
        const path = deps.imagePath();
        await deps.writeFile(path, out);
        return path;
      }
    } catch {
      // Try the next tool; an unreadable clipboard is just "no image".
    }
  }
  return null;
}
