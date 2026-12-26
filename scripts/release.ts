/**
 * `bun run release <version> [--dry-run]` (docs/RELEASING.md,
 * docs/feat/release-script.md, D7): bump every package.json (+ bun.lock),
 * assemble `CHANGELOG.md`'s new section from `changelog.d/` and delete the
 * fragments, commit `chore(release): v<version>` and create the annotated tag
 * `v<version>`. It NEVER pushes: it prints the two push commands. The rules are
 * in `changelog.ts` + `release-plan.ts`; this is the shell around them (git, the
 * gate, the writes).
 *
 * Order: arguments → clean tree on `main` → fetch, not behind origin → the
 * version (incl. tags on origin) → every new file text computed (and the
 * fragments validated, so no release starts with a bad fragment) → the gate
 * (`bun run check`) → writes + fragment deletion → commit → tag. Anything
 * refused before the writes leaves the repo exactly as it was.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { compareVersions } from "../packages/cli/src/update-plan.ts";
import {
  FRAGMENT_DIR,
  type Fragment,
  assemble,
  parseFragments,
  readFragmentDir,
} from "./changelog.ts";
import { measureRepo, withBadges } from "./coverage-badges.ts";
import {
  EXTENSION_MANIFEST_PATH,
  EXTENSION_STORE_PATH,
  ReleaseError,
  STORE_BUILDS_PATH,
  bumpBunLock,
  bumpPackageJson,
  droppedProtocolEntry,
  extensionStoreGate,
  parseExtensionStore,
  parseReleaseVersion,
  parseStoreBuilds,
  protocolWindowGate,
  readExtensionVersion,
  readProtocolVersion,
  readProtocolWindow,
  readStepNumbers,
  refuseUnreleasedEntries,
} from "./release-plan.ts";

const USAGE =
  "usage: bun run release <version> [--dry-run] [--drop-protocol <n>]   (e.g. bun run release 0.1.0)";

export interface ReleaseDeps {
  /** The repo root. */
  readonly root: string;
  /** The full gate (`bun run check`); resolves `true` when green. Injected in tests. */
  readonly gate: () => Promise<boolean>;
  /** Today's date as `YYYY-MM-DD` (the CHANGELOG heading). */
  readonly today: () => string;
  /**
   * Measure coverage + the passing-test count and render the README badges
   * (`measureRepo` in coverage-badges.ts: a second full run, with coverage).
   * Injected in tests.
   */
  readonly badges: () => Promise<{ readonly block: string; readonly summary: string }>;
  /**
   * The workspace `package.json` scan, and the separator its own matches carry:
   * `Bun.Glob` answers in the host's flavour (`packages\\cli\\package.json` on
   * Windows). Injected in tests, so a Windows-shaped result is testable
   * anywhere. The default is this platform's glob.
   */
  readonly glob?: {
    readonly sep: string;
    readonly scan: (pattern: string) => Iterable<string>;
  };
  readonly write: (text: string) => void;
}

function git(root: string, ...args: string[]): { code: number; out: string; err: string } {
  const proc = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode, out: proc.stdout.toString().trim(), err: proc.stderr.toString() };
}

function gitOk(root: string, ...args: string[]): string {
  const r = git(root, ...args);
  if (r.code !== 0) {
    throw new ReleaseError(`git ${args.join(" ")} failed: ${r.err.trim()}`);
  }
  return r.out;
}

const versionOf = (text: string): string | undefined =>
  /^ {2}"version": "([^"]*)"/m.exec(text)?.[1];

/** Run the release; returns the exit code. */
export async function runRelease(argv: readonly string[], deps: ReleaseDeps): Promise<number> {
  const write = deps.write;
  const dryRun = argv.includes("--dry-run");
  // The owner's override of the N-1 bounds (docs/feat/protocol-n-minus-1.md D10).
  const dropAt = argv.indexOf("--drop-protocol");
  const dropText = dropAt >= 0 ? argv[dropAt + 1] : undefined;
  if (dropAt >= 0 && (dropText === undefined || !/^\d+$/.test(dropText))) {
    write(`${USAGE}\n`);
    return 1;
  }
  const dropProtocol = dropText === undefined ? undefined : Number(dropText);
  const positional = argv.filter(
    (a, i) => a !== "--dry-run" && !(dropAt >= 0 && (i === dropAt || i === dropAt + 1)),
  );
  if (positional.length !== 1 || positional[0]?.startsWith("-")) {
    write(`${USAGE}\n`);
    return 1;
  }
  const root = deps.root;
  try {
    // 1) A clean tree, on main, not behind origin/main.
    const dirty = gitOk(root, "status", "--porcelain");
    if (dirty !== "") {
      throw new ReleaseError(`the working tree is not clean:\n${dirty}`);
    }
    const branch = gitOk(root, "rev-parse", "--abbrev-ref", "HEAD");
    if (branch !== "main") {
      throw new ReleaseError(`on branch ${branch}, not main: releases are cut from main`);
    }
    write("fetching origin (branches and tags)…\n");
    gitOk(root, "fetch", "--quiet", "--tags", "origin");
    const behind = Number(gitOk(root, "rev-list", "--count", "main..origin/main"));
    if (behind > 0) {
      throw new ReleaseError(
        `main is behind origin/main by ${behind} commit${behind === 1 ? "" : "s"}: git pull first`,
      );
    }

    // 2) The version: every package.json agrees on the current one.
    // An app (apps/*) is released with the rest only when it carries a version
    // (apps/relay does; apps/mobile, versioned by Expo, does not): bun.lock lists
    // a workspace version for exactly those.
    const glob = deps.glob ?? {
      sep,
      scan: (pattern: string) => new Bun.Glob(pattern).scanSync({ cwd: root }),
    };
    // Every scanned path in the repo's own `/` form: the lookups below
    // (`packages/cli/package.json`), the git pathspecs and `join(root, f)` all
    // take `/`, and on POSIX this map is the identity.
    const scan = (pattern: string) =>
      [...glob.scan(pattern)].map((f) => f.split(glob.sep).join("/")).sort();
    const apps = scan("apps/*/package.json").filter(
      (f) => versionOf(readFileSync(join(root, f), "utf8")) !== undefined,
    );
    const files = ["package.json", ...scan("packages/*/package.json"), ...apps];
    const texts = new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
    const current = versionOf(texts.get("packages/cli/package.json") ?? "");
    if (!current) {
      throw new ReleaseError("packages/cli/package.json has no version");
    }
    const stray = files.filter((f) => versionOf(texts.get(f) ?? "") !== current);
    if (stray.length > 0) {
      throw new ReleaseError(`versions out of sync with ${current}: ${stray.join(", ")}`);
    }
    const tags = gitOk(root, "tag", "-l").split("\n").filter(Boolean);
    const { version, tag } = parseReleaseVersion(positional[0] ?? "", current, tags);

    // N-1 (docs/feat/protocol-n-minus-1.md D10): never ship a daemon that drops
    // an app build still live or in review, or the last release's protocol.
    const window = readProtocolWindow(
      readFileSync(join(root, "packages/protocol/src/version.ts"), "utf8"),
    );
    const lastTag = tags
      .filter((t) => /^v\d/.test(t))
      .sort((a, b) => compareVersions(a.slice(1), b.slice(1)))
      .at(-1);
    const lastTagProtocol =
      lastTag === undefined
        ? undefined
        : readProtocolVersion(gitOk(root, "show", `${lastTag}:packages/protocol/src/version.ts`));
    const gate = protocolWindowGate({
      ...window,
      lastTagProtocol,
      builds: parseStoreBuilds(readFileSync(join(root, STORE_BUILDS_PATH), "utf8")),
      steps: readStepNumbers(
        readFileSync(join(root, "packages/protocol/src/compat/steps.ts"), "utf8"),
      ),
      ...(dropProtocol !== undefined ? { dropProtocol } : {}),
    });

    // The store copy of the extension must be the version being shipped (refuses),
    // and a copy still in review is said (warns).
    const extensionGate = extensionStoreGate({
      manifestVersion: readExtensionVersion(
        readFileSync(join(root, EXTENSION_MANIFEST_PATH), "utf8"),
      ),
      store: parseExtensionStore(readFileSync(join(root, EXTENSION_STORE_PATH), "utf8")),
    });
    for (const w of extensionGate.warnings) write(w);

    // 3) Every new file text, computed before anything is written.
    const date = deps.today();
    const planned = new Map<string, string>();
    for (const f of files) {
      planned.set(f, bumpPackageJson(texts.get(f) ?? "", version));
    }
    const lock = readFileSync(join(root, "bun.lock"), "utf8");
    planned.set("bun.lock", bumpBunLock(lock, current, version, files.length - 1));
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    // readFragmentDir, not a `*.md` glob: an entry the scan skips is never parsed,
    // so a misnamed fragment is neither in the notes nor refused (F1).
    const fragmentFiles = readFragmentDir(root);
    if (fragmentFiles.length === 0) {
      throw new ReleaseError(
        `${FRAGMENT_DIR}/ has no fragments; a release needs at least one user-visible entry (AGENTS §10)`,
      );
    }
    const fragments: Fragment[] = [
      ...parseFragments(fragmentFiles),
      // The owner's drop is recorded where people read it (D10), never silently.
      ...(gate.dropped !== undefined
        ? [
            {
              path: "(release --drop-protocol)",
              slug: `drop-protocol-${gate.dropped}`,
              category: "removed" as const,
              body: droppedProtocolEntry(gate.dropped),
            },
          ]
        : []),
    ];
    refuseUnreleasedEntries(changelog);
    planned.set("CHANGELOG.md", assemble(changelog, version, date, fragments));
    const readme = readFileSync(join(root, "README.md"), "utf8");
    withBadges(readme, ""); // its badge markers, checked before anything runs

    // 4) The gate.
    write("running the gate (bun run check)…\n");
    if (!(await deps.gate())) {
      throw new ReleaseError("the gate failed (bun run check): fix it, then release");
    }
    // The gate must not have changed the tree (a formatter, a generated file):
    // the release commit would silently miss or include it.
    const after = gitOk(root, "status", "--porcelain");
    if (after !== "") {
      throw new ReleaseError(`the working tree changed while the gate ran:\n${after}`);
    }

    // 4b) The README badges, measured on the tree being released.
    write("measuring coverage for the README badges…\n");
    let badges: { readonly block: string; readonly summary: string };
    try {
      badges = await deps.badges();
    } catch (error) {
      throw new ReleaseError(
        `the badges could not be measured: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    planned.set("README.md", withBadges(readme, badges.block));

    const message = `chore(release): ${tag}\n`;
    const summary = [
      ...files.map((f) => `  ${f}: ${current} → ${version}`),
      `  bun.lock: ${files.length - 1} workspace versions ${current} → ${version}`,
      `  README.md: badges → ${badges.summary}`,
      `  CHANGELOG.md: ${fragments.length} fragment${fragments.length === 1 ? "" : "s"} → [${version}] - ${date} ([Unreleased] stays empty)`,
      `  ${FRAGMENT_DIR}/: ${fragments.length} fragment${fragments.length === 1 ? "" : "s"} deleted`,
      `  commit: chore(release): ${tag}`,
      `  tag: ${tag} (annotated)`,
    ].join("\n");
    if (dryRun) {
      // The human preview that replaces reading [Unreleased] on main: the exact
      // section the release would add, built by the same pure function.
      const preview = assemble(changelog, version, date, fragments);
      const from = preview.indexOf(`## [${version}]`);
      const to = preview.slice(from).search(/\n## \[/);
      const section = to < 0 ? preview.slice(from) : preview.slice(from, from + to);
      write(
        `dry run: all checks passed; nothing written. Planned:\n${summary}\n\nThe section it would add:\n\n${section}\n`,
      );
      return 0;
    }

    // 5) Write, commit, tag. A failed commit restores the originals — including
    // the fragments, whose DELETION is not a write and so needs its own restore.
    const originals = new Map([
      ...texts,
      ["bun.lock", lock],
      ["CHANGELOG.md", changelog],
      ["README.md", readme],
    ]);
    for (const [f, text] of planned) {
      writeFileSync(join(root, f), text);
    }
    const deleted = fragmentFiles.map((f) => f.path);
    for (const path of deleted) {
      rmSync(join(root, path), { force: true });
    }
    // The tag CI checks (build.yml) is `v` + packages/cli/package.json version.
    const written = versionOf(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
    if (`v${written}` !== tag) {
      throw new ReleaseError(
        `internal: packages/cli/package.json reads ${written}, not ${version}`,
      );
    }
    /**
     * Stage the fragments' deletion (they are not in `planned`, which holds
     * writes only) and confirm the index really records each one — a `git add`
     * that silently staged nothing would leave the release commit adding an
     * entry it also wrote into CHANGELOG.md.
     */
    const stageDeletions = (): { code: number; out: string; err: string } => {
      const staged = git(root, "add", "-A", "--", FRAGMENT_DIR);
      if (staged.code !== 0) {
        return staged;
      }
      const index = git(root, "diff", "--cached", "--name-status", "--", FRAGMENT_DIR).out;
      const missing = deleted.filter((path) => !index.split("\n").includes(`D\t${path}`));
      return missing.length === 0
        ? staged
        : { code: 1, err: `the deletion of ${missing.join(", ")} was not staged`, out: "" };
    };
    const commit = (() => {
      const add = git(root, "add", "--", ...planned.keys());
      if (add.code !== 0) {
        return add;
      }
      // A fragment still staged (not committed away) would leave the release
      // commit adding an entry it also wrote into CHANGELOG.md: twice.
      const st = stageDeletions();
      return st.code === 0 ? git(root, "commit", "--quiet", "-m", message) : st;
    })();
    if (commit.code !== 0) {
      for (const [f, text] of originals) {
        writeFileSync(join(root, f), text);
      }
      for (const { path, text } of fragmentFiles) {
        writeFileSync(join(root, path), text);
      }
      git(root, "reset", "--quiet", "--", ...planned.keys(), FRAGMENT_DIR);
      throw new ReleaseError(`the commit failed, files restored: ${commit.err.trim()}`);
    }
    const tagged = git(root, "tag", "-a", tag, "-m", `tentacle ${tag}`);
    if (tagged.code !== 0) {
      const sha = gitOk(root, "rev-parse", "HEAD");
      throw new ReleaseError(
        `committed ${sha}, tag failed: run git tag -a ${tag} -m 'tentacle ${tag}' — or undo with git reset --hard HEAD~1\n${tagged.err.trim()}`,
      );
    }

    write(
      `released ${tag} locally:\n${summary}\n\nNothing was pushed. To publish:\n  git push origin main && git push origin ${tag}\n\nCI (.github/workflows/build.yml) then builds the four binaries and the macOS voice helper, checks that ${tag} matches packages/cli/package.json, and publishes the GitHub release with SHA256SUMS${version.includes("-") ? " (as a pre-release: the version has a pre-release suffix)" : ' (it becomes "latest", which `tentacle update` installs)'}.\n`,
    );
    return 0;
  } catch (error) {
    write(`release: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function localDate(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const code = await runRelease(process.argv.slice(2), {
    root,
    gate: async () => {
      const proc = Bun.spawn(["bun", "run", "check"], {
        cwd: root,
        stdout: "inherit",
        stderr: "inherit",
      });
      return (await proc.exited) === 0;
    },
    today: () => localDate(),
    badges: () => measureRepo(root),
    write: (text) => process.stdout.write(text),
  });
  process.exit(code);
}
