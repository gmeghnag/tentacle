import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import type { Exec } from "./sandbox.ts";

/** path (or `defaults:<domain>`) → `size:mtimeMs` / a digest. Never file content. */
export type Manifest = Readonly<Record<string, string>>;

/** Preference domains whose digest is compared (a short fixed list, no personal data). */
export const DEFAULT_DOMAINS: readonly string[] = [
  "NSGlobalDomain",
  "com.apple.dock",
  "com.apple.finder",
  "com.apple.TextEdit",
];

/** The fixed watch list: where default saves and settings land. */
export const defaultWatch = (home: string): string[] => [
  join(home, "Documents"),
  join(home, "Desktop"),
  join(home, "Downloads"),
  join(home, "Library", "Preferences"),
  join(home, "Library", "Keychains", "login.keychain-db"),
];

const CAP = 20000;

function walk(path: string, out: Record<string, string>, top: boolean): void {
  if (Object.keys(out).length >= CAP || !existsSync(path)) return;
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch {
    return;
  }
  out[path] = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
  // Library/Preferences: top level only (plists churn inside app containers).
  if (!stat.isDirectory() || (top && path.endsWith(`${sep}Preferences`))) {
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) {
        try {
          const child = lstatSync(join(path, name));
          out[join(path, name)] = `${child.size}:${Math.floor(child.mtimeMs)}`;
        } catch {
          // vanished while listing: the next manifest shows it
        }
      }
    }
    return;
  }
  let names: string[];
  try {
    names = readdirSync(path);
  } catch {
    return;
  }
  for (const name of names) walk(join(path, name), out, false);
}

export async function takeManifest(opts: {
  readonly watch: readonly string[];
  readonly domains?: readonly string[];
  readonly exec: Exec;
}): Promise<Manifest> {
  const out: Record<string, string> = {};
  for (const path of opts.watch) walk(path, out, true);
  for (const domain of opts.domains ?? []) {
    const result = await opts.exec(["defaults", "read", domain]);
    out[`defaults:${domain}`] = String(Bun.hash(result.out));
  }
  return out;
}

/** Paths that differ (created, removed, modified), minus anything under `ignore`. */
export function diffManifests(
  before: Manifest,
  after: Manifest,
  ignore: readonly string[],
): string[] {
  const skipped = (path: string): boolean =>
    ignore.some((root) => path === root || path.startsWith(root + sep));
  const changed: string[] = [];
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (skipped(path)) continue;
    if (before[path] !== after[path]) changed.push(path);
  }
  return changed.sort();
}
