// Gate: no private details of the owner in tracked (or about-to-be-tracked) files.
// docs/fix/scrub-personal-details.md. Messages print file:line and a kind only,
// never the matched value. Sample values are built with join() so this file
// does not match itself.
import { describe, expect, test } from "bun:test";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { type Finding, loadDenylist, scan } from "./support/personal-details.ts";

const ROOT = resolve(import.meta.dir, "../..");
const ip = (...n: number[]): string => n.join(".");

/**
 * Values that must stay inside their range because the test checks the range
 * itself. Exact (file, value) pairs; a pair that no longer occurs fails.
 */
const ALLOWED: ReadonlyArray<{ file: string; value: string; why: string }> = [
  {
    file: "packages/agent/test/harness-a2a-map.test.ts",
    value: ip(192, 168, 0, 1),
    why: "classifyAddress: first host of the private 192.168/16",
  },
  {
    file: "packages/agent/test/harness-a2a-map.test.ts",
    value: ip(100, 64, 0, 1),
    why: "classifyAddress: first host of the carrier-grade NAT range",
  },
  {
    file: "packages/agent/test/harness-a2a-map.test.ts",
    value: ip(100, 127, 255, 255),
    why: "classifyAddress: last address of the carrier-grade NAT range",
  },
  {
    file: "packages/agent/test/harness-a2a-registry.test.ts",
    value: ip(100, 64, 0, 1),
    why: "a registry entry that must be refused as carrier-grade NAT",
  },
  {
    file: "packages/core/test/local-url.test.ts",
    value: ip(192, 168, 0, 1),
    why: "isLocalURL: first host of 192.168/16 is local",
  },
  {
    file: "packages/cli/test/pair-addresses.test.ts",
    value: ip(100, 64, 0, 1),
    why: "isCarrierGradeNat: first host of the range",
  },
  {
    file: "packages/cli/test/pair-addresses.test.ts",
    value: ip(100, 127, 255, 255),
    why: "isCarrierGradeNat: last address of the range",
  },
];

type Files = Array<{ path: string; text: string }>;

function git(args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd: ROOT });
  if (r.exitCode !== 0) {
    throw new Error(`git ${args[0]} failed (exit ${r.exitCode})`);
  }
  return r.stdout.toString();
}

/** Tracked files plus new files git does not ignore; text files only. */
function repoFiles(): Files {
  const names = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((n) => n !== "");
  const out: Files = [];
  for (const path of names) {
    const full = resolve(ROOT, path);
    let buf: Buffer;
    try {
      const st = lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      buf = readFileSync(full);
    } catch {
      continue; // deleted in the working tree
    }
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    out.push({ path, text: buf.toString("utf8") });
  }
  return out;
}

function denylistPath(): string {
  const common = git(["rev-parse", "--git-common-dir"]).trim();
  return resolve(dirname(resolve(ROOT, common)), ".tentacle/private/scrub-denylist.txt");
}

function readOrMissing(p: string): string | undefined {
  try {
    return readFileSync(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** Address findings with the allowlist applied; also the allowlist pairs never seen. */
function addressReport(
  files: Files,
  allowed: typeof ALLOWED,
): { problems: string[]; stale: string[] } {
  const seen = new Set<number>();
  const problems: string[] = [];
  for (const f of files) {
    for (const x of scan(f.path, f.text, [])) {
      if (x.kind !== "address") continue;
      const i = allowed.findIndex((a) => a.file === f.path && a.value === x.value);
      if (i >= 0) {
        seen.add(i);
        continue;
      }
      problems.push(`${f.path}:${x.line} address`);
    }
  }
  const stale = allowed.flatMap((a, i) => (seen.has(i) ? [] : [`${a.file} (allowlist ${i + 1})`]));
  return { problems, stale };
}

function describeFinding(path: string, x: Finding): string {
  return x.kind === "denylist"
    ? `${path}:${x.line} denylist entry #${x.entry}`
    : `${path}:${x.line} address`;
}

const denylist = loadDenylist(denylistPath(), readOrMissing);

describe("no personal details in the repo", () => {
  // A whole-repo scan: `git ls-files` (untracked files included) plus every
  // file's first 8 KB read. ~1 s on a Mac and 1.4 s on native Windows on a clean
  // tree, but 40 s there with a large untracked file present (both measured,
  // fix/windows-test-triage-2 round 6) — so the two scan rows carry their own
  // bound instead of bun's 5 s.
  const SCAN_MS = 120_000;

  test(
    "the file list is real (not empty)",
    () => {
      expect(repoFiles().length).toBeGreaterThanOrEqual(1000);
    },
    SCAN_MS,
  );

  test(
    "no home-LAN or tailnet address, except the allowlisted range checks",
    () => {
      const { problems, stale } = addressReport(repoFiles(), ALLOWED);
      expect(problems).toEqual([]);
      expect(stale).toEqual([]);
    },
    SCAN_MS,
  );

  test("the private denylist, when present, is readable and not empty", () => {
    expect(denylist.state === "fail" ? denylist.reason : "").toBe("");
  });

  test.skipIf(denylist.state !== "ok")(
    "no denylist word in any file or path (skipped when the private denylist is absent, e.g. on CI)",
    () => {
      if (denylist.state !== "ok") return;
      const problems: string[] = [];
      for (const f of repoFiles()) {
        for (const x of scan(f.path, f.text, denylist.words)) {
          if (x.kind === "denylist") problems.push(describeFinding(f.path, x));
        }
      }
      expect(problems).toEqual([]);
    },
  );
});

describe("personal-details scan (helper)", () => {
  const a = (...n: number[]) => ip(...n);

  test("a host in each range is found, with a port and inside a URL too", () => {
    const text = `x ${a(192, 168, 4, 9)}\nhttp://${a(100, 100, 1, 2)}:8080/v1\nws://${a(100, 64, 0, 1)}/e2e`;
    const found = scan("f.md", text, []);
    expect(found.map((f) => [f.line, f.kind])).toEqual([
      [1, "address"],
      [2, "address"],
      [3, "address"],
    ]);
  });

  test("the neighbours just outside 100.64/10 are not found", () => {
    const text = [
      a(100, 63, 255, 255),
      a(100, 128, 0, 1),
      a(192, 167, 1, 1),
      a(192, 169, 1, 1),
    ].join("\n");
    expect(scan("f.md", text, [])).toEqual([]);
  });

  test("a range name and a 5-part number are not hosts", () => {
    const text = `${a(192, 168, 0, 0)}/16 ${a(100, 64, 0, 0)}/10 ${a(192, 168, 1, 2, 3)} ${a(1, 192, 168, 1, 2)}`;
    expect(scan("f.md", text, [])).toEqual([]);
  });

  test("a denylist word is found whole, ignoring case; inside a longer word it is not", () => {
    const words = ["Box7"];
    expect(scan("f.md", "see box7 now", words).map((f) => f.entry)).toEqual([1]);
    expect(scan("f.md", "xbox7 box77 box7s", words)).toEqual([]);
    expect(scan("f.md", "box7-x", words).length).toBe(1);
  });

  test("a word in the path is found at line 0", () => {
    const found = scan("docs/box7/a.md", "clean", ["box7"]);
    expect(found.map((f) => f.line)).toEqual([0]);
  });

  test("a printed message has no value in it", () => {
    const value = a(192, 168, 4, 9);
    const [x] = scan("f.md", `ip ${value}`, ["ip"]);
    const all = scan("f.md", `ip ${value}`, ["ip"]);
    const messages = all.map((f) => describeFinding("f.md", f)).join("\n");
    expect(x).toBeDefined();
    expect(messages).not.toContain(value);
    expect(messages).toContain("f.md:1 address");
    expect(messages).toContain("denylist entry #1");
  });

  test("an allowlisted pair passes; a second value in that file does not; a stale pair fails", () => {
    const keep = a(192, 168, 0, 1);
    const other = a(192, 168, 0, 2);
    const allowed = [{ file: "t.md", value: keep, why: "range check" }];
    expect(addressReport([{ path: "t.md", text: keep }], allowed)).toEqual({
      problems: [],
      stale: [],
    });
    expect(addressReport([{ path: "t.md", text: `${keep} ${other}` }], allowed).problems).toEqual([
      "t.md:1 address",
    ]);
    expect(addressReport([{ path: "t.md", text: "nothing" }], allowed).stale.length).toBe(1);
    // the same value in ANOTHER file is not covered
    expect(addressReport([{ path: "u.md", text: keep }], allowed).problems).toEqual([
      "u.md:1 address",
    ]);
  });

  test("the denylist loader: missing skips, empty fails, unreadable fails, words are read", () => {
    expect(loadDenylist("p", () => undefined)).toEqual({ state: "skip" });
    expect(loadDenylist("p", () => "\n  \n").state).toBe("fail");
    expect(
      loadDenylist("p", () => {
        throw new Error("EACCES");
      }).state,
    ).toBe("fail");
    expect(loadDenylist("p", () => "one\n\ntwo \n")).toEqual({
      state: "ok",
      words: ["one", "two"],
    });
  });
});
