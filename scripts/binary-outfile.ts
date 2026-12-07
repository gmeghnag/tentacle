/**
 * The file `bun build --compile` actually writes (docs/feat/windows-ci.md).
 *
 * Bun appends `.exe` to `compile.outfile` for a Windows TARGET, whatever the
 * host: a `bun-windows-x64` build asked for `dist/tentacle` lands in
 * `dist/tentacle.exe`. `scripts/build.ts` reads the binary back to verify its
 * version and build markers, so it must name the real file — asking for
 * `outfile` gets `ENOENT` on a cross-build. A native Windows build is a `.exe`
 * too, so with no target the host platform decides.
 *
 * Pure (no `process`): the platform is a parameter, so it is tested here on any
 * host, including both Windows cases on macOS.
 */
export function binaryOutfile(base: string, target?: string, platform?: string): string {
  const windows = target ? target.includes("windows") : platform === "win32";
  // Bun's own rule: `.exe` is appended only to a name that does not already end in it.
  return windows && !/\.exe$/i.test(base) ? `${base}.exe` : base;
}
