/**
 * `tentacle update [--check] [--version vX.Y.Z]` (docs/feat/tentacle-update.md):
 * self-update the CLI and its two Linux pod binaries from the GitHub release.
 *
 * Stage everything, then commit: every file is downloaded to a temp next to its
 * destination and verified (SHA-256, D3) and the new CLI must answer
 * `--version` with the target; only then are the pod binaries renamed in, and
 * the CLI LAST. Anything that fails before the commit leaves the old install
 * untouched and removes every temp. The decisions live in `update-plan.ts`.
 */
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { access, chown as fsChown, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { DESKTOP_HELPER_PROTOCOL } from "@tentacle/tools";
import { EXIT } from "./exit-code.ts";
import { POD_BINARY_TARGETS, configBinPath } from "./pod-binary-build.ts";
import {
  type FetchLike,
  HttpStatusError,
  RELEASE_REPO,
  commitDownload,
  downloadVerifiedAsset,
  fetchSha256Sums,
} from "./pod-binary-download.ts";
import type { PodBinaryTarget } from "./pod-binary.ts";
import { tildePath } from "./pod-stderr-log.ts";
import { type Voice, whyOf } from "./say.ts";
import { replaceExecutable, sweepAsides } from "./self-replace.ts";
import { DESKTOP_INSTALL_UNIX, DESKTOP_INSTALL_WIN, VOICE_INSTALL } from "./setup-status-view.ts";
import {
  type HelperAsset,
  MIN_UPDATE_VERSION,
  compareVersions,
  desktopVerdict,
  helperAssets,
  installManager,
  laptopAsset,
  normalizeTag,
  planUpdate,
  tagFromLatestLocation,
} from "./update-plan.ts";
import { readBinaryVersion } from "./version-marker.ts";

/** `update --check` exit code when `update` would change something. */
export const EXIT_UPDATE_AVAILABLE = 10;

export interface UpdateOptions {
  /** Only report; change nothing. */
  readonly check: boolean;
  /** `--version`: this exact release (may be a downgrade). */
  readonly version?: string;
}

export interface UpdateDeps {
  /**
   * This CLI's RELEASE version (`APP_RELEASE_VERSION`, never the `+<id>`
   * `APP_VERSION`): it is compared with the latest tag, the pods' plain markers
   * and the install's own marker. `"dev"` is refused.
   */
  readonly appVersion: string;
  /** The ONE voice (docs/feat/cli-voice-subcommands.md OD1). */
  readonly say: Voice;
  /** The running executable (`process.execPath`), the file the CLI update replaces. */
  readonly execPath: string;
  /** `<configDir>`: the pod binaries go in `<configDir>/bin/`. */
  readonly configDir: string;
  readonly platform: string;
  readonly arch: string;
  readonly fetch: FetchLike;
  /** `owner/name` (default `RELEASE_REPO`). */
  readonly repo?: string;
  /** Run `<path> --version` and return its stdout; throw if it fails (seam). */
  readonly runVersion: (path: string) => Promise<string>;
  /** The commit rename (seam: a test crashes it); default `commitDownload`. */
  readonly rename?: (from: string, to: string) => Promise<void>;
  /** Whether `dir` is writable (seam); default `access(W_OK)`. */
  readonly isWritable?: (dir: string) => Promise<boolean>;
  /**
   * Under `sudo`: the invoking user, who gets back what this run creates in
   * `<configDir>` (a new `bin/` and the pod files), so a later update without
   * sudo can still write there. Default: `SUDO_UID`/`SUDO_GID` when running
   * as root, else none.
   */
  readonly sudoOwner?: { readonly uid: number; readonly gid: number } | null;
  /** The chown seam (tests); default `fs.chown`. */
  readonly chown?: (path: string, uid: number, gid: number) => Promise<void>;
  /** STDOUT: the version report and the `updated:` result (docs/fix/cli-output-streams.md D3). */
  readonly out: (text: string) => void;
  /** STDERR: errors, hints, `downloading …` progress. */
  readonly err: (text: string) => void;
}

function defaultSudoOwner(): { uid: number; gid: number } | null {
  const uid = Number(process.env.SUDO_UID);
  const gid = Number(process.env.SUDO_GID);
  return process.getuid?.() === 0 &&
    Number.isInteger(uid) &&
    Number.isInteger(gid) &&
    process.env.SUDO_UID
    ? { uid, gid }
    : null;
}

/**
 * A staging temp of `downloadVerifiedAsset`: `.<asset>.<12 hex>.tmp`, plus
 * `.exe` on Windows (D5 of docs/feat/windows-distribution.md: the staged CLI is
 * run for its `--version`, and CreateProcess only runs a `.exe`).
 */
const TEMP_RE = /^\.tentacle-(bun|desktop|voice)-[a-z0-9-]+\.[0-9a-f]{12}\.tmp(\.exe)?$/;
/**
 * A temp untouched for this long belongs to a killed run. A concurrent run's
 * finished temp stops changing while it downloads the next asset, so the
 * cutoff must outlast a whole slow update, not just one write.
 */
const STALE_TEMP_MS = 60 * 60_000;

/**
 * Remove staging temps left behind by a killed `update`, and (on Windows) the
 * executable images earlier replacements renamed aside — both best effort (D4).
 */
async function removeStaleTemps(
  dirs: readonly string[],
  platform: string,
  exeBase: string,
  helperBases: readonly string[] = [],
): Promise<void> {
  const cutoff = Date.now() - STALE_TEMP_MS;
  for (const dir of dirs) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue; // no such dir yet
    }
    for (const name of names.filter((n) => TEMP_RE.test(n))) {
      const path = join(dir, name);
      try {
        if ((await stat(path)).mtimeMs < cutoff) {
          await rm(path, { force: true });
        }
      } catch {
        // raced with another run: fine
      }
    }
    if (platform === "win32") {
      // An aside cannot be unlinked while a process runs from it: `sweepAsides`
      // skips those, silently, and a later start gets them (D4).
      await sweepAsides(dir, exeBase);
      for (const base of helperBases) {
        await sweepAsides(dir, base);
      }
    }
  }
}

/**
 * The default `runVersion`: spawn `<path> --version`. On timeout it is sent
 * SIGTERM, then SIGKILL after `graceMs` (a binary that ignores SIGTERM must
 * not hang the update).
 */
export async function spawnVersion(
  path: string,
  options: { readonly timeoutMs?: number; readonly graceMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const graceMs = options.graceMs ?? 2_000;
  const proc = Bun.spawn([path, "--version"], { stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  let killer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill("SIGTERM");
    killer = setTimeout(() => proc.kill("SIGKILL"), graceMs);
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      throw new Error(`timed out after ${timeoutMs} ms`);
    }
    if (code !== 0) {
      throw new Error(`exited ${code}${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
    }
    return stdout;
  } finally {
    clearTimeout(timer);
    clearTimeout(killer);
  }
}

async function defaultIsWritable(dir: string): Promise<boolean> {
  try {
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The latest release's tag, from the `/releases/latest` redirect (not the
 * REST API: no 60 req/h unauthenticated limit, no JSON; drafts and
 * pre-releases are never "latest").
 */
export async function resolveLatestTag(
  doFetch: FetchLike,
  repo: string = RELEASE_REPO,
): Promise<string> {
  const url = `https://github.com/${repo}/releases/latest`;
  let response: Response;
  try {
    response = await doFetch(url, { redirect: "manual" });
  } catch (error) {
    throw new Error(
      `cannot reach ${url}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  await response.body?.cancel().catch(() => {});
  const tag = tagFromLatestLocation(response.headers.get("location"));
  if (response.status >= 300 && response.status < 400 && tag) {
    return tag;
  }
  // No full release: a private repo answers 404; a public one with only
  // pre-releases (or none) redirects to `…/releases`, not to a tag.
  if (response.status === 404 || (response.status >= 300 && response.status < 400)) {
    throw new Error(
      `no published release at https://github.com/${repo}/releases (HTTP ${response.status}): the repository has no non-pre-release release yet, or it is not public. Pick a tag with --version vX.Y.Z`,
    );
  }
  if (response.status === 403 || response.status === 429) {
    throw new Error(
      `GitHub refused ${url} (HTTP ${response.status}: rate-limited or blocked); try again later`,
    );
  }
  throw new Error(`unexpected answer from ${url}: HTTP ${response.status}`);
}

/** Explain a 404 on a release file: the tag does not exist, or the repo is not public. */
function releaseError(error: unknown, tag: string, repo: string): Error {
  if (error instanceof HttpStatusError && error.status === 404) {
    return new Error(
      `release ${tag} not found at https://github.com/${repo}/releases (${error.url}: HTTP 404): no such tag, or the repository is not public`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

/** Run `tentacle update`; returns the process exit code. */
export async function runUpdate(options: UpdateOptions, deps: UpdateDeps): Promise<number> {
  const { out, err, say } = deps;
  if (deps.appVersion === "dev") {
    err(
      say.error("update.source_build", {
        what: "Can't update a source checkout",
        next: "git pull && bun install && bun run compile",
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  const repo = deps.repo ?? RELEASE_REPO;
  const rename = deps.rename ?? commitDownload;
  const isWritable = deps.isWritable ?? defaultIsWritable;
  const sudoOwner = deps.sudoOwner === undefined ? defaultSudoOwner() : deps.sudoOwner;
  const chown = deps.chown ?? fsChown;
  // Every temp that is not yet committed; removed in `finally` on any failure.
  const staged = new Set<string>();
  try {
    const asset = laptopAsset(deps.platform, deps.arch);
    const { tag: targetTag, version: target } = options.version
      ? normalizeTag(options.version)
      : normalizeTag(await resolveLatestTag(deps.fetch, repo));
    if (compareVersions(target, MIN_UPDATE_VERSION) < 0) {
      throw new Error(
        `versions before ${MIN_UPDATE_VERSION} cannot be installed by update (${targetTag} has no version marker)`,
      );
    }

    const binDir = join(deps.configDir, "bin");
    const installDir = dirname(deps.execPath);
    if (!options.check) {
      await removeStaleTemps(
        [installDir, binDir],
        deps.platform,
        basename(deps.execPath),
        helperAssets(deps.platform, deps.arch).map((h) => h.file),
      );
    }
    const pods = {} as Record<PodBinaryTarget, string | undefined>;
    for (const t of POD_BINARY_TARGETS) {
      const path = configBinPath(deps.configDir, t);
      pods[t] = existsSync(path) ? await readBinaryVersion(path) : undefined;
    }
    let plan = planUpdate({
      current: deps.appVersion,
      target,
      explicit: options.version !== undefined,
      pods,
    });
    // The helpers already installed beside tentacle (decision 1) and which of
    // the desktop ones are stale against the version this run ends at (4, 9).
    // `ahead` fetches and replaces nothing (3).
    const installLine = (h: HelperAsset): string =>
      h.kind === "voice"
        ? VOICE_INSTALL
        : deps.platform === "win32"
          ? DESKTOP_INSTALL_WIN
          : DESKTOP_INSTALL_UNIX;
    const helperFound: HelperAsset[] = [];
    const helperLines: string[] = [];
    let helpersEnabled = plan.status !== "ahead";
    if (helpersEnabled) {
      const finalVersion = plan.self ?? deps.appVersion;
      const stale: string[] = [];
      for (const h of helperAssets(deps.platform, deps.arch)) {
        const path = join(installDir, h.file);
        const found = await stat(path).catch(() => undefined);
        if (!found) {
          continue;
        }
        if (!found.isFile()) {
          err(
            say.warning("update.helper_skipped", {
              what: `Couldn't replace ${h.file}`,
              why: `${tildePath(path, undefined, deps.platform)} is not a file`,
              next: installLine(h),
            }),
          );
          continue;
        }
        helperFound.push(h);
        if (h.kind === "desktop") {
          const output = await deps.runVersion(path).catch(() => "");
          // The protocol is judged only when the running code IS the final code:
          // a moving CLI is still the old process (its constant is the old one).
          const verdict = desktopVerdict(
            output,
            finalVersion,
            plan.self ? undefined : DESKTOP_HELPER_PROTOCOL,
          );
          const was = /^tentacle-desktop (\S+) protocol \d+$/.exec(output.trim())?.[1];
          if (verdict !== "kept") {
            stale.push(h.file);
          }
          helperLines.push(
            `  ${h.file}: ${verdict === "kept" ? "up to date" : `${was ?? "unknown version"} → ${finalVersion}`}\n`,
          );
        }
      }
      plan = planUpdate({
        current: deps.appVersion,
        target,
        explicit: options.version !== undefined,
        pods,
        staleHelpers: stale,
      });
    }
    // Report.
    const podLine = (t: PodBinaryTarget): string =>
      `  ${t}: ${pods[t] ?? (existsSync(configBinPath(deps.configDir, t)) ? "unknown version" : "missing")}${plan.podTargets.includes(t) ? ` → ${plan.podVersion}` : ""}\n`;
    if (plan.self) {
      out(`tentacle ${deps.appVersion} → ${plan.self}\n`);
    } else if (plan.status === "ahead") {
      out(`tentacle ${deps.appVersion} is newer than latest (${targetTag}); kept\n`);
    } else {
      out(`tentacle ${deps.appVersion} is up to date (${targetTag})\n`);
    }
    out(`pod binaries (${binDir}):\n${POD_BINARY_TARGETS.map(podLine).join("")}`);
    if (helperLines.length > 0) {
      out(`helpers (${installDir}):\n${helperLines.join("")}`);
    }
    if (plan.status === "ahead" && POD_BINARY_TARGETS.some((t) => pods[t] !== deps.appVersion)) {
      // Not fetched: this version may be unreleased. Exit 0: nothing `update`
      // would do; the user decides. A hint: stderr.
      err(
        `pod binaries not at ${deps.appVersion} are left alone (it may be unreleased); if v${deps.appVersion} is a published release: tentacle update --version v${deps.appVersion}\n`,
      );
    }
    if (options.check) {
      return plan.status === "update" ? EXIT_UPDATE_AVAILABLE : 0;
    }
    // Decision 10: a current tentacle still compares an installed voice helper.
    const voiceToCheck = plan.status === "current" && helperFound.some((h) => h.kind === "voice");
    if (plan.status !== "update" && !voiceToCheck) {
      return 0;
    }
    // D6: a package manager OWNS the file it installed (scoop's apps dir,
    // winget's Links/Packages). Replacing it would desync its records, so the
    // CLI is left alone, the hint names its own upgrade command, and the pod
    // binaries are still filled in at the version this CLI already is.
    if (plan.self) {
      const manager = installManager(deps.execPath);
      if (manager) {
        err(
          `tentacle is managed by ${manager}: run \`${manager === "scoop" ? "scoop update tentacle" : "winget upgrade tentacle"}\` to move the CLI; the pod binaries are filled in at ${deps.appVersion}\n`,
        );
        plan = planUpdate({
          current: deps.appVersion,
          target: deps.appVersion,
          explicit: false,
          pods,
        });
        // Decision 11: the helpers beside a managed tentacle are the manager's.
        helpersEnabled = false;
        if (plan.status !== "update") {
          return 0;
        }
      }
    }

    // Never overwrite a file that is not this very tentacle.
    if (plan.self) {
      const installed = await readBinaryVersion(deps.execPath).catch(() => undefined);
      if (installed !== deps.appVersion) {
        throw new Error(
          `${deps.execPath} is not tentacle ${deps.appVersion} (its version marker reads ${installed ?? "nothing"}); refusing to overwrite it`,
        );
      }
    }
    // D5: refuse an unwritable destination BEFORE downloading anything.
    if (plan.self && !(await isWritable(installDir))) {
      if (deps.platform === "win32") {
        // D10: no `sudo` on Windows — write access, or a user-dir reinstall.
        err(
          say.error("update.not_writable", {
            what: `Couldn't replace ${tildePath(deps.execPath, undefined, deps.platform)}`,
            why: `${tildePath(installDir, undefined, deps.platform)} is not writable\nrun with write access, or reinstall with install.ps1`,
            exit: EXIT.failed,
          }),
        );
        return EXIT.failed;
      }
      err(
        say.error("update.not_writable", {
          what: `Couldn't replace ${tildePath(deps.execPath)}`,
          why: `${tildePath(installDir)} is not writable`,
          next: `sudo TENTACLE_CONFIG_DIR=${deps.configDir} ${deps.execPath} update${options.version ? ` --version ${targetTag}` : ""}`,
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    // The dirs this run creates (for the sudo chown below).
    const createdDirs: string[] = [];
    if (plan.podTargets.length > 0) {
      const first = await mkdir(binDir, { recursive: true });
      if (first) {
        let dir = first;
        createdDirs.push(dir);
        for (const part of relative(first, binDir).split("/").filter(Boolean)) {
          dir = join(dir, part);
          createdDirs.push(dir);
        }
      }
      if (!(await isWritable(binDir))) {
        err(
          say.error("update.not_writable", {
            what: "Couldn't write the pod binaries",
            why: `${tildePath(binDir)} is not writable`,
            exit: EXIT.failed,
          }),
        );
        return EXIT.failed;
      }
    }

    // Stage: SHA256SUMS once per tag, then each file to a verified temp.
    const sumsByTag = new Map<string, ReadonlyMap<string, string>>();
    const sumsFor = async (tag: string): Promise<ReadonlyMap<string, string>> => {
      const cached = sumsByTag.get(tag);
      if (cached) {
        return cached;
      }
      const sums = await fetchSha256Sums(tag, { fetch: deps.fetch, repo }).catch((error) => {
        throw releaseError(error, tag, repo);
      });
      sumsByTag.set(tag, sums);
      return sums;
    };
    const stage = async (tag: string, name: string, destDir: string): Promise<string> => {
      const temp = await downloadVerifiedAsset({
        tag,
        asset: name,
        destDir,
        sums: await sumsFor(tag),
        fetch: deps.fetch,
        repo,
        // D5: only the CLI (`.exe`) is ever SPAWNED from its temp, for the
        // `--version` check, and CreateProcess needs the `.exe` last.
        tempSuffix: deps.platform === "win32" && name.endsWith(".exe") ? ".exe" : "",
      }).catch((error) => {
        throw releaseError(error, tag, repo);
      });
      staged.add(temp);
      return temp;
    };

    const podTag = `v${plan.podVersion}`;
    const podTemps: [string, string][] = [];
    for (const t of plan.podTargets) {
      err(`downloading ${t} (${podTag})…\n`);
      const temp = await stage(podTag, `tentacle-${t}`, binDir);
      // The marker must name exactly this release (D2): `run` would refuse
      // anything else, so an inconsistent or marker-less asset is never installed.
      const marked = await readBinaryVersion(temp);
      if (marked !== plan.podVersion) {
        throw new Error(
          marked === undefined
            ? `${podTag} ${t} carries no version marker`
            : `${podTag} ${t} carries version ${marked}, not ${plan.podVersion}`,
        );
      }
      podTemps.push([temp, configBinPath(deps.configDir, t)]);
    }
    let selfTemp: string | undefined;
    if (plan.self) {
      err(`downloading ${asset} (${targetTag})…\n`);
      selfTemp = await stage(targetTag, asset, installDir);
      // The new CLI must run here and be exactly the target version.
      let answer: string;
      try {
        answer = (await deps.runVersion(selfTemp)).trim();
      } catch (error) {
        throw new Error(
          `the downloaded ${asset} does not run: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (answer !== `tentacle ${plan.self}`) {
        throw new Error(
          `the downloaded ${asset} reports "${answer}", expected "tentacle ${plan.self}"`,
        );
      }
    }

    // Commit: pods first, the CLI LAST. A crash in between leaves new pods and
    // the old CLI: `run` then asks for `tentacle update`, which fetches only
    // the CLI (the pods already match its target) and converges.
    for (const [temp, final] of podTemps) {
      await rename(temp, final);
      staged.delete(temp);
    }
    // Under sudo, hand what we created in the user's config dir back to them.
    if (sudoOwner) {
      for (const path of [...createdDirs, ...podTemps.map(([, final]) => final)]) {
        await chown(path, sudoOwner.uid, sudoOwner.gid);
      }
    }
    if (selfTemp) {
      // D3: on Windows the running image is renamed aside first; elsewhere this
      // is the single rename it always was.
      await replaceExecutable(selfTemp, deps.execPath, { platform: deps.platform, rename });
      staged.delete(selfTemp);
    }
    // The helpers, LAST and best effort (decision 2): nothing in here may throw
    // out of `runUpdate` or touch the already committed CLI.
    const finalVersion = plan.self ?? deps.appVersion;
    const finalTag = `v${finalVersion}`;
    const replaced: string[] = [];
    const todo = helpersEnabled
      ? helperFound.filter((h) => h.kind === "voice" || plan.helperTargets.includes(h.file))
      : [];
    const skip = (h: HelperAsset, why: string): void => {
      err(
        say.warning("update.helper_skipped", {
          what: `Couldn't replace ${h.file}`,
          why,
          next: installLine(h),
        }),
      );
    };
    let sums: ReadonlyMap<string, string> | undefined;
    if (todo.length > 0) {
      try {
        sums = await sumsFor(finalTag);
      } catch (error) {
        err(
          say.warning("update.helper_skipped", {
            what: `Couldn't check the helpers (${todo.map((h) => h.file).join(", ")})`,
            ...whyOf(error),
            next: installLine(todo[0] as HelperAsset),
          }),
        );
      }
    }
    for (const h of sums ? todo : []) {
      const dest = join(installDir, h.file);
      let temp: string | undefined;
      try {
        const listed = sums?.get(h.asset);
        if (!listed) {
          err(say.info("update.helper_skipped", `${h.file} not in ${finalTag}; kept`));
          continue;
        }
        if (h.kind === "voice") {
          // No version in its `--version`: equal bytes are the only "kept".
          const have = createHash("sha256")
            .update(new Uint8Array(await readFile(dest)))
            .digest("hex");
          if (have === listed.toLowerCase()) {
            continue;
          }
        }
        if (!(await isWritable(installDir))) {
          throw new Error(`${tildePath(installDir, undefined, deps.platform)} is not writable`);
        }
        temp = await stage(finalTag, h.asset, installDir);
        let answer: string;
        try {
          answer = (await deps.runVersion(temp)).trim();
        } catch (error) {
          throw new Error(
            `the downloaded ${h.asset} does not run on this machine: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const ok =
          h.kind === "desktop"
            ? desktopVerdict(answer, finalVersion) === "kept"
            : /^tentacle-voice protocol \d+$/.test(answer);
        if (!ok) {
          throw new Error(
            `the downloaded ${h.asset} reports "${answer.split("\n")[0] ?? ""}", this tentacle is ${finalVersion}`,
          );
        }
        await replaceExecutable(temp, dest, { platform: deps.platform, rename });
        staged.delete(temp);
        temp = undefined;
        if (sudoOwner && (await stat(installDir)).uid === sudoOwner.uid) {
          await chown(dest, sudoOwner.uid, sudoOwner.gid);
        }
        replaced.push(h.file);
        if (h.kind === "desktop") {
          // A Mac's ad-hoc signature is keyed to the file: the new one has no
          // grants (decision 8). Windows has none per binary: only the restart.
          err(
            say.info(
              "update.helper_replaced",
              deps.platform === "darwin"
                ? `${h.file} replaced: macOS asks again — switch Screen Recording and Accessibility on for ${h.file} (tentacle desktop setup), then restart tentacle daemon`
                : `${h.file} replaced: restart tentacle daemon to use it`,
            ),
          );
        }
      } catch (error) {
        if (temp) {
          await rm(temp, { force: true });
          staged.delete(temp);
        }
        skip(h, whyOf(error).why ?? String(error));
      }
    }
    if (plan.status === "update" || replaced.length > 0) {
      out(
        `updated: ${plan.self ? `tentacle ${deps.appVersion} → ${plan.self}` : `tentacle ${deps.appVersion} (unchanged)`}${plan.podTargets.length ? `; pod binaries ${plan.podTargets.join(", ")} → ${plan.podVersion}` : ""}${replaced.length ? `; helpers ${replaced.map((f) => `${f} → ${finalVersion}`).join(", ")}` : ""}\n`,
      );
    }
    return 0;
  } catch (error) {
    err(
      say.error("update.failed", { what: "Couldn't update", ...whyOf(error), exit: EXIT.failed }),
    );
    return EXIT.failed;
  } finally {
    for (const temp of staged) {
      await rm(temp, { force: true });
    }
  }
}
