/**
 * The pure decisions behind `tentacle update` (docs/feat/tentacle-update.md):
 * version order, tag parsing, the laptop asset name, and what to replace.
 * No I/O, so every branch is unit-tested here; `update.ts` only executes it.
 */
import type { PodBinaryTarget } from "./pod-binary.ts";
import { MARKER_VERSION_RE } from "./version.ts";

/**
 * The oldest version `update` installs: earlier builds carry no version
 * marker, so their pod binaries could never be recognised (D2). Pre-public, no
 * compatibility with them is kept.
 */
export const MIN_UPDATE_VERSION = "0.1.0";

/** Release tags are `v<version>` (the workflow refuses any other, build.yml). */
export function normalizeTag(input: string): { tag: string; version: string } {
  const version = input.startsWith("v") ? input.slice(1) : input;
  if (!MARKER_VERSION_RE.test(version) || !/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error(`not a release version: ${JSON.stringify(input)} (expected e.g. v0.4.0)`);
  }
  return { tag: `v${version}`, version };
}

/**
 * The tag in the `Location` of `GET /releases/latest` (a 302 to
 * `…/releases/tag/<tag>`), or `undefined` if it is not that shape.
 */
export function tagFromLatestLocation(location: string | null): string | undefined {
  const match = location ? /\/releases\/tag\/([^/?#]+)$/.exec(location) : null;
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

/**
 * Semver precedence: `-1 | 0 | 1`. `major.minor.patch` numerically, then a
 * pre-release sorts before its release, then pre-release identifiers
 * left to right (numeric < alphanumeric, numbers numerically). Build metadata
 * (`+…`) is ignored.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = "", pre] = (v.split("+")[0] ?? "").split(/-(.*)/s);
    return { core: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) {
      return Math.sign(d);
    }
  }
  if (x.pre === undefined || y.pre === undefined) {
    return x.pre === y.pre ? 0 : x.pre === undefined ? 1 : -1;
  }
  const xs = x.pre.split(".");
  const ys = y.pre.split(".");
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const p = xs[i];
    const q = ys[i];
    if (p === undefined || q === undefined) {
      return p === undefined ? -1 : 1;
    }
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d !== 0) {
        return Math.sign(d);
      }
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

/**
 * The release asset for THIS machine (`tentacle-bun-<os>-<arch>`, + `.exe` on
 * Windows), or an error. The `win32` `.exe` name is what winget's `portable`
 * and scoop's `bin` install (D1, docs/feat/windows-distribution.md).
 */
export function laptopAsset(platform: string, arch: string): string {
  const os =
    platform === "darwin" || platform === "linux" || platform === "win32" ? platform : undefined;
  const cpu = arch === "x64" || arch === "arm64" ? arch : undefined;
  if (!os || !cpu) {
    throw new Error(`no tentacle release for ${platform}/${arch} (darwin|linux|win32 × x64|arm64)`);
  }
  // The Bun TARGET word, not the Node platform one (`bun-windows-x64`, D1).
  const target = os === "win32" ? "windows" : os;
  return `tentacle-bun-${target}-${cpu}${os === "win32" ? ".exe" : ""}`;
}

/**
 * The package manager that OWNS `execPath`, or `null` for a plain copy (D6,
 * docs/feat/windows-distribution.md): each of them keeps its own records of the
 * installed files, so replacing one of them under it desyncs the install. Path
 * segments only, case-insensitive, `/` or `\` (a test on any host).
 */
export function installManager(execPath: string): "scoop" | "winget" | null {
  const path = `\\${execPath.toLowerCase().replace(/\//g, "\\")}`;
  if (path.includes("\\scoop\\apps\\")) {
    return "scoop";
  }
  if (path.includes("\\winget\\packages\\") || path.includes("\\winget\\links\\")) {
    return "winget";
  }
  return null;
}

/**
 * The name a running executable is renamed ASIDE to before the new one takes
 * its place on Windows (D3): `.<base>.<12 hex>.old`, in the same directory. The
 * hex part is unique per attempt, so an aside that another running tentacle
 * still holds never blocks the next update; `isAside` finds the leftovers a
 * later start sweeps (D4).
 */
export function asideName(base: string, hex: string): string {
  return `.${base}.${hex}.old`;
}

const HEX12 = /^[0-9a-f]{12}$/;
const OLD_SUFFIX = ".old";

/**
 * Whether `name` is an aside of THIS executable (`base`), not a temp and not
 * another `.<x>.<12 hex>.old` file: the sweep runs in a SHARED user bin dir, so
 * a bare pattern match could delete a file that is not ours.
 */
export function isAside(name: string, base: string): boolean {
  const prefix = `.${base}.`;
  if (!name.startsWith(prefix) || !name.endsWith(OLD_SUFFIX)) {
    return false;
  }
  return HEX12.test(name.slice(prefix.length, name.length - OLD_SUFFIX.length));
}

export interface PlanInput {
  /** This CLI's version (never "dev": refused before planning). */
  readonly current: string;
  /** The resolved target version (no `v`). */
  readonly target: string;
  /** `--version` was given: move to `target` even if it is older. */
  readonly explicit: boolean;
  /** Each pod binary's marker version; `undefined` = missing or no marker. */
  readonly pods: Readonly<Record<PodBinaryTarget, string | undefined>>;
  /** Installed helpers that are stale against the final version (decisions 9/10). */
  readonly staleHelpers?: readonly string[];
}

export interface UpdatePlan {
  /** The version to install the CLI at, or `null` to leave it alone. */
  readonly self: string | null;
  /** The version the pod binaries must be at: the version the CLI ends at (D1). */
  readonly podVersion: string;
  /** Pod binaries to (re)install: missing, unknown, or ≠ `podVersion` (never when `ahead`). */
  readonly podTargets: readonly PodBinaryTarget[];
  /** Installed helper files to replace (never when `ahead`). */
  readonly helperTargets: readonly string[];
  /**
   * `current`: nothing to do · `update`: the CLI moves (or only pods are filled
   * in, see `podTargets`) · `ahead`: this CLI is newer than the latest release
   * (no `--version`), so it stays, and its pods are NOT fetched: its own
   * version may be unreleased (`--version v<current>` fetches them if it is).
   */
  readonly status: "current" | "update" | "ahead";
}

/**
 * What `update` replaces. The CLI moves only on an explicit `--version` that
 * differs, or when latest > current (never an implicit downgrade). The pods
 * always end at the CLI's final version, whatever the CLI does (D1), so a
 * current CLI still gets missing/stale/unknown pod binaries filled in.
 */
export function planUpdate(input: PlanInput): UpdatePlan {
  const order = compareVersions(input.target, input.current);
  if (!input.explicit && order < 0) {
    return {
      self: null,
      podVersion: input.current,
      podTargets: [],
      helperTargets: [],
      status: "ahead",
    };
  }
  const moves = input.explicit ? input.target !== input.current : order > 0;
  const self = moves ? input.target : null;
  const podVersion = self ?? input.current;
  const podTargets = (Object.keys(input.pods) as PodBinaryTarget[]).filter(
    (t) => input.pods[t] !== podVersion,
  );
  const helperTargets = input.staleHelpers ?? [];
  const status =
    self !== null || podTargets.length > 0 || helperTargets.length > 0 ? "update" : "current";
  return { self, podVersion, podTargets, helperTargets, status };
}

/** A helper that sits beside `tentacle` and that `update` keeps in step with it. */
export interface HelperAsset {
  readonly kind: "desktop" | "voice";
  /** The installed file name, beside the CLI. */
  readonly file: string;
  /** The release asset (the installers' names: scripts/install.sh, install.ps1). */
  readonly asset: string;
}

/** The helpers this OS can have installed (Linux: none; voice is Mac only). */
export function helperAssets(platform: string, arch: string): readonly HelperAsset[] {
  if (platform === "darwin") {
    return [
      { kind: "desktop", file: "tentacle-desktop", asset: "tentacle-desktop-darwin" },
      { kind: "voice", file: "tentacle-voice", asset: "tentacle-voice-darwin" },
    ];
  }
  if (platform === "win32" && (arch === "x64" || arch === "arm64")) {
    return [
      {
        kind: "desktop",
        file: "tentacle-desktop.exe",
        asset: `tentacle-desktop-windows-${arch}.exe`,
      },
    ];
  }
  return [];
}

/**
 * Judge a desktop helper's `--version` output against the version it must be
 * at. `kept`: names `final` (and, when `protocol` is given, speaks it).
 * `stale`: a well-formed line that differs. `foreign`: anything else (no
 * output, extra lines, a non-integer protocol). `protocol` is passed only when
 * the running code IS the final code (a moving CLI is still the old process).
 */
export function desktopVerdict(
  output: string,
  final: string,
  protocol?: number,
): "kept" | "stale" | "foreign" {
  const lines = output.trim().split(/\r?\n/);
  const m =
    lines.length === 1 ? /^tentacle-desktop (\S+) protocol (\d+)$/.exec(lines[0] ?? "") : null;
  if (!m) {
    return "foreign";
  }
  if (m[1] !== final) {
    return "stale";
  }
  return protocol !== undefined && Number(m[2]) !== protocol ? "stale" : "kept";
}
