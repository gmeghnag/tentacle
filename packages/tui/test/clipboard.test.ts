/**
 * docs/feat/windows-wsl2.md D6–D8, T-* — the clipboard's candidates and bytes,
 * through injected deps: no test may touch the real clipboard, and none may
 * depend on the host being, or not being, WSL.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import {
  type ClipboardDeps,
  type ClipboardImageDeps,
  copyToClipboard,
  readClipboard,
  readClipboardImage,
  spawnClipboard,
} from "../src/clipboard.ts";

/** D7's command, verbatim: nothing is ever interpolated into it. */
const PS_READ = [
  "powershell.exe",
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Out.Write((Get-Clipboard -Raw))",
];

interface Behaviour {
  readonly codes?: Readonly<Record<string, number>>;
  readonly throws?: Readonly<Record<string, unknown>>;
  readonly out?: Readonly<Record<string, string>>;
}

interface Fake {
  readonly deps: ClipboardDeps;
  readonly writes: { argv: readonly string[]; bytes: Uint8Array }[];
  readonly reads: (readonly string[])[];
}

/**
 * A host with the clipboard seams recorded. `wsl` goes through the real
 * `isWsl` (the marker Windows sets in the env), so the wiring is exercised too.
 */
function fake(platform: string, wsl: boolean, behaviour: Behaviour = {}): Fake {
  const writes: { argv: readonly string[]; bytes: Uint8Array }[] = [];
  const reads: (readonly string[])[] = [];
  const outcome = (cmd: string): number => {
    const thrown = behaviour.throws?.[cmd];
    if (thrown !== undefined) {
      throw thrown;
    }
    return behaviour.codes?.[cmd] ?? 0;
  };
  const deps: ClipboardDeps = {
    platform,
    env: wsl ? { WSL_DISTRO_NAME: "Ubuntu" } : {},
    readFile: () => {
      throw Object.assign(new Error("no /proc/version"), { code: "ENOENT" });
    },
    write: async (argv, bytes) => {
      writes.push({ argv, bytes });
      return outcome(argv[0] ?? "");
    },
    read: async (argv) => {
      reads.push(argv);
      const code = outcome(argv[0] ?? "");
      return { code, out: behaviour.out?.[argv[0] ?? ""] ?? "" };
    },
  };
  return { deps, writes, reads };
}

const TEXT = "è €\n漢 😀";

/** feat/tui-clipboard-image: D7's sibling, one CONSTANT script. */
const PS_IMAGE = [
  "powershell.exe",
  "-NoProfile",
  "-NonInteractive",
  "-STA",
  "-Command",
  "Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if($i){$i.Save($env:TENTACLE_CLIP_OUT,[System.Drawing.Imaging.ImageFormat]::Png); exit 0} else {exit 3}",
];

/** The macOS reader: the path is the env var, never part of the script. */
const OSASCRIPT_IMAGE = [
  "osascript",
  "-e",
  'set out to POSIX file (system attribute "TENTACLE_CLIP_OUT")',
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

const IMAGE_PATH = "/tmp/tentacle-clipboard-test/clip.png";
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/** UTF-16LE bytes, BOM-less: exactly what `clip.exe` must receive (D6). */
const utf16le = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "utf16le"));

/**
 * Byte-for-byte equality. `Buffer#equals` takes lib's `Uint8Array`, which a
 * `Buffer` (bun-types) is not assignable to — a typing gap, not a runtime one.
 */
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

describe("WSL2 copy (D6–D8)", () => {
  test("clip.exe first, the text as UTF-16LE with NO BOM", async () => {
    const f = fake("linux", true);
    await copyToClipboard(TEXT, f.deps);
    expect(f.writes.length).toBe(1);
    expect(f.writes[0]?.argv).toEqual(["clip.exe"]);
    const bytes = f.writes[0]?.bytes ?? new Uint8Array();
    expect(bytes.length).toBe(TEXT.length * 2);
    expect(sameBytes(bytes, utf16le(TEXT))).toBe(true);
    // A BOM would be an invisible first character in the Windows clipboard.
    expect([bytes[0], bytes[1]]).not.toEqual([0xff, 0xfe]);
  });

  test("clip.exe exiting non-zero falls through to wl-copy, which gets UTF-8", async () => {
    const f = fake("linux", true, { codes: { "clip.exe": 1 } });
    await copyToClipboard(TEXT, f.deps);
    expect(f.writes.map((w) => w.argv[0])).toEqual(["clip.exe", "wl-copy"]);
    expect(Buffer.from(f.writes[1]?.bytes ?? new Uint8Array()).toString("utf8")).toBe(TEXT);
  });

  test("clip.exe throwing (interop off) falls through to wl-copy too", async () => {
    const f = fake("linux", true, { throws: { "clip.exe": new Error("not found") } });
    await copyToClipboard("a", f.deps);
    expect(f.writes.map((w) => w.argv[0])).toEqual(["clip.exe", "wl-copy"]);
    expect(Buffer.from(f.writes[1]?.bytes ?? new Uint8Array()).toString("utf8")).toBe("a");
  });

  test("every tool failing rejects with the usual message naming each", async () => {
    const codes = { "clip.exe": 1, "wl-copy": 1, xclip: 1, xsel: 1 };
    await expect(copyToClipboard("a", fake("linux", true, { codes }).deps)).rejects.toThrow(
      "no clipboard tool available (clip.exe exited 1; wl-copy exited 1; xclip exited 1; xsel exited 1)",
    );
  });
});

describe("WSL2 paste (D7–D8)", () => {
  test("exactly D7's argv, and the text comes back unchanged", async () => {
    const f = fake("linux", true, { out: { "powershell.exe": "riga 1\r\n漢 😀" } });
    expect(await readClipboard(f.deps)).toBe("riga 1\r\n漢 😀");
    expect(f.reads).toEqual([PS_READ]);
  });

  test('an empty (or image-only) clipboard reads as ""', async () => {
    expect(await readClipboard(fake("linux", true).deps)).toBe("");
  });

  test("PowerShell failing falls back to wl-paste", async () => {
    const f = fake("linux", true, {
      codes: { "powershell.exe": 1 },
      out: { "wl-paste": "from x" },
    });
    expect(await readClipboard(f.deps)).toBe("from x");
    expect(f.reads.map((argv) => argv[0])).toEqual(["powershell.exe", "wl-paste"]);
  });

  test("all of them failing rejects, naming each", async () => {
    const codes = { "powershell.exe": 1, "wl-paste": 1, xclip: 1, xsel: 1 };
    await expect(readClipboard(fake("linux", true, { codes }).deps)).rejects.toThrow(
      "no clipboard tool available (powershell.exe exited 1; wl-paste exited 1; xclip exited 1; xsel exited 1)",
    );
  });
});

describe("native win32 takes the SAME constants (W2, D6)", () => {
  test("clip.exe, UTF-16LE with no BOM (the W0 defect: `clip` + UTF-8 mangles accents)", async () => {
    const f = fake("win32", false);
    await copyToClipboard(TEXT, f.deps);
    expect(f.writes.map((w) => w.argv)).toEqual([["clip.exe"]]);
    const bytes = f.writes[0]?.bytes ?? new Uint8Array();
    expect(bytes.length).toBe(TEXT.length * 2);
    expect(sameBytes(bytes, utf16le(TEXT))).toBe(true);
    expect([bytes[0], bytes[1]]).not.toEqual([0xff, 0xfe]);
  });

  test("the read is the constant PowerShell command, and nothing else is tried", async () => {
    const f = fake("win32", false, { out: { "powershell.exe": "riga" } });
    expect(await readClipboard(f.deps)).toBe("riga");
    expect(f.reads).toEqual([PS_READ]);
  });

  test("clip.exe failing rejects: there is no Linux tool on native Windows", async () => {
    await expect(
      copyToClipboard("a", fake("win32", false, { codes: { "clip.exe": 1 } }).deps),
    ).rejects.toThrow("no clipboard tool available (clip.exe exited 1)");
  });
});

describe("the platforms without WSL keep today's argv, order and bytes", () => {
  const write = [
    ["darwin", "pbcopy"],
    ["linux", "wl-copy"],
  ] as const;

  for (const [platform, command] of write) {
    test(`${platform} writes with ${command}, UTF-8`, async () => {
      const f = fake(platform, false);
      await copyToClipboard(TEXT, f.deps);
      expect(f.writes.map((w) => w.argv)).toEqual([[command]]);
      expect(Buffer.from(f.writes[0]?.bytes ?? new Uint8Array()).toString("utf8")).toBe(TEXT);
    });
  }

  test("plain linux never tries a Windows tool", async () => {
    const f = fake("linux", false, {
      codes: { "wl-copy": 1, xclip: 1 },
      throws: { xsel: new Error("no xsel") },
    });
    await copyToClipboard("a", f.deps).catch(() => undefined);
    expect(f.writes.map((w) => w.argv[0])).toEqual(["wl-copy", "xclip", "xsel"]);
    const r = fake("linux", false, {
      codes: { "wl-paste": 1, xclip: 1 },
      throws: { xsel: new Error("no xsel") },
    });
    await readClipboard(r.deps).catch(() => undefined);
    expect(r.reads.map((argv) => argv[0])).toEqual(["wl-paste", "xclip", "xsel"]);
  });

  test("the read order is pinned per platform", async () => {
    for (const [platform, first] of [
      ["darwin", "pbpaste"],
      ["win32", "powershell.exe"],
      ["linux", "wl-paste"],
    ] as const) {
      const f = fake(platform, false, { codes: { [first]: 1 }, out: {} });
      await readClipboard(f.deps).catch(() => "");
      expect(f.reads[0]?.[0]).toBe(first);
    }
  });
});

describe("the default adapters", () => {
  // Its fixture IS `sh -c` (a POSIX binary), not tentacle's behaviour: D7 "bin".
  posixOnly("bin")(
    "move bytes through a real child process, never the clipboard",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "tentacle-clipboard-"));
      try {
        // The write side carries BYTES, not a string: UTF-16LE arrives verbatim.
        const binary = join(dir, "bytes");
        const bytes = utf16le(TEXT);
        expect(await spawnClipboard.write(["sh", "-c", `cat > "${binary}"`], bytes)).toBe(0);
        expect(sameBytes(new Uint8Array(readFileSync(binary)), bytes)).toBe(true);
        // The read side captures stdout as UTF-8 text.
        const text = join(dir, "text");
        writeFileSync(text, new TextEncoder().encode(TEXT));
        const read = await spawnClipboard.read(["cat", text]);
        expect(read.code).toBe(0);
        expect(read.out).toBe(TEXT);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

interface ImageBehaviour {
  readonly codes?: Readonly<Record<string, number>>;
  readonly throws?: Readonly<Record<string, unknown>>;
  readonly bytes?: Readonly<Record<string, Uint8Array>>;
  readonly writeThrows?: boolean;
}

/** The image seam, recorded: no clipboard, no real file, no child process. */
function imageFake(platform: string, behaviour: ImageBehaviour = {}) {
  const runs: { argv: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const reads: (readonly string[])[] = [];
  const writes: { path: string; bytes: Uint8Array }[] = [];
  const outcome = (cmd: string): number => {
    const thrown = behaviour.throws?.[cmd];
    if (thrown !== undefined) {
      throw thrown;
    }
    return behaviour.codes?.[cmd] ?? 0;
  };
  const deps: ClipboardImageDeps = {
    platform,
    env: {},
    readFile: () => {
      throw Object.assign(new Error("no /proc/version"), { code: "ENOENT" });
    },
    write: async () => 0,
    read: async () => ({ code: 0, out: "" }),
    run: async (argv, env) => {
      runs.push({ argv, env });
      return outcome(argv[0] ?? "");
    },
    readBytes: async (argv) => {
      reads.push(argv);
      const code = outcome(argv[0] ?? "");
      return { code, out: behaviour.bytes?.[argv[0] ?? ""] ?? new Uint8Array() };
    },
    writeFile: async (path, bytes) => {
      if (behaviour.writeThrows === true) {
        throw new Error("disk full");
      }
      writes.push({ path, bytes });
    },
    imagePath: () => IMAGE_PATH,
  };
  return { deps, runs, reads, writes };
}

describe("readClipboardImage (feat/tui-clipboard-image)", () => {
  test("Windows: the constant -STA PowerShell script, the path only in its env", async () => {
    const f = imageFake("win32");
    expect(await readClipboardImage(f.deps)).toBe(IMAGE_PATH);
    expect(f.runs).toEqual([{ argv: PS_IMAGE, env: { TENTACLE_CLIP_OUT: IMAGE_PATH } }]);
    // Never interpolated into the script (the path is per-call data).
    expect(PS_IMAGE.at(-1)).not.toContain(IMAGE_PATH);
    expect(PS_IMAGE).toContain("-STA");
  });

  test("Windows: GetImage finding nothing (exit 3) is null, not an error", async () => {
    const f = imageFake("win32", { codes: { "powershell.exe": 3 } });
    expect(await readClipboardImage(f.deps)).toBeNull();
    expect(f.runs.length).toBe(1);
  });

  test("Windows: a spawn failure is null too", async () => {
    const f = imageFake("win32", { throws: { "powershell.exe": new Error("no powershell") } });
    expect(await readClipboardImage(f.deps)).toBeNull();
  });

  test("macOS: osascript reads «class PNGf» and writes the env path", async () => {
    const f = imageFake("darwin");
    expect(await readClipboardImage(f.deps)).toBe(IMAGE_PATH);
    expect(f.runs).toEqual([{ argv: OSASCRIPT_IMAGE, env: { TENTACLE_CLIP_OUT: IMAGE_PATH } }]);
    expect(OSASCRIPT_IMAGE.join(" ")).toContain("«class PNGf»");
  });

  test("macOS: no PNG on the clipboard (non-zero) is null", async () => {
    const f = imageFake("darwin", { codes: { osascript: 1 } });
    expect(await readClipboardImage(f.deps)).toBeNull();
  });

  test("Linux: wl-paste's PNG bytes are written to the temp path", async () => {
    const f = imageFake("linux", { bytes: { "wl-paste": PNG_BYTES } });
    expect(await readClipboardImage(f.deps)).toBe(IMAGE_PATH);
    expect(f.reads).toEqual([["wl-paste", "-t", "image/png"]]);
    expect(f.writes.length).toBe(1);
    expect(f.writes[0]?.path).toBe(IMAGE_PATH);
    expect(sameBytes(f.writes[0]?.bytes ?? new Uint8Array(), PNG_BYTES)).toBe(true);
  });

  test("Linux: an empty wl-paste falls through to xclip's image target", async () => {
    const f = imageFake("linux", {
      codes: { "wl-paste": 1 },
      bytes: { xclip: PNG_BYTES },
    });
    expect(await readClipboardImage(f.deps)).toBe(IMAGE_PATH);
    expect(f.reads).toEqual([
      ["wl-paste", "-t", "image/png"],
      ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"],
    ]);
    expect(f.writes.length).toBe(1);
  });

  test("Linux: no image anywhere is null and writes nothing", async () => {
    const f = imageFake("linux");
    expect(await readClipboardImage(f.deps)).toBeNull();
    expect(f.reads.map((argv) => argv[0])).toEqual(["wl-paste", "xclip"]);
    expect(f.writes).toEqual([]);
  });

  test("Linux: a failed temp write tries the next tool, then gives up quietly", async () => {
    const f = imageFake("linux", { bytes: { "wl-paste": PNG_BYTES }, writeThrows: true });
    expect(await readClipboardImage(f.deps)).toBeNull();
    expect(f.reads.map((argv) => argv[0])).toEqual(["wl-paste", "xclip"]);
  });

  test("the Windows spawn carries windowsHide (no console over the TUI)", async () => {
    const calls: Parameters<typeof recordBunSpawn>[0] = [];
    const restore = recordBunSpawn(calls);
    try {
      expect(
        await readClipboardImage({ platform: "win32", imagePath: () => "C:\\tmp\\clip.png" }),
      ).toBe("C:\\tmp\\clip.png");
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.cmd).toEqual(PS_IMAGE);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
    const env = calls[0]?.options.env as Record<string, string | undefined>;
    expect(env.TENTACLE_CLIP_OUT).toBe("C:\\tmp\\clip.png");
  });
});
