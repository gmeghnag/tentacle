/**
 * The `compile` options of EVERY standalone binary we ship (the CLI and its pod
 * twin, the relay, the apps host). One place, because Bun's default is unsafe
 * for a program people start inside folders they did not write: a standalone
 * executable reads the CURRENT folder's `bunfig.toml` (whose `preload` RUNS) and
 * its `.env*` files before our first line, so the folder would decide how
 * tentacle starts. All four autoloads are off, the two Bun already leaves off
 * included, so a changed default cannot bring one back
 * (docs/fix/compiled-autoload.md). Leaf module, no import: the `deploy/` build
 * scripts of the two services use it too.
 */
export const NO_AUTOLOAD = {
  autoloadDotenv: false,
  autoloadBunfig: false,
  autoloadTsconfig: false,
  autoloadPackageJson: false,
} as const;

/** `Bun.build`'s `compile` value: `target` unset means this host. */
export function standaloneCompile(outfile: string, target: string | undefined) {
  return { outfile, ...(target ? { target } : {}), ...NO_AUTOLOAD };
}
