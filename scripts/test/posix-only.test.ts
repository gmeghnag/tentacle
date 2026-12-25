/**
 * docs/feat/windows-platform-core.md D7 — the markers cannot grow quietly.
 *
 * A `posixOnly` marker (or a win32 conditional written by hand) HIDES a Windows
 * failure, so the set of them is a decision, not a convenience. This file pins
 * what actually SKIPS, not how often the helper is named:
 *
 * - `posixOnly("bin"|"mode"|"os")` must be used inline, or bound ONCE to a name and
 *   used only by CALLING that name — every call is one skipped test, so the
 *   count follows a new test written with an alias (`onSh(…)` ×13 in
 *   `install.test.ts`, not ×1 for the binding). Any other shape (a template, an
 *   alias passed around) is uncountable, and therefore an offender.
 * - `expectPosixMode(…)` sites are pinned too: it skips an assertion on win32.
 * - Any other win32 conditional — `test.skipIf(process.platform === "win32")`,
 *   `test.if(process.platform !== "win32")`, a `skipIf(IS_WIN)` flag, or a bare
 *   `if (process.platform === "win32")` guard — is a bypass: offline the gate
 *   runs on POSIX, so only this file can see it. The few that are the INVERSE
 *   of a marker (both branches assert; nothing is skipped) are pinned one by
 *   one in `PINNED_GATES`, each with the reason it cannot hide a win32 red.
 *
 * Non-vacuity: the Execution record of the fix round shows three such skips
 * added with the old pin still green, and this pin red on all three.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const HELPER = join(ROOT, "scripts", "test", "support", "posix-only.ts");
/** This file names the forbidden forms in prose and in its own pins. */
const SELF = "scripts/test/posix-only.test.ts";
/** Directories with no test of ours (deps, build output, scratch repros). */
const SKIP_DIRS = new Set(["node_modules", ".git", ".tentacle", "dist", "build", "coverage"]);

/** Every `*.test.ts(x)` in the repo, as repo-relative POSIX paths, sorted. */
function testFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const at = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...testFiles(at));
      continue;
    }
    if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(relative(ROOT, at).split("\\").join("/"));
    }
  }
  return out.sort();
}

/**
 * Source without its comments: prose carries the very words scanned for, and a
 * comment never skips a test. (A trailing `// …` is left in place on purpose —
 * over-reading a comment is cheap, missing a skip is not.)
 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

type Reason = "bin" | "mode" | "os";

/** What one test file contributes to the pins. */
interface Contribution {
  readonly skips: Record<Reason, number>;
  readonly modeAsserts: number;
  /** Marker uses that cannot be counted, so cannot be pinned. */
  readonly uncountable: readonly string[];
}

/** A marker used as the test itself: `posixOnly("bin")("name", fn)`. */
const INLINE_MARKER = /posixOnly\("(bin|mode|os)"\)\(\s*/g;
/** A marker bound once to a name, then called: `const onSh = posixOnly("bin");`. */
const ALIAS_DECL = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*posixOnly\("(bin|mode|os)"\);/g;

function contributionOf(file: string, source: string): Contribution {
  const src = code(source);
  const skips: Record<Reason, number> = { bin: 0, mode: 0, os: 0 };
  const uncountable: string[] = [];
  let accounted = 0;

  for (const match of src.matchAll(INLINE_MARKER)) {
    skips[match[1] as Reason] += 1;
    accounted += 1;
  }
  const aliases = new Map<string, Reason>();
  for (const match of src.matchAll(ALIAS_DECL)) {
    // The same name may be re-bound per `describe` (`install.test.ts` does), so
    // the sites are counted per NAME once, never once per binding.
    aliases.set(match[1] ?? "", match[2] as Reason);
    accounted += 1;
  }
  for (const [name, reason] of aliases) {
    const uses = [...src.matchAll(new RegExp(`\\b${name}\\b`, "g"))].length;
    const declarations = [...src.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`, "g"))]
      .length;
    const calls = [...src.matchAll(new RegExp(`\\b${name}\\s*\\(`, "g"))].length;
    skips[reason] += calls;
    if (uses !== calls + declarations) {
      // `const other = onSh`, `[onSh]`, `export { onSh }`: a marker that escapes
      // as a value can be called anywhere, and the count would not see it.
      uncountable.push(`${file}: \`${name}\` is used as a value, not only called`);
    }
  }
  if ([...src.matchAll(/posixOnly\s*\(/g)].length !== accounted) {
    uncountable.push(`${file}: a marker in a form this scan cannot count`);
  }

  return {
    skips,
    modeAsserts: [...src.matchAll(/expectPosixMode\s*\(/g)].length,
    uncountable,
  };
}

/**
 * The win32 conditionals of one file — the shapes that skip (or partly skip) a
 * test without the helper: the `skipIf`/`.if` family, an in-test `if` guard,
 * and a flag bound to the platform (`const IS_WIN = process.platform === "win32"`)
 * wherever it is used as one of those conditions.
 */
function win32Gates(source: string): number {
  const src = code(source);
  const flags = new Set(
    [...src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\bwin32\b/gi)].map(
      (match) => match[1] ?? "",
    ),
  );
  let gates = 0;
  for (const match of src.matchAll(/(?:\bskipIf|\.if|(?:^|[^.\w$])if)\s*\(([^()]*)\)/gm)) {
    const condition = match[1] ?? "";
    if (/win32|is_?win(?:dows)?\b|onWindows/i.test(condition) || flags.has(condition.trim())) {
      gates += 1;
    }
  }
  return gates;
}

const FILES = testFiles().filter((file) => file !== SELF);
const CONTRIBUTIONS = FILES.map((file) => ({
  file,
  ...contributionOf(file, readFileSync(join(ROOT, file), "utf8")),
}));
const GATES = new Map(
  FILES.map((file) => [file, win32Gates(readFileSync(join(ROOT, file), "utf8"))] as const),
);

/** `{ file: count }` without the zeroes, as sorted entries — the pinned shape. */
function entries(counts: Readonly<Record<string, number>>): readonly [string, number][] {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * The pinned counts. A change here is a decision, taken with the Windows
 * baseline that caused it (D7): `bin` = the test spawns a POSIX tool as its own
 * fixture, or runs a script that is POSIX by design; `mode` = it asserts POSIX
 * permission bits (W6 brings an ACL check and takes these down); `os` = it
 * pins behaviour only the POSIX kernel or a darwin-only feature provides.
 */
const PINS: Readonly<Record<Reason, readonly [string, number][]>> = {
  bin: [
    // +2 (fix/windows-test-triage-2): the two attempt-reap rows spawn `sleep`
    // and find it with `pgrep`/`pkill` — no such tools on native Windows.
    // Flow 51's fixture helper is a `#!/bin/sh` wrapper (win32 wants `.exe`).
    // +1 (feat/desktop-live-view-phone): flow 51c's `view` helper, same wrapper,
    // with a `#!/bin/sh` stand-in for the Go sender.
    // +1 (fix/desktop-flows-after-merge): the windows that helper offers the phone.
    ["apps/mobile/test/e2e-desktop.test.ts", 3],
    ["apps/mobile/test/e2e-gate.test.ts", 2],
    // +6 (feat/m1-app-build): the remote build rows fake `ssh`/`rsync` with
    // `#!/bin/sh` scripts on PATH, and the `--remote-only` rows run e2e-gate.sh.
    ["apps/mobile/test/e2e-remote.test.ts", 19],
    ["packages/agent/test/harness-process.test.ts", 1],
    // fix/compiled-autoload round 4: an include naming a pipe made with `mkfifo`.
    ["packages/agent/test/harness-worktree.test.ts", 1],
    // decision-guard J3: the fake helper, installed as a shell script.
    ["packages/cli/test/desktop-guard-worker-journey.test.tsx", 1],
    // feat/never-capture-origins: both hosts spawn a `#!/bin/sh` fixture helper
    // from the config dir (win32 wants `.exe`), as flow 51 does.
    ["packages/cli/test/desktop-page-hosts.test.ts", 2],
    // The fake helper, installed as a shell script.
    ["packages/cli/test/desktop-whole-pc-person-pause-journey.test.tsx", 4],
    ["packages/cli/test/desktop-whole-pc-worker-journey.test.tsx", 2],
    ["packages/cli/test/guard-unavailable-journey.test.tsx", 2],
    ["packages/cli/test/kept-cmd.test.ts", 6],
    ["packages/cli/test/pod-install-dir.test.ts", 6],
    // The slow kubeconfig exec plugin `ps` kills is `sh -c` (tentacle-ps-sections).
    ["packages/cli/test/ps-dispatch.test.ts", 1],
    ["packages/cli/test/serve-resident.test.ts", 1],
    ["packages/cli/test/update.test.ts", 1],
    // The looped pair: a real job found and killed with `pgrep`/`pkill`.
    ["packages/cli/test/worker-exit-net.test.ts", 1],
    ["packages/cli/test/workspace-io.test.ts", 1],
    // +1 (feat/windows-containers T-B4): the probe's `c:` rows run the script with `sh`.
    ["packages/cli/test/workspace-mount.test.ts", 2],
    ["packages/daemon/test/device-store.test.ts", 1],
    ["packages/daemon/test/integration.test.ts", 1],
    ["packages/daemon/test/session-reaper.test.ts", 1],
    ["packages/docker/test/ssh-dialer.test.ts", 1],
    // fix/confinement-emfile T1/T2: the fd-exhausted child runs under `sh -c "ulimit -n 128"`.
    ["packages/exec/test/confinement-errno.test.ts", 2],
    ["packages/exec/test/confinement.test.ts", 1],
    ["packages/exec/test/process-group.test.ts", 2],
    ["packages/exec/test/read-bytes.test.ts", 1],
    // The kubeconfig exec plugin the tests run IS `sh -c` (tentacle-ps-sections).
    ["packages/k8s/test/kube-auth.test.ts", 3],
    ["packages/tui/test/attach-files.test.ts", 1],
    ["packages/tui/test/clipboard.test.ts", 1],
    // install.sh itself, its voice helper, and (9 more) the desktop helper.
    ["scripts/test/install.test.ts", 24],
    // fix/smoke-relative-path: a `#!/bin/sh` stand-in for the compiled binary.
    ["scripts/test/smoke-binary.test.ts", 1],
    // fix/test-real-home: the guard's own rows measure `sh`'s home (a test
    // fixture, POSIX by design); the markers replaced a hand-written platform
    // `if` this pin refuses.
    ["scripts/test/test-home-guard.test.ts", 8],
  ],
  mode: [
    ["apps/apps-host/test/server.test.ts", 1],
    // +1 each (fix/windows-test-triage-2, three files): the tool-output tmp
    // fallback is trusted only under a 0700 parent, which NTFS cannot express.
    ["packages/agent/test/tool-output-round2.test.ts", 1],
    ["packages/agent/test/tool-output.test.ts", 1],
    ["packages/cli/test/attach-plain-resume.test.ts", 1],
    ["packages/cli/test/config-run.test.ts", 1],
    // +2 (fix/windows-test-triage-2): the control socket's fallback dir is
    // guarded by 0700 + uid ownership; NTFS has neither (W6's ACL check owns it).
    ["packages/cli/test/control-socket.test.ts", 2],
    ["packages/cli/test/kept-cmd.test.ts", 3],
    ["packages/cli/test/relay.test.ts", 2],
    ["packages/cli/test/session-hop.test.ts", 2],
    ["packages/cli/test/tool-output-wiring.test.ts", 1],
    ["packages/cli/test/tui-presence.test.ts", 1],
    // +2 (feat/windows-containers): the two `chmod 000` rows of `.tentacle/hide`
    // were W8's native fails once the gate accepted `C:\…`; NTFS denies nothing.
    ["packages/cli/test/workspace-io.test.ts", 3],
    ["packages/daemon/test/apps-key.test.ts", 1],
    ["packages/daemon/test/device-store.test.ts", 1],
    // fix/confinement-emfile T5: an unsearchable dir (`chmod 000` / `0400`).
    ["packages/exec/test/confinement-errno.test.ts", 1],
    ["packages/exec/test/confinement.test.ts", 9],
  ],
  os: [
    // +1 (fix/windows-test-triage-2): win32 cannot `stat` a bound socket file
    // (EACCES), so "a stale socket vs a live hub" is a POSIX property; the pipe's
    // own second-start row still runs.
    // +1 (browser-asks-simplify review fix + S5-S9): J3 on the worker and `serve`, the
    // same unix-socket hub as J1w.
    ["packages/cli/test/browser-asks-worker-journey.test.tsx", 2],
    ["packages/cli/test/browser-host.test.ts", 1],
    // feat/decision-guard J1: the same unix-socket hub and fake extension.
    ["packages/cli/test/decision-guard-worker-journey.test.tsx", 1],
    // fix/guard-sees-full-action: the real worker runs a POSIX shell command
    // (`ls … 2>/dev/null; echo`) and writes a file.
    ["packages/cli/test/guard-sees-full-action-journey.test.tsx", 1],
    // +1 (fix/windows-test-triage-2): `daemon stop` is the SIGTERM path, which
    // win32 refuses (`daemon-stop.ts`); daemon-stop.test.ts pins the refusal.
    ["packages/cli/test/ps-dispatch.test.ts", 1],
    // The two real-process `serve --resident` cases: the pod resident is Linux-only.
    ["packages/cli/test/serve-resident.test.ts", 2],
    // The three delivery cases (SIGTERM/SIGHUP/SIGINT) are one inline marker in a
    // loop over the signal list — win32 has no way to deliver any of them.
    ["packages/cli/test/serve-signal-record.test.ts", 1],
    // How long the local TUI holds those signals, on the real `main`: mounted and
    // in the quit teardown.
    ["packages/cli/test/signal-owner-main.test.ts", 2],
    // Who exits on SIGTERM/SIGHUP once a shell command ran (the net that does so
    // is POSIX-only): two cases per signal, one held and one not.
    ["packages/cli/test/signal-owner.test.ts", 4],
    // (fix/process-tests-parallel-flake): the temp dir is the scratch's /tmp
    // sibling — a /tmp path; win32 bases it on the OS temp dir (TEMP/TMP: T1).
    ["packages/cli/test/test-env-guard.test.ts", 1],
    // +1 (fix/windows-test-triage-2): the `sudo` uid:gid hand-back; no sudo on win32.
    ["packages/cli/test/update.test.ts", 1],
    ["packages/cli/test/voice-tui-config.test.ts", 1],
    // The main-thread forwarding check: win32 never forwards (D8).
    ["packages/cli/test/worker-exit-net.test.ts", 1],
    // +1 (fix/ci-test-green-2): a symlink to a stale unix socket (win32 needs a
    // privilege to link, and cannot tell a socket file by `stat`).
    ["packages/docker/test/byte-duplex.test.ts", 3],
    ["packages/docker/test/ssh-dialer.test.ts", 1],
    // pid == ref, the worker message and the worker forwarding: POSIX process
    // groups only (win32 never forwards, `process-group.ts` D8).
    ["packages/exec/test/process-group.test.ts", 3],
    // SIGHUP/SIGTERM delivery + POSIX exit codes (W4 owns win32 signals);
    // the rest of the file runs natively since docs/feat/windows-shell.md.
    ["packages/exec/test/process-tree.test.ts", 2],
    // `sips` under `sandbox-exec`: macOS only.
    // +1 (fix/windows-native-fails): `O_NOFOLLOW` has no win32 flag and the converter is darwin-only.
    ["packages/tools/test/heic-convert.test.ts", 2],
    // SIGHUP delivery to a real process (docs/feat/windows-signals.md T5), and a
    // real pty closing under the TUI (docs/fix/apps-down-on-exit.md).
    // +1 (fix/tui-orphan-spin): a revoked pty with no SIGHUP ends the real TUI.
    ["packages/tui/test/terminal-exit-net.test.ts", 3],
    // fix/test-real-home: a child bun's home is the OS's env mapping
    // (HOME/USERPROFILE), not the guard's.
    ["scripts/test/test-home-guard.test.ts", 1],
  ],
};

/** `expectPosixMode` sites: a win32 skip of an assertion, inside a running test. */
const PINNED_MODE_ASSERTS: readonly [string, number][] = [
  ["packages/agent/test/tool-output-round2.test.ts", 1],
  ["packages/agent/test/tool-output.test.ts", 4],
  // +1 (fix/windows-test-triage-2): the browser wrapper's executable bit; the
  // rest of that row (the script's text) still runs on Windows.
  ["packages/cli/test/browser-install.test.ts", 1],
  ["packages/cli/test/config-main.test.ts", 1],
  ["packages/cli/test/config-migrate.test.ts", 1],
  ["packages/cli/test/config-run.test.ts", 3],
  ["packages/cli/test/connect-keys.test.ts", 2],
  ["packages/cli/test/connect-store.test.ts", 4],
  // The control socket's 0600 row: the rest of it (the frames, the peer close)
  // still runs on Windows; only the mode assertion is skipped there.
  ["packages/cli/test/control-socket.test.ts", 1],
  ["packages/cli/test/hooks-trust.test.ts", 1],
  ["packages/cli/test/pod-binary-download.test.ts", 1],
  ["packages/cli/test/pod-stderr-log.test.ts", 2],
  ["packages/cli/test/relay-secret.test.ts", 1],
  // +2: the presence rows asserted `mode & 0o777` by hand (class D, windows-test-triage-2).
  ["packages/cli/test/run-state.test.ts", 6],
  ["packages/cli/test/shared-auto-accept.test.ts", 2],
  ["packages/cli/test/tui-presence.test.ts", 2],
  ["packages/daemon/test/apps-key.test.ts", 2],
  // +1: the PQ identity file (identity-pq.json) is 0600 too (pq-identity).
  ["packages/daemon/test/device-store.test.ts", 5],
  ["packages/daemon/test/live-store.test.ts", 1],
  ["packages/daemon/test/push-store.test.ts", 1],
];

/**
 * The win32 conditionals that exist on purpose, out of the helper's reach — all
 * three are the INVERSE of a marker, so none hides a Windows failure:
 * `windows-probe.test.ts` ADDS a win32-only test (a plain `if`, and its comment
 * says why it is not a `skipIf`), `session-store.test.ts` guards the POSIX
 * goldens (`projectKey` may not move for them) while the rest of that test runs,
 * and `session-log-store-held.test.ts` (c) asserts the win32 `EPERM` row and the
 * POSIX `lands at once` row from ONE test — one branch per platform, both
 * asserting, so no failure is skipped (`windows-persistence-fs.md` D4).
 */
const PINNED_GATES: readonly [string, number][] = [
  ["packages/agent/test/session-store.test.ts", 1],
  // feat/windows-containers T-B3: ADDS win32-only real-IO tests (a junction, the 8.3
  // spelling, `realpathSync.native`) that a POSIX host cannot produce; nothing is skipped.
  ["packages/cli/test/workspace-io.test.ts", 1],
  ["packages/daemon/test/session-log-store-held.test.ts", 1],
  // feat/windows-secrets: NATIVE win32 tests (real DPAPI through crypt32, a real DACL)
  // that a POSIX host cannot run; the logic they exercise is covered on every host
  // by the fakes in secret-seal.test.ts (DPAPI); the DACL has no POSIX twin — nothing
  // POSIX is skipped. Run on the Windows test PC before each Windows release.
  // fix/windows-native-fails: two win32-ONLY ADDITIONS (case-variant spellings; a UNC
  // writable dir) — a POSIX host runs the rest of each test; nothing is skipped on win32.
  ["packages/exec/test/confinement.test.ts", 2],
  ["packages/exec/test/win-acl.test.ts", 1],
  ["packages/exec/test/win-dpapi.test.ts", 1],
  // feat/windows-k8s T4: twin real-spawn tests — the win32 branch writes a .cmd and the
  // POSIX one a #!/bin/sh script; BOTH assert the same outcome, nothing is skipped.
  ["packages/k8s/test/exec-plugin.test.ts", 2],
  ["scripts/test/windows-probe.test.ts", 1],
];

describe("the posixOnly markers are pinned (D7)", () => {
  for (const reason of ["bin", "mode", "os"] as const) {
    test(`every test skipped on win32 for "${reason}" is a pinned one`, () => {
      const actual = entries(
        Object.fromEntries(CONTRIBUTIONS.map((one) => [one.file, one.skips[reason]])),
      );
      // Per file, so a new marked test in a file that already has one is red.
      expect(actual).toEqual(PINS[reason]);
    });
  }

  test("every expectPosixMode site is pinned", () => {
    const actual = entries(
      Object.fromEntries(CONTRIBUTIONS.map((one) => [one.file, one.modeAsserts])),
    );
    expect(actual).toEqual(PINNED_MODE_ASSERTS);
  });

  test("every marker use is countable", () => {
    const offenders = CONTRIBUTIONS.flatMap((one) => one.uncountable);
    expect(offenders).toEqual([]);
  });

  test("no test writes a win32 skip of its own, outside the helper", () => {
    const offenders = entries(Object.fromEntries(GATES));
    expect(offenders).toEqual(PINNED_GATES);
    // The helper itself IS the one place allowed to skip on win32 — and with
    // exactly one form, so a second bypass there is red too.
    const helper = code(readFileSync(HELPER, "utf8"));
    expect(helper.match(/skipIf\(/g)?.length).toBe(1);
    expect(helper).toContain("test.skipIf(onWindows())");
  });

  test("the helper is the only definition of the markers", () => {
    const definitions = FILES.filter((file) =>
      /function posixOnly|function expectPosixMode/.test(readFileSync(join(ROOT, file), "utf8")),
    );
    expect(definitions).toEqual([]);
  });
});
