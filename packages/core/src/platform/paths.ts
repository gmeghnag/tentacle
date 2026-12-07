/**
 * The platform's path vocabulary, as pure string functions (docs/eval/windows-support.md,
 * slice W2): the repo compares paths by hand in a handful of places (`~`
 * shortening, "is this inside that", the session store's key), and every one of
 * them assumed POSIX — a `/` separator and a case-sensitive filesystem. On a
 * native Windows host (`process.platform === "win32"`) those comparisons answered
 * `false`, silently: `~` shortening did nothing, a root was never "inside" a cwd,
 * and `C:\Repo` and `c:\repo` named two stores on one case-insensitive disk.
 *
 * Node-free and string-only: `platform` is a PARAMETER (never a read of
 * `process`), so `@tentacle/core` stays importable by the mobile app and every
 * row is testable on any host. POSIX (`linux`, `darwin`, and WSL, which is
 * `linux`) is byte-for-byte today's behaviour — the win32 branch is the only
 * new one.
 *
 * The win32 canonical form is "folded": `/` written `\`, case lowered, a
 * trailing `\` dropped (roots keep theirs). Case folding means a path that only
 * differs in case names the same directory, which is what NTFS does by default;
 * a case-SENSITIVE NTFS directory therefore shares a key with its case
 * variant — accepted (the alternative is a store split on every `C:\` vs `c:\`).
 */

/** Is this a native Windows host? (WSL reports `linux`, so it takes the POSIX row.) */
const isWin = (platform: string): boolean => platform === "win32";

/** win32's separator. */
const SEP = "\\";

/** Separators unified and case lowered — length-preserving, so slices stay valid. */
function foldRaw(p: string): string {
  return p.replaceAll("/", SEP).toLowerCase();
}

/**
 * The canonical form of a directory path on `platform`: POSIX returns `p`
 * untouched; win32 unifies separators, lowers case and drops a trailing
 * separator (a root — `c:\`, `\\server\share\` — keeps it).
 */
export function pathFold(p: string, platform: string): string {
  if (!isWin(platform)) {
    return p;
  }
  const folded = foldRaw(p);
  return folded.length > 1 && folded.endsWith(SEP) && !isRootPath(folded, platform)
    ? folded.slice(0, -1)
    : folded;
}

/**
 * Is this path a filesystem ROOT? A cwd of `/` (or `C:\`) is not a project: it
 * would make every spill "inside the project", so callers refuse it instead.
 * win32: a drive root (`C:\`, `c:/`) or a UNC share root (`\\server\share\`).
 */
export function isRootPath(p: string, platform: string): boolean {
  if (!isWin(platform)) {
    return p === "/";
  }
  const folded = foldRaw(p);
  // `\\?\C:\` reads as a UNC root here (server `?`), which is the answer we want.
  return /^[a-z]:\\$/.test(folded) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(folded);
}

/** `dir` as a prefix: itself when it already ends in a separator, else plus one. */
function dirPrefix(dir: string, sep: string): string {
  return dir.endsWith(sep) ? dir : `${dir}${sep}`;
}

/**
 * Is `child` the directory `dir`, or something under it? On a path BOUNDARY:
 * `/home/u2` is not inside `/home/u`, and neither is `C:\Users\u2` inside
 * `C:\Users\u`. A root contains every other path (the caller that must refuse a
 * root asks `isRootPath` first).
 */
export function isWithinDir(child: string, dir: string, platform: string): boolean {
  if (!isWin(platform)) {
    return child === dir || child.startsWith(dirPrefix(dir, "/"));
  }
  const c = pathFold(child, platform);
  const d = pathFold(dir, platform);
  return c === d || c.startsWith(dirPrefix(d, SEP));
}

/** Is `child` strictly under `dir` (not `dir` itself)? */
export function isStrictlyInside(child: string, dir: string, platform: string): boolean {
  return isWithinDir(child, dir, platform) && pathFold(child, platform) !== pathFold(dir, platform);
}

/**
 * `path` with the home directory written `~` — what a one-line report shows.
 * The REST keeps the path's own separators (nothing is re-cased or
 * re-separated); `home` beats `~` only on a path boundary, and an empty `home`
 * leaves the path alone.
 */
export function tildeForm(path: string, home: string, platform: string): string {
  if (!isWin(platform)) {
    return home !== "" && (path === home || path.startsWith(`${home}/`))
      ? `~${path.slice(home.length)}`
      : path;
  }
  if (home === "") {
    return path;
  }
  // Folding preserves lengths, so a slice taken on the ORIGINAL `home` length is
  // the original rest: `C:/Users/U/x` under `c:\users\u` gives `~/x`.
  const base = home.replace(/[\\/]+$/, "");
  if (base === "") {
    return path;
  }
  const foldedBase = foldRaw(base);
  const foldedPath = foldRaw(path);
  if (foldedPath === foldedBase) {
    return "~";
  }
  return foldedPath.startsWith(dirPrefix(foldedBase, SEP)) ? `~${path.slice(base.length)}` : path;
}

/**
 * A config value's `~` (and `~/x`, plus `~\x` on win32) written as `home` +
 * the rest, joined in the platform's flavour. Anything else is returned
 * untouched, so a relative value stays relative to the caller.
 */
export function expandHomeTilde(p: string, home: string, platform: string): string {
  if (!isWin(platform)) {
    if (p === "~") {
      return home;
    }
    return p.startsWith("~/") ? `${home}/${p.slice(2)}` : p;
  }
  if (p === "~") {
    return home;
  }
  return p.startsWith("~/") || p.startsWith(`~${SEP}`) ? `${home}${SEP}${p.slice(2)}` : p;
}

/**
 * The last segment of `path`, as `path.posix` / `path.win32` `basename` give it;
 * `""` for a root (or an empty path), so a caller keeps its own fallback. win32
 * splits on both separators (a mixed `C:/a\b.png` folds), POSIX only on `/` — a
 * backslash is a legal POSIX name character.
 */
export function pathBaseName(path: string, platform: string): string {
  const parts = isWin(platform) ? path.replace(/^[A-Za-z]:/, "").split(/[\\/]/) : path.split("/");
  return parts.filter((part) => part !== "").at(-1) ?? "";
}

/**
 * Is `p` an anchored config path of `platform`'s flavour (`mount.hide`,
 * `mount.hideExtra`, `tools.writableDirs`; a relative one has no anchor)?
 * POSIX: starts with `/` (unchanged — a `C:\…` string stays refused, config is
 * per host and never carried to a pod). win32: `/…` too (kept), a drive path
 * `X:\…` / `X:/…`, or a UNC `\\server\share…`; NOT drive-relative `C:x`, a
 * `\x` rooted on the current drive, nor a device path (`\\?\…`, `\\.\…`).
 */
export function isAbsoluteConfigPath(p: string, platform: string): boolean {
  if (!isWin(platform)) {
    return p.startsWith("/");
  }
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\/?.][^\\/]*\\[^\\/]+/.test(p);
}

/** `isAbsoluteConfigPath` or a `~/…` form (`~\…` too on win32); `~` alone is the caller's. */
export function isHomeOrAbsoluteConfigPath(p: string, platform: string): boolean {
  return (
    p.startsWith("~/") ||
    (isWin(platform) && p.startsWith("~\\")) ||
    isAbsoluteConfigPath(p, platform)
  );
}

/** What a config path may look like on `platform`, for an error message. */
export function configPathForms(platform: string): string {
  return isWin(platform)
    ? '"~/", "~\\", "/", "X:\\", "X:/" or a UNC "\\\\server\\share"'
    : '"~/" or "/"';
}
