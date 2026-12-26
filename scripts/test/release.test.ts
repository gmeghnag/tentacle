import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import {
  EXTENSION_MANIFEST_PATH,
  EXTENSION_STORE_PATH,
  type ProtocolWindowInput,
  ReleaseError,
  STORE_BUILDS_PATH,
  type StoreBuild,
  bumpBunLock,
  bumpPackageJson,
  extensionStoreGate,
  parseExtensionStore,
  parseReleaseVersion,
  parseStoreBuilds,
  protocolWindowGate,
  readProtocolWindow,
  readStepNumbers,
  refuseUnreleasedEntries,
} from "../release-plan.ts";
import { type ReleaseDeps, runRelease } from "../release.ts";

// The hooks and the runRelease cases spawn many real git processes: under a
// loaded parallel gate they outlast Bun's 5 s default, and a killed `git push`
// surfaces as an error with empty stderr.
setDefaultTimeout(30_000);

describe("parseReleaseVersion", () => {
  const ok = (v: string) => parseReleaseVersion(v, "0.1.0-beta.1", ["v0.1.0-beta.1"]);
  test("accepts a strict semver above current and ≥ 0.1.0", () => {
    expect(ok("0.1.0")).toEqual({ version: "0.1.0", tag: "v0.1.0" });
    expect(ok("0.2.0-rc.1")).toEqual({ version: "0.2.0-rc.1", tag: "v0.2.0-rc.1" });
    expect(ok("1.0.0+build.5")).toEqual({ version: "1.0.0+build.5", tag: "v1.0.0+build.5" });
  });
  for (const [input, message] of [
    ["v0.1.0", /without the "v"/],
    ["0.1", /not a semver/],
    ["01.2.3", /not a semver/],
    ["0.1.0-", /not a semver/],
    ["latest", /not a semver/],
    ["0.0.9", /0\.1\.0 or later/],
    ["0.1.0-beta.1", /0\.1\.0 or later/],
    ["0.1.0-alpha", /0\.1\.0 or later/],
  ] as const) {
    test(`refuses ${JSON.stringify(input)}`, () => {
      expect(() => ok(input)).toThrow(message);
      expect(() => ok(input)).toThrow(ReleaseError);
    });
  }
  test("refuses a version not above the current one", () => {
    expect(() => parseReleaseVersion("0.2.0", "0.2.0", [])).toThrow(
      /0\.2\.0 must be greater than the current 0\.2\.0/,
    );
    expect(() => parseReleaseVersion("0.2.0-rc.1", "0.2.0", [])).toThrow(/must be greater/);
  });

  test("refuses an existing tag", () => {
    expect(() => parseReleaseVersion("0.2.0", "0.1.0", ["v0.1.0", "v0.2.0"])).toThrow(
      /tag v0\.2\.0 already exists/,
    );
  });
});

describe("file rewrites", () => {
  test("bumpPackageJson changes only the top-level version value", () => {
    const text =
      '{\n  "name": "@x/a",\n  "version": "0.1.0-beta.1",\n  "dependencies": {\n    "y": "workspace:*",\n    "version": "1.0.0"\n  }\n}\n';
    expect(bumpPackageJson(text, "0.1.0")).toBe(text.replace('"0.1.0-beta.1"', '"0.1.0"'));
    expect(() => bumpPackageJson('{\n  "name": "x"\n}\n', "0.1.0")).toThrow(/no top-level/);
  });

  test("bumpBunLock bumps only workspace versions and checks the count", () => {
    const lock = `{
  "workspaces": {
    "": {
      "name": "root",
    },
    "packages/a": {
      "name": "@x/a",
      "version": "0.1.0-beta.1",
    },
    "packages/b": {
      "name": "@x/b",
      "version": "0.1.0-beta.1",
    },
  },
  "packages": {
    "dep": ["dep@1.0.0", "", { "version": "0.1.0-beta.1" }],
  }
}
`;
    const out = bumpBunLock(lock, "0.1.0-beta.1", "0.1.0", 2);
    expect(out.split('"version": "0.1.0",').length - 1).toBe(2);
    expect(out).toContain('{ "version": "0.1.0-beta.1" }'); // outside workspaces: untouched
    expect(() => bumpBunLock(lock, "0.1.0-beta.1", "0.1.0", 3)).toThrow(/expected 3/);
  });

  const changelog = (unreleased: string, links = "") =>
    `# Changelog\n\nIntro.\n\n## [Unreleased]\n${unreleased}\n## [0.1.0-beta.1] - 2026-10-21\n\nFirst.\n${links}`;

  // The release no longer dates [Unreleased]: `assemble` builds the section from
  // changelog.d/ (changelog.test.ts). What stays here is the refusal that keeps a
  // hand-written entry out of the tree — the second way in, now closed.
  test("refuseUnreleasedEntries refuses entries and accepts an empty [Unreleased]", () => {
    expect(() => refuseUnreleasedEntries(changelog("\n### Added\n\n- A thing.\n"))).toThrow(
      /\[Unreleased\] has entries; they belong in changelog\.d\/<slug>\.<category>\.md/,
    );
    expect(() => refuseUnreleasedEntries(changelog("\n\n"))).not.toThrow();
    expect(() =>
      refuseUnreleasedEntries(changelog("\n\n", "\n[Unreleased]: https://x/y\n")),
    ).not.toThrow();
  });

  test("refuseUnreleasedEntries refuses a missing [Unreleased]", () => {
    expect(() => refuseUnreleasedEntries("# Changelog\n\n## [0.1.0] - x\n")).toThrow(
      /no "## \[Unreleased\]"/,
    );
  });
});

// ---- runRelease against a real temp git repo (bare origin, fake gate) ----

const PKG = (name: string, version: string) =>
  `{\n  "name": "${name}",\n  "version": "${version}",\n  "private": true,\n  "license": "MIT"\n}\n`;
const LOCK = (version: string) =>
  `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "root",\n    },\n    "apps/r": {\n      "name": "@x/r",\n      "version": "${version}",\n    },\n    "packages/a": {\n      "name": "@x/a",\n      "version": "${version}",\n    },\n    "packages/cli": {\n      "name": "@x/cli",\n      "version": "${version}",\n    },\n  },\n  "packages": {}\n}\n`;
const APP_NO_VERSION = `{\n  "name": "@x/m",\n  "private": true\n}\n`;
const CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n## [0.1.0-beta.1] - 2026-10-21\n\nFirst.\n";
/** The fragment the fixture repo ships: an empty [Unreleased] means the entry lives here. */
const FRAGMENT = "- Everything.\n";

let base: string;
let repo: string;
let out: string[];
const VERSION_TS = (current: number, min: number) =>
  `export const PROTOCOL_VERSION = ${current} as const;\nexport const MIN_PROTOCOL_VERSION = ${min} as const;\n`;
// v0.16.0's version.ts, reduced: a doc comment, history lines, the one constant.
const TAG_VERSION_TS = (current: number) =>
  `/** The wire protocol version. */\n// ${current}: the decision guard\nexport const PROTOCOL_VERSION = ${current} as const;\n`;
const STEPS_TS = (ns: number[]) =>
  `export const STEPS = {\n// <protocol:bump steps>\n${ns.map((n) => `  ${n}: step${n},\n`).join("")}// </protocol:bump steps>\n};\n`;
const SEED_BUILDS: StoreBuild[] = [
  { build: 21, protocol: 43, state: "removed", date: "2026-12-18" },
  { build: 22, protocol: 44, state: "in_review", date: "2026-12-23" },
];
let gateRuns: number;
let badgeRuns: number;
const README = "# x\n<!-- quality-badges:start -->\nOLD\n<!-- quality-badges:end -->\n";

/** The extension's manifest version + its store record, as files of the temp repo. */
function setExtension(manifestVersion: string, store: unknown): void {
  mkdirSync(join(repo, "apps/browser-extension"), { recursive: true });
  writeFileSync(
    join(repo, EXTENSION_MANIFEST_PATH),
    JSON.stringify({ name: "x", version: manifestVersion }),
  );
  writeFileSync(join(repo, EXTENSION_STORE_PATH), JSON.stringify(store));
}

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "tentacle-release-"));
  const origin = join(base, "origin.git");
  repo = join(base, "repo");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", repo);
  for (const [k, v] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ]) {
    git(repo, "config", k as string, v as string);
  }
  mkdirSync(join(repo, "packages/a"), { recursive: true });
  mkdirSync(join(repo, "packages/cli"), { recursive: true });
  mkdirSync(join(repo, "stubs/s"), { recursive: true });
  mkdirSync(join(repo, "apps/r"), { recursive: true }); // a versioned app (like apps/relay): bumped
  mkdirSync(join(repo, "apps/m"), { recursive: true }); // an unversioned app (like apps/mobile): untouched
  writeFileSync(join(repo, "package.json"), PKG("root", "0.1.0-beta.1"));
  writeFileSync(join(repo, "packages/a/package.json"), PKG("@x/a", "0.1.0-beta.1"));
  writeFileSync(join(repo, "packages/cli/package.json"), PKG("@x/cli", "0.1.0-beta.1"));
  writeFileSync(join(repo, "stubs/s/package.json"), PKG("stub", "0.0.0"));
  writeFileSync(join(repo, "apps/r/package.json"), PKG("@x/r", "0.1.0-beta.1"));
  writeFileSync(join(repo, "apps/m/package.json"), APP_NO_VERSION);
  writeFileSync(join(repo, "bun.lock"), LOCK("0.1.0-beta.1"));
  writeFileSync(join(repo, "CHANGELOG.md"), CHANGELOG);
  writeFileSync(join(repo, "README.md"), README);
  mkdirSync(join(repo, "changelog.d"), { recursive: true });
  writeFileSync(join(repo, "changelog.d/everything.added.md"), FRAGMENT);
  // The last tag's version.ts is shaped like v0.16.0's: PROTOCOL_VERSION only,
  // no MIN_PROTOCOL_VERSION (the N-1 window did not exist yet).
  mkdirSync(join(repo, "packages/protocol/src/compat"), { recursive: true });
  mkdirSync(join(repo, "apps/mobile"), { recursive: true });
  writeFileSync(join(repo, "packages/protocol/src/version.ts"), TAG_VERSION_TS(44));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "tag", "-a", "v0.1.0-beta.1", "-m", "beta");
  // After the tag: the N-1 window the release gate reads (docs/feat/protocol-n-minus-1.md D10).
  writeFileSync(join(repo, "packages/protocol/src/version.ts"), VERSION_TS(45, 44));
  writeFileSync(join(repo, "packages/protocol/src/compat/steps.ts"), STEPS_TS([45]));
  writeFileSync(join(repo, STORE_BUILDS_PATH), JSON.stringify(SEED_BUILDS));
  setExtension("0.6.0", { version: "0.6.0", state: "live", date: "2026-12-26" });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "n-1 window");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main", "--tags");
  out = [];
  gateRuns = 0;
  badgeRuns = 0;
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const deps = (extra: Partial<ReleaseDeps> = {}): ReleaseDeps => ({
  root: repo,
  gate: async () => {
    gateRuns += 1;
    return true;
  },
  today: () => "2026-10-22",
  badges: async () => {
    badgeRuns += 1;
    return { block: "BADGES", summary: "coverage 88% (88/100 lines), 7 tests passing" };
  },
  write: (t) => out.push(t),
  ...extra,
});
const read = (p: string) => {
  try {
    return readFileSync(join(repo, p), "utf8");
  } catch {
    return "<absent>"; // a case may delete the fragment; the snapshot still compares
  }
};
const snapshot = () =>
  [
    "package.json",
    "packages/a/package.json",
    "packages/cli/package.json",
    "bun.lock",
    "CHANGELOG.md",
    "README.md",
    "changelog.d/everything.added.md",
  ]
    .map(read)
    .join("\0");
const head = () => git(repo, "rev-parse", "HEAD");

describe("runRelease", () => {
  test("happy path: every package.json + bun.lock + CHANGELOG, one commit, an annotated tag; never pushes", async () => {
    const before = head();
    expect(await runRelease(["0.1.0"], deps())).toBe(0);
    for (const [p, name] of [
      ["package.json", "root"],
      ["packages/a/package.json", "@x/a"],
      ["packages/cli/package.json", "@x/cli"],
      ["apps/r/package.json", "@x/r"],
    ] as const) {
      expect(read(p)).toBe(PKG(name, "0.1.0")); // formatting intact
    }
    expect(read("apps/m/package.json")).toBe(APP_NO_VERSION);
    expect(read("stubs/s/package.json")).toBe(PKG("stub", "0.0.0"));
    expect(read("bun.lock")).toBe(LOCK("0.1.0"));
    expect(read("CHANGELOG.md")).toBe(
      "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-10-22\n\n### Added\n\n- Everything.\n\n## [0.1.0-beta.1] - 2026-10-21\n\nFirst.\n",
    );
    // The fragment is consumed by the release: gone from disk and from the commit.
    expect(existsSync(join(repo, "changelog.d/everything.added.md"))).toBe(false);
    expect(git(repo, "ls-tree", "-r", "HEAD", "--name-only")).not.toContain("changelog.d/");
    expect(git(repo, "rev-list", "--count", `${before}..HEAD`)).toBe("1");
    expect(git(repo, "log", "-1", "--format=%s")).toBe("chore(release): v0.1.0");
    expect(git(repo, "log", "-1", "--format=%B")).toBe("chore(release): v0.1.0"); // no trailer
    expect(git(repo, "cat-file", "-t", "v0.1.0")).toBe("tag"); // annotated
    expect(git(repo, "rev-parse", "v0.1.0^{commit}")).toBe(head());
    expect(git(repo, "status", "--porcelain")).toBe("");
    // Not pushed: origin has neither the commit nor the tag.
    expect(git(repo, "ls-remote", "--tags", "origin", "v0.1.0")).toBe("");
    expect(git(repo, "rev-parse", "origin/main")).toBe(before);
    expect(out.join("")).toContain("git push origin main && git push origin v0.1.0");
    expect(gateRuns).toBe(1);
    // The badges, measured once after the gate, are in the release commit.
    expect(badgeRuns).toBe(1);
    expect(read("README.md")).toBe(
      "# x\n<!-- quality-badges:start -->\nBADGES\n<!-- quality-badges:end -->\n",
    );
    expect(git(repo, "show", "HEAD:README.md")).toContain("BADGES");
  });

  // docs/fix/windows-paths-2: `Bun.Glob` answers in the host's own flavour, so a
  // Windows host's matches are `packages\\cli\\package.json` — which the repo
  // lookups (`packages/cli/package.json`, the git pathspecs, `join(root, f)`)
  // do not find. The injected glob reproduces that shape on any host.
  for (const [label, flavour] of [
    ["posix", posix],
    ["win32", win32],
  ] as const) {
    test(`${label} glue: a glob's own separators find the packages`, async () => {
      const matches: Record<string, string[][]> = {
        "packages/*/package.json": [
          ["packages", "a", "package.json"],
          ["packages", "cli", "package.json"],
        ],
        "apps/*/package.json": [
          ["apps", "r", "package.json"],
          ["apps", "m", "package.json"],
        ],
      };
      const glob = {
        sep: flavour.sep,
        scan: (pattern: string) => (matches[pattern] ?? []).map((parts) => flavour.join(...parts)),
      };
      expect(await runRelease(["0.1.0"], deps({ glob }))).toBe(0);
      expect(read("packages/a/package.json")).toBe(PKG("@x/a", "0.1.0"));
      expect(read("packages/cli/package.json")).toBe(PKG("@x/cli", "0.1.0"));
      expect(read("apps/r/package.json")).toBe(PKG("@x/r", "0.1.0"));
      expect(read("apps/m/package.json")).toBe(APP_NO_VERSION);
      expect(read("bun.lock")).toBe(LOCK("0.1.0"));
      expect(git(repo, "status", "--porcelain")).toBe("");
      // What the release reports is in the repo's own form, whatever the glob said.
      expect(out.join("")).toContain("packages/cli/package.json: 0.1.0-beta.1 → 0.1.0");
      expect(out.join("")).not.toContain("packages\\cli");
    });
  }

  test("a failed badge measurement refuses the release and writes nothing", async () => {
    const before = snapshot();
    const h = head();
    const code = await runRelease(
      ["0.1.0"],
      deps({
        badges: async () => {
          throw new Error("1 test failed: fix the suite first");
        },
      }),
    );
    expect(code).toBe(1);
    expect(out.join("")).toContain("the badges could not be measured: 1 test failed");
    expect(snapshot()).toBe(before);
    expect(head()).toBe(h);
    expect(git(repo, "tag", "-l", "v0.1.0")).toBe("");
  });

  test("a README without the badge markers is refused before the gate runs", async () => {
    writeFileSync(join(repo, "README.md"), "# no markers\n");
    git(repo, "commit", "-q", "-am", "drop markers");
    git(repo, "push", "-q", "origin", "main");
    const before = snapshot();
    expect(await runRelease(["0.1.0"], deps())).toBe(1);
    expect(out.join("")).toMatch(/quality-badges:start/);
    expect(gateRuns).toBe(0);
    expect(badgeRuns).toBe(0);
    expect(snapshot()).toBe(before);
  });

  const refused = async (argv: string[], message: RegExp, extra: Partial<ReleaseDeps> = {}) => {
    const before = snapshot();
    const commit = head();
    expect(await runRelease(argv, deps(extra))).toBe(1);
    expect(out.join("")).toMatch(message);
    expect(snapshot()).toBe(before);
    expect(head()).toBe(commit);
    expect(git(repo, "tag", "-l", "v0.*")).toBe("v0.1.0-beta.1");
  };

  for (const [v, message] of [
    ["0.1", /not a semver/],
    ["v0.1.0", /without the "v"/],
    ["0.0.9", /0\.1\.0 or later/],
    ["0.1.0-beta.1", /0\.1\.0 or later/],
  ] as const) {
    test(`a bad version (${v}) is refused before the gate, nothing written`, async () => {
      await refused([v], message);
      expect(gateRuns).toBe(0);
    });
  }

  test("an existing tag is refused", async () => {
    git(repo, "tag", "-a", "v0.2.0", "-m", "x");
    git(repo, "push", "-q", "origin", "v0.2.0");
    git(repo, "tag", "-d", "v0.2.0"); // only on origin: the fetch must see it
    const before = snapshot();
    expect(await runRelease(["0.2.0"], deps())).toBe(1);
    expect(out.join("")).toMatch(/tag v0\.2\.0 already exists/);
    expect(snapshot()).toBe(before);
  });

  test("a dirty tree is refused", async () => {
    writeFileSync(join(repo, "untracked.txt"), "x");
    await refused(["0.1.0"], /working tree is not clean/);
  });

  test("a branch other than main is refused", async () => {
    git(repo, "checkout", "-q", "-b", "feat/x");
    await refused(["0.1.0"], /on branch feat\/x, not main/);
  });

  test("main behind origin/main is refused (after a fetch)", async () => {
    const other = join(base, "other");
    git(base, "clone", "-q", join(base, "origin.git"), other);
    git(other, "config", "user.name", "T");
    git(other, "config", "user.email", "t@example.com");
    git(other, "config", "commit.gpgsign", "false");
    writeFileSync(join(other, "x.txt"), "x");
    git(other, "add", "x.txt");
    git(other, "commit", "-q", "-m", "ahead");
    git(other, "push", "-q", "origin", "main");
    await refused(["0.1.0"], /main is behind origin\/main by 1 commit/);
    expect(out.join("")).toContain("fetching origin");
  });

  test("no fragments is refused before the gate", async () => {
    rmSync(join(repo, "changelog.d"), { recursive: true, force: true });
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "no fragments");
    git(repo, "push", "-q", "origin", "main");
    await refused(["0.1.0"], /changelog\.d\/ has no fragments; a release needs at least one/);
    expect(gateRuns).toBe(0);
  });

  test("a hand-written entry under [Unreleased] is refused before the gate", async () => {
    writeFileSync(
      join(repo, "CHANGELOG.md"),
      "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Written by hand.\n\n## [0.1.0-beta.1] - 2026-10-21\n\nFirst.\n",
    );
    git(repo, "commit", "-q", "-am", "hand-written unreleased");
    git(repo, "push", "-q", "origin", "main");
    await refused(["0.1.0"], /\[Unreleased\] has entries; they belong in changelog\.d\//);
    expect(gateRuns).toBe(0);
  });

  test("a malformed fragment is refused before the gate", async () => {
    writeFileSync(join(repo, "changelog.d/Bad_Slug.md"), "- A thing.\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "bad fragment");
    git(repo, "push", "-q", "origin", "main");
    await refused(["0.1.0"], /Bad_Slug\.md: a fragment is named <slug>\.<category>\.md/);
    expect(gateRuns).toBe(0);
  });

  // F1: the scan must see EVERY entry in changelog.d/, not just `*.md` files. A
  // name the scan skips is never parsed, so it is neither in the release notes
  // nor deleted by the release: silently lost, and green.
  for (const [label, path, message] of [
    [
      "with no .md extension",
      "changelog.d/lost-task.added",
      /changelog\.d\/lost-task\.added: a fragment is named <slug>\.<category>\.md/,
    ],
    [
      "in a subdirectory",
      "changelog.d/sub/nested-task.fixed.md",
      /changelog\.d\/sub: changelog\.d\/ holds fragment files only, no subdirectories/,
    ],
    [
      "a dotfile (a stray .DS_Store is not a fragment)",
      "changelog.d/.DS_Store",
      /changelog\.d\/\.DS_Store: a fragment is named <slug>\.<category>\.md/,
    ],
  ] as const) {
    test(`a fragment ${label} is refused before the gate`, async () => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), "- A thing.\n");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "misnamed fragment");
      git(repo, "push", "-q", "origin", "main");
      await refused(["0.1.0"], message);
      expect(gateRuns).toBe(0);
    });
  }

  test("a red gate aborts with nothing written", async () => {
    await refused(["0.1.0"], /gate failed/, {
      gate: async () => {
        gateRuns += 1;
        return false;
      },
    });
    expect(gateRuns).toBe(1);
  });

  test("--dry-run runs every check (gate included) and writes nothing", async () => {
    const before = snapshot();
    const commit = head();
    expect(await runRelease(["0.1.0", "--dry-run"], deps())).toBe(0);
    expect(gateRuns).toBe(1);
    expect(snapshot()).toBe(before);
    expect(head()).toBe(commit);
    expect(git(repo, "tag", "-l", "v0.1.0")).toBe("");
    const text = out.join("");
    expect(text).toContain("dry run");
    expect(text).toContain("packages/cli/package.json: 0.1.0-beta.1 → 0.1.0");
    expect(text).toContain(
      "CHANGELOG.md: 1 fragment → [0.1.0] - 2026-10-22 ([Unreleased] stays empty)",
    );
    expect(text).toContain("changelog.d/: 1 fragment deleted");
    expect(text).toContain(
      "The section it would add:\n\n## [0.1.0] - 2026-10-22\n\n### Added\n\n- Everything.",
    );
    // The preview is a preview: the fragment is still there, unread only.
    expect(read("changelog.d/everything.added.md")).toBe(FRAGMENT);
    expect(text).toContain("chore(release): v0.1.0");
  });

  test("a failing commit restores every file and creates no tag", async () => {
    const hook = join(repo, ".git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await refused(["0.1.0"], /commit failed/);
    expect(existsSync(hook)).toBe(true);
  });

  test("a tree changed by the gate is refused before anything is written", async () => {
    await refused(["0.1.0"], /the working tree changed while the gate ran/, {
      gate: async () => {
        writeFileSync(join(repo, "gate-artifact.txt"), "x");
        return true;
      },
    });
  });

  test("a tag that fails after the commit says how to finish or undo", async () => {
    // A stale ref lock makes `git tag` fail; the commit itself succeeds.
    mkdirSync(join(repo, ".git/refs/tags"), { recursive: true });
    writeFileSync(join(repo, ".git/refs/tags/v0.1.0.lock"), "");
    const before = head();
    expect(await runRelease(["0.1.0"], deps())).toBe(1);
    const sha = head();
    expect(sha).not.toBe(before); // committed
    expect(git(repo, "tag", "-l", "v0.1.0")).toBe("");
    expect(out.join("")).toContain(
      `committed ${sha}, tag failed: run git tag -a v0.1.0 -m 'tentacle v0.1.0' — or undo with git reset --hard HEAD~1`,
    );
  });

  test("usage errors", async () => {
    expect(await runRelease([], deps())).toBe(1);
    expect(await runRelease(["0.1.0", "--push"], deps())).toBe(1);
    expect(out.join("")).toContain("usage: bun run release <version> [--dry-run]");
  });

  test("N-1: a MIN above a served app build refuses the release before anything is written", async () => {
    writeFileSync(join(repo, "packages/protocol/src/version.ts"), VERSION_TS(46, 45));
    writeFileSync(join(repo, "packages/protocol/src/compat/steps.ts"), STEPS_TS([46]));
    git(repo, "commit", "-q", "-am", "min 45");
    git(repo, "push", "-q", "origin", "main");
    const before = snapshot();
    const h = head();
    expect(await runRelease(["0.1.0"], deps())).toBe(1);
    expect(out.join("")).toContain("would drop app build 22 (in_review, protocol 44)");
    expect(gateRuns).toBe(0);
    expect(snapshot()).toBe(before);
    expect(head()).toBe(h);
  });

  test("N-1: --drop-protocol passes and records a removed changelog entry; no extra file is staged", async () => {
    writeFileSync(join(repo, "packages/protocol/src/version.ts"), VERSION_TS(46, 45));
    writeFileSync(join(repo, "packages/protocol/src/compat/steps.ts"), STEPS_TS([46]));
    git(repo, "commit", "-q", "-am", "min 45");
    git(repo, "push", "-q", "origin", "main");
    expect(await runRelease(["0.1.0", "--drop-protocol", "44"], deps())).toBe(0);
    const changelog = read("CHANGELOG.md");
    expect(changelog).toContain("### Removed");
    expect(changelog).toContain("no longer serves protocol 44 or older");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(await runRelease(["0.2.0", "--drop-protocol"], deps())).toBe(1);
    expect(out.join("")).toContain("--drop-protocol <n>");
  });
});

describe("N-1 release gate (T9)", () => {
  const input = (over: Partial<ProtocolWindowInput> = {}): ProtocolWindowInput => ({
    min: 44,
    current: 45,
    lastTagProtocol: 44,
    builds: SEED_BUILDS,
    steps: [45],
    ...over,
  });
  const refuses = (over: Partial<ProtocolWindowInput>, words: string) =>
    expect(() => protocolWindowGate(input(over))).toThrow(words);

  test("the seed registry passes MIN 44 and refuses MIN 45 (build 22 is in review)", () => {
    expect(protocolWindowGate(input())).toEqual({});
    refuses({ min: 45, current: 46, lastTagProtocol: 45, steps: [46] }, "would drop app build 22");
  });

  test("round-2 example: build 22 live at 44, last tag 45, MIN 45 → the registry bound refuses", () => {
    const builds: StoreBuild[] = [{ build: 22, protocol: 44, state: "live", date: "2026-12-23" }];
    refuses(
      { min: 45, current: 46, lastTagProtocol: 45, steps: [46], builds },
      "would drop app build 22",
    );
  });

  test("build 22 marked removed lets MIN 45 pass", () => {
    const builds: StoreBuild[] = [
      { build: 22, protocol: 44, state: "removed", date: "2026-12-23" },
      { build: 23, protocol: 46, state: "in_review", date: "2027-01-05" },
    ];
    expect(
      protocolWindowGate(input({ min: 45, current: 46, lastTagProtocol: 45, steps: [46], builds })),
    ).toEqual({});
  });

  test("a MIN above the last tag refuses even when the registry allows it", () => {
    const builds: StoreBuild[] = [{ build: 23, protocol: 46, state: "live", date: "2027-01-05" }];
    refuses(
      { min: 45, current: 46, lastTagProtocol: 44, steps: [46], builds },
      "above the last release's protocol 44",
    );
  });

  test("an empty non-removed set refuses; an unknown state or field refuses at parse", () => {
    refuses(
      { builds: [{ build: 21, protocol: 43, state: "removed", date: "2026-12-18" }] },
      "no build is live or in review",
    );
    expect(() =>
      parseStoreBuilds('[{"build":22,"protocol":44,"state":"superseded","date":"2026-12-23"}]'),
    ).toThrow("state must be one of");
    expect(() =>
      parseStoreBuilds('[{"build":22,"protocol":44,"state":"live","date":"2026-12-23","x":1}]'),
    ).toThrow("unknown field x");
    expect(() => parseStoreBuilds("{}")).toThrow("expected an array");
  });

  test("--drop-protocol passes both bounds, only for protocols up to n", () => {
    const over = { min: 45, current: 46, lastTagProtocol: 44, steps: [46] };
    expect(protocolWindowGate(input({ ...over, dropProtocol: 44 }))).toEqual({ dropped: 44 });
    refuses({ ...over, dropProtocol: 43 }, "would drop app build 22");
  });

  test("the steps registry must cover (MIN, N] and hold nothing at or below MIN", () => {
    refuses({ steps: [] }, "no step into 45");
    refuses({ min: 43, steps: [45] }, "no step into 44");
    refuses({ steps: [44, 45] }, "prune them");
  });

  test("the committed registry, version.ts and steps.ts pass the gate as they are", () => {
    const repoRoot = join(import.meta.dir, "../..");
    const text = (p: string) => readFileSync(join(repoRoot, p), "utf8");
    const window = readProtocolWindow(text("packages/protocol/src/version.ts"));
    const builds = parseStoreBuilds(text(STORE_BUILDS_PATH));
    const steps = readStepNumbers(text("packages/protocol/src/compat/steps.ts"));
    expect(steps.length).toBeGreaterThan(0);
    expect(protocolWindowGate({ ...window, lastTagProtocol: window.min, builds, steps })).toEqual(
      {},
    );
  });
});

describe("the Chrome Web Store copy of the extension (docs/fix/browser-setup-output.md)", () => {
  const rec = (version: string, state: "review" | "live" = "live") => ({
    version,
    state,
    date: "2026-12-26",
  });
  const commit = () => {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "extension");
  };

  test("gate: same version passes; live is silent, review warns", () => {
    expect(extensionStoreGate({ manifestVersion: "0.6.0", store: rec("0.6.0") })).toEqual({
      warnings: [],
    });
    const w = extensionStoreGate({ manifestVersion: "0.6.0", store: rec("0.6.0", "review") });
    expect(w.warnings).toHaveLength(1);
    expect(w.warnings[0]).toContain("still in review");
  });

  test("gate: a different version REFUSES, naming the zip to upload", () => {
    expect(() => extensionStoreGate({ manifestVersion: "0.7.0", store: rec("0.6.0") })).toThrow(
      "upload dist/tentacle-browser-extension-0.7.0.zip",
    );
  });

  test("parse: strict (unknown key, state, version, date)", () => {
    expect(parseExtensionStore(JSON.stringify(rec("0.6.0", "review"))).state).toBe("review");
    expect(() => parseExtensionStore(JSON.stringify({ ...rec("0.6.0"), x: 1 }))).toThrow(
      "unknown key",
    );
    expect(() =>
      parseExtensionStore(JSON.stringify({ ...rec("0.6.0"), state: "removed" })),
    ).toThrow("state");
    expect(() => parseExtensionStore(JSON.stringify({ ...rec("0.6") }))).toThrow("x.y.z");
    expect(() => parseExtensionStore(JSON.stringify({ ...rec("0.6.0"), date: "26/12" }))).toThrow(
      "date",
    );
    expect(() => parseExtensionStore("nope")).toThrow("not JSON");
  });

  test("runRelease REFUSES when the manifest is ahead of the recorded upload: nothing runs, nothing written", async () => {
    setExtension("0.7.0", rec("0.6.0"));
    commit();
    const before = head();
    expect(await runRelease(["0.1.0"], deps())).toBe(1);
    expect(out.join("")).toContain("upload dist/tentacle-browser-extension-0.7.0.zip");
    expect(gateRuns).toBe(0);
    expect(head()).toBe(before);
  });

  test("runRelease WARNS (does not refuse) while the upload is in review", async () => {
    setExtension("0.6.0", rec("0.6.0", "review"));
    commit();
    expect(await runRelease(["0.1.0"], deps())).toBe(0);
    expect(out.join("")).toContain("still in review");
  });

  test("runRelease passes silently when the recorded upload is live and current", async () => {
    expect(await runRelease(["0.1.0"], deps())).toBe(0);
    expect(out.join("")).not.toContain("in review");
  });

  test("the tracked record matches the real manifest (seed: 0.6.0, review)", () => {
    const root = join(import.meta.dir, "..", "..");
    const store = parseExtensionStore(readFileSync(join(root, EXTENSION_STORE_PATH), "utf8"));
    const manifest = JSON.parse(readFileSync(join(root, EXTENSION_MANIFEST_PATH), "utf8"));
    expect(store.version).toBe(manifest.version);
  });
});
