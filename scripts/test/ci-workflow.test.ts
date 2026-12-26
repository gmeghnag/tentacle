import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { workerStartFailure } from "../../packages/cli/src/local-runtime.ts";
import { createVoice } from "../../packages/cli/src/say.ts";
import { laptopAsset } from "../../packages/cli/src/update-plan.ts";
import { bunFloorViolation } from "../bun-floor.ts";
import {
  SENTINEL_SECRETS,
  type SignerMode,
  type SimJob,
  simulateMacosHelpers,
} from "./support/macos-helpers-sim.ts";

const workerStartFailureText = (error: unknown, logPath: string): string =>
  createVoice({ colour: false }).render(workerStartFailure(error, logPath));

// The CI gate is a file, so it is testable (docs/feat/windows-ci.md): these
// assertions are what keeps `.github/workflows/test.yml` running the gate
// itself on Linux and the Windows smoke steps in order. Bun's YAML parser is
// `Bun.YAML.parse` (as in packages/agent/src/workflow-driver.ts).

const ROOT = join(import.meta.dir, "..", "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "test.yml");
const BUILD_WORKFLOW = join(ROOT, ".github", "workflows", "build.yml");
const PACKAGE_JSON = join(ROOT, "package.json");

interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly run?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly env?: Record<string, string>;
}

interface Job {
  readonly "runs-on"?: string;
  readonly "timeout-minutes"?: number;
  readonly if?: string;
  readonly steps?: readonly Step[];
}

interface Trigger {
  readonly branches?: readonly string[];
}

interface Workflow {
  readonly on?: Record<string, Trigger | null>;
  readonly permissions?: Record<string, string>;
  readonly concurrency?: { readonly group?: string; readonly "cancel-in-progress"?: unknown };
  readonly env?: Record<string, string>;
  readonly jobs?: Record<string, Job>;
}

/**
 * `Bun.YAML` exists on the required runtime (Bun >= 1.4.5, `engines.bun`) but
 * not in the pinned `@types/bun` types, hence the narrow typed view (the same
 * cast as packages/config/src/skills.ts).
 */
const yaml = (Bun as unknown as { YAML: { parse(text: string): unknown } }).YAML;

function parseYaml(path: string): Workflow {
  return yaml.parse(readFileSync(path, "utf8")) as Workflow;
}

const workflow = parseYaml(WORKFLOW);
const raw = readFileSync(WORKFLOW, "utf8");

/** The `run` steps of a job, in order (the `uses` steps are not ours). */
function runSteps(job: Job | undefined): readonly Step[] {
  return (job?.steps ?? []).filter((step) => step.run !== undefined);
}

/** The one gate condition a later Windows step may carry (`if` is exact, below). */
const GATE_IF = "${{ !cancelled() && steps.install.outcome == 'success' }}";

/** The Windows steps, in the order docs/feat/windows-ci.md fixes them. */
const WINDOWS_STEPS: readonly { run: string; target?: string }[] = [
  { run: "bun install --frozen-lockfile" },
  { run: "bun run typecheck" },
  { run: "bun scripts/windows-probe.ts" },
  {
    run: "bun test scripts/test/windows-probe.test.ts scripts/test/binary-outfile.test.ts",
  },
  { run: "bun run compile", target: "bun-windows-x64" },
  { run: "./dist/tentacle.exe --version" },
  { run: "bun run compile", target: "bun-windows-arm64" },
];

describe("triggers, permissions, concurrency", () => {
  test("push to main, pull_request, workflow_dispatch — nothing else", () => {
    expect(Object.keys(workflow.on ?? {}).sort()).toEqual([
      "pull_request",
      "push",
      "workflow_dispatch",
    ]);
    expect(workflow.on?.push?.branches).toEqual(["main"]);
    // Present, with or without settings; `pull_request_target` is a never (raw text).
    expect(workflow.on).toHaveProperty("pull_request");
    expect(workflow.on).toHaveProperty("workflow_dispatch");
  });

  test("read-only permissions, and a group that cancels only superseded PR runs", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency?.group).toBe("test-${{ github.ref }}");
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe(
      "${{ github.event_name == 'pull_request' }}",
    );
  });
});

describe("the linux job runs the gate", () => {
  test("ubuntu-latest, with a bound", () => {
    expect(workflow.jobs?.linux?.["runs-on"]).toBe("ubuntu-latest");
    expect(workflow.jobs?.linux?.["timeout-minutes"]).toBe(30);
  });

  test("its run steps are exactly: install, then `bun run check`", () => {
    expect(runSteps(workflow.jobs?.linux).map((step) => step.run)).toEqual([
      "bun install --frozen-lockfile",
      "bun run check",
    ]);
  });

  test("nothing can switch it off: no `if` on the job, none on any of its steps", () => {
    expect(workflow.jobs?.linux?.if).toBeUndefined();
    const gated = (workflow.jobs?.linux?.steps ?? []).filter((step) => step.if !== undefined);
    // `if: false` skips the gate silently, and the gate is the whole job.
    expect(gated.map((step) => step.name ?? step.uses)).toEqual([]);
  });

  test("`check` is still typecheck → lint → test (what CI believes green means)", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.check).toBe("bun run typecheck && bun run lint && bun run test");
  });

  test("no mobile filter: `typecheck` runs `tsc -p apps/mobile`, which needs its dependencies", () => {
    const installs = Object.values(workflow.jobs ?? {}).flatMap((job) =>
      runSteps(job)
        .map((step) => step.run ?? "")
        .filter((run) => run.startsWith("bun install")),
    );
    expect(installs.length).toBe(2);
    for (const install of installs) {
      expect(install).not.toContain("--filter");
    }
  });
});

describe("the windows job: one command per step, every failure reported", () => {
  const windows = workflow.jobs?.windows;
  const steps = runSteps(windows);

  test("windows-latest, with a bound", () => {
    expect(windows?.["runs-on"]).toBe("windows-latest");
    expect(windows?.["timeout-minutes"]).toBe(30);
    expect(windows?.if).toBeUndefined();
  });

  test("its run steps, in order, are the seven of the plan", () => {
    const expected: { run: string | undefined; target: string | undefined }[] = WINDOWS_STEPS.map(
      (step) => ({ run: step.run, target: step.target }),
    );
    expect(steps.map((step) => ({ run: step.run, target: step.env?.TARGET }))).toEqual(expected);
  });

  test("the install step is the one later steps gate on, and is not gated itself", () => {
    expect(steps[0]?.id).toBe("install");
    // A gated install would skip every later step with it.
    expect(steps[0]?.if).toBeUndefined();
  });

  test("steps 2–7 run even after a failure, gated on the install having succeeded", () => {
    const later = steps.slice(1);
    expect(later.length).toBe(WINDOWS_STEPS.length - 1);
    for (const step of later) {
      // EXACT equality, never `toContain`: `${{ false && !cancelled() && … }}`
      // contains both fragments and never runs the step.
      expect({ name: step.name, if: step.if }).toEqual({ name: step.name, if: GATE_IF });
    }
  });
});

describe("the file stays honest", () => {
  test("every script or test path a run step names exists", () => {
    const named = [...raw.matchAll(/scripts\/[\w./-]+\.ts/g)].map((match) => match[0]);
    expect(named.length).toBeGreaterThan(0);
    for (const path of named) {
      // A test path is named with its directory (`scripts/test/x.test.ts`).
      expect({ path, exists: existsSync(join(ROOT, path)) }).toEqual({ path, exists: true });
    }
  });

  test("BUN_VERSION matches engines.bun and build.yml", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as {
      engines?: Record<string, string>;
    };
    const minimum = (pkg.engines?.bun ?? "").replace(/^>=/, "");
    expect(minimum).toMatch(/^\d+\.\d+\.\d+$/);
    expect(workflow.env?.BUN_VERSION).toBe(minimum);
    expect(parseYamlFile(BUILD_WORKFLOW).env?.BUN_VERSION).toBe(minimum);
  });

  // docs/fix/deps-cve-0512.md: the runtime is compiled into every binary, so a
  // lower floor ships its vulnerabilities. Reads files only: never the running Bun.
  test("engines.bun is at or above the 1.4.5 security floor", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as { engines: { bun: string } };
    const minimum = pkg.engines.bun.replace(/^>=/, "");
    expect(bunFloorViolation(minimum, ">=1.4.5")).toBeUndefined();
  });

  test("the worker-start hint names engines.bun", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as { engines: { bun: string } };
    const minimum = pkg.engines.bun.replace(/^>=/, "");
    expect(workerStartFailureText(new Error("x"), "log")).toContain(`Bun >= ${minimum} `);
  });

  test("no opt-in live-test variable, no continue-on-error, no pull_request_target, no secrets", () => {
    expect(raw).not.toContain("TENTACLE_K8S_SERVER");
    expect(raw).not.toContain("TENTACLE_DOCKER_TESTS");
    expect(raw).not.toContain("TENTACLE_SLOW_TESTS");
    expect(raw).not.toContain("continue-on-error");
    expect(raw).not.toContain("pull_request_target");
    expect(raw).not.toContain("secrets.");
  });

  test("build.yml is untouched by this task: it keeps its own filtered install", () => {
    expect(readFileSync(BUILD_WORKFLOW, "utf8")).toContain(
      "bun install --frozen-lockfile --filter '!@tentacle/mobile'",
    );
  });
});

/** build.yml's env block only (a full Workflow shape is test.yml's). */
function parseYamlFile(path: string): { env?: Record<string, string> } {
  return yaml.parse(readFileSync(path, "utf8")) as { env?: Record<string, string> };
}

/** The one shape this file needs from build.yml (docs/feat/desktop-control-d2.md C). */
interface BuildJobs {
  readonly jobs?: Record<
    string,
    { readonly needs?: readonly string[]; readonly steps?: readonly { readonly run?: string }[] }
  >;
}

describe("build.yml ships the desktop helper", () => {
  const build = (): BuildJobs => yaml.parse(readFileSync(BUILD_WORKFLOW, "utf8")) as BuildJobs;

  // Mutation: drop `macos-helpers` (voice + desktop, ONE macos-26 job) from
  // `release.needs` → the release publishes with no helper asset, and every
  // `install.sh` run after it installs nothing → red. Same for `build-darwin`
  // (both macOS CLI targets, ONE macos-latest job).
  test("the release needs the macOS helpers job and the macOS CLI job", () => {
    expect(build().jobs?.release?.needs).toContain("macos-helpers");
    expect(build().jobs?.release?.needs).toContain("build-darwin");
    expect(build().jobs?.["macos-helpers"]).toBeDefined();
  });

  // Mutation: drop the asset from the checksum loop → SHA256SUMS has no line for
  // it, so the installer's checksum check can never pass → red.
  test("the checksum loop demands tentacle-desktop-darwin, and the job uploads it", () => {
    const runs = (build().jobs?.release?.steps ?? []).map((step) => step.run ?? "").join("\n");
    expect(runs).toContain("tentacle-desktop-darwin");
    const desktop = (build().jobs?.["macos-helpers"]?.steps ?? [])
      .map((step) => step.run ?? "")
      .join("\n");
    expect(desktop).toContain("bun run desktop:build --universal");
    expect(desktop).toContain("mv dist/tentacle-desktop dist/tentacle-desktop-darwin");
  });
});

/** The matrix + release-job shape the Windows checks need (docs/feat/windows-distribution.md D2/D8). */
interface WindowsJobs {
  readonly jobs?: Record<
    string,
    {
      readonly strategy?: {
        readonly matrix?: { readonly include?: readonly Record<string, unknown>[] };
      };
      readonly steps?: readonly {
        readonly run?: string;
        readonly with?: Record<string, unknown>;
      }[];
    }
  >;
}

describe("build.yml ships the Windows .exe assets (docs/feat/windows-distribution.md)", () => {
  const jobs = (): WindowsJobs => yaml.parse(readFileSync(BUILD_WORKFLOW, "utf8")) as WindowsJobs;
  const matrix = (): readonly Record<string, unknown>[] =>
    jobs().jobs?.build?.strategy?.matrix?.include ?? [];
  const releaseSteps = () => jobs().jobs?.release?.steps ?? [];
  const releaseRuns = (): string =>
    releaseSteps()
      .map((step) => step.run ?? "")
      .join("\n");

  test("both windows targets build natively on windows-latest with .exe (D2)", () => {
    const entries = matrix();
    const expected: [string, boolean][] = [
      ["bun-windows-x64", true],
      ["bun-windows-arm64", false],
    ];
    for (const [target, smoke] of expected) {
      expect(entries.find((entry) => entry.target === target)).toEqual({
        target,
        os: "windows-latest",
        smoke,
        ext: ".exe",
      });
    }
    // The other targets keep the extension-less compile/upload shape.
    for (const entry of entries.filter((item) => !String(item.target).includes("windows"))) {
      expect(entry.ext).toBe("");
    }
  });

  // Mutation: drop one name from the loop → SHA256SUMS has no line for it, so
  // `tentacle update` / install.ps1 can never verify it (and a released asset
  // would ship unhashed) → red.
  test("the checksum loop demands both laptopAsset names and install.ps1 (D1/D7)", () => {
    const runs = releaseRuns();
    for (const arch of ["x64", "arm64"]) {
      expect(runs).toContain(laptopAsset("win32", arch));
    }
    expect(runs).toContain("cp scripts/install.ps1 release/install.ps1");
    expect(runs).toContain("sha256sum tentacle-* install.ps1");
  });

  test("the manifests are generated in the release job and uploaded as an artifact (D8)", () => {
    expect(releaseRuns()).toContain("bun run windows:manifests");
    const uploads = releaseSteps().map((step) => String(step.with?.name ?? ""));
    expect(uploads).toContain("windows-manifests");
  });

  // docs/fix/windows-binary-runs.md: the v0.11.0 Windows exe exited 0 printing
  // nothing, and a smoke that ran `--version` for its exit code alone shipped it.
  // Mutation: put back `run: ./dist/tentacle-… --version` → red.
  test("the Smoke step checks what the matrix binary PRINTS, windows-x64 included", () => {
    const steps = (jobs().jobs?.build?.steps ?? []) as readonly {
      readonly name?: string;
      readonly if?: string;
      readonly run?: string;
      readonly shell?: string;
    }[];
    const smoke = steps.find((step) => step.name === "Smoke test");
    expect(smoke).toEqual({
      name: "Smoke test",
      if: "matrix.smoke",
      shell: "bash",
      run: "bun scripts/smoke-binary.ts ./dist/tentacle-${{ matrix.target }}${{ matrix.ext }}",
    });
    expect(matrix().find((entry) => entry.target === "bun-windows-x64")?.smoke).toBe(true);
    expect(existsSync(join(ROOT, "scripts", "smoke-binary.ts"))).toBe(true);
  });
});

/** The windows-helper job + release shape (docs/feat/desktop-control-d5.md, Files 8). */
interface DesktopWindowsJob {
  readonly "runs-on"?: string;
  readonly needs?: readonly string[];
  readonly steps?: readonly {
    readonly run?: string;
    readonly with?: Record<string, unknown>;
  }[];
}

interface DesktopWindowsJobs {
  readonly jobs?: Record<string, DesktopWindowsJob>;
}

describe("build.yml ships the Windows desktop helper (docs/feat/desktop-control-d5.md)", () => {
  const jobs = (): DesktopWindowsJobs =>
    yaml.parse(readFileSync(BUILD_WORKFLOW, "utf8")) as DesktopWindowsJobs;
  const job = (): DesktopWindowsJob => jobs().jobs?.["desktop-windows"] ?? {};
  const runs = (): string => (job().steps ?? []).map((step) => step.run ?? "").join("\n");
  const uploads = (): readonly string[] =>
    (job().steps ?? []).map((step) => String(step.with?.name ?? ""));

  // Mutation: drop the arm64 cross-build or the native smoke → a release ships an
  // arm64 asset nobody built, or an x64 one whose `--version` the installer
  // cannot compare → red.
  test("the job builds, tests, smokes --version and cross-builds arm64 on windows-latest", () => {
    expect(job()["runs-on"]).toBe("windows-latest");
    expect(runs()).toContain("cargo build --release --manifest-path native/desktop-win/Cargo.toml");
    expect(runs()).toContain("cargo test --manifest-path native/desktop-win/Cargo.toml");
    expect(runs()).toContain("tentacle-desktop.exe --version");
    // The smoke asserts BOTH halves of `<version> protocol 6`; protocol is what
    // `desktop-wire.ts` refuses a helper on, so it is not optional.
    expect(runs()).toContain('" protocol 6"');
    expect(runs()).toContain("rustup target add aarch64-pc-windows-msvc");
    expect(runs()).toContain("--target aarch64-pc-windows-msvc");
  });

  // Mutation: drop a name from the loop or `needs` → SHA256SUMS has no line for
  // it (so `install.ps1` can never verify it) or the release runs before the
  // helper is built → red.
  test("both assets upload, and the release needs the job + hashes both", () => {
    expect(uploads()).toContain("tentacle-desktop-windows-x64");
    expect(uploads()).toContain("tentacle-desktop-windows-arm64");
    expect(jobs().jobs?.release?.needs).toContain("desktop-windows");
    const release = (jobs().jobs?.release?.steps ?? []).map((step) => step.run ?? "").join("\n");
    expect(release).toContain("tentacle-desktop-windows-x64.exe");
    expect(release).toContain("tentacle-desktop-windows-arm64.exe");
  });
});

/** The macos-helpers shape the signing checks need (docs/feat/desktop-helper-signing.md). */
interface SigningJobs {
  readonly jobs?: Record<
    string,
    {
      readonly environment?: unknown;
      readonly steps?: readonly {
        readonly name?: string;
        readonly if?: string;
        readonly run?: string;
        readonly env?: Record<string, string>;
      }[];
    }
  >;
}

describe("build.yml signs the macOS helpers with Developer ID on a v* tag (docs/feat/desktop-helper-signing.md)", () => {
  const buildRaw = (): string => readFileSync(BUILD_WORKFLOW, "utf8");
  const jobs = (): SigningJobs => yaml.parse(buildRaw()) as SigningJobs;
  const helperSteps = () => jobs().jobs?.["macos-helpers"]?.steps ?? [];
  const TAG_IF = "startsWith(github.ref, 'refs/tags/v')";
  const indexOf = (pred: (step: { run?: string; name?: string }) => boolean): number =>
    helperSteps().findIndex(pred);

  // Mutation: drop the `&& 'release' || ''` condition (always `release`) → a
  // branch dispatch is refused by the environment's v*-only policy → red. Put the
  // environment on another job → its secrets reach a job that never signs → red.
  test("ONLY macos-helpers names the release environment, and only on a v* tag", () => {
    expect(jobs().jobs?.["macos-helpers"]?.environment).toBe(
      `\${{ ${TAG_IF} && 'release' || '' }}`,
    );
    for (const [name, job] of Object.entries(jobs().jobs ?? {})) {
      if (name !== "macos-helpers") expect(job.environment).toBeUndefined();
    }
  });

  // Mutation: interpolate a secret into a `run` script, or reference one outside
  // macos-helpers' step env → red.
  test("secrets reach only macos-helpers, only through step env, never a run script", () => {
    for (const [name, job] of Object.entries(jobs().jobs ?? {})) {
      for (const step of job.steps ?? []) {
        expect(step.run ?? "").not.toContain("secrets.");
        const fromSecret = Object.values(step.env ?? {}).filter((v) => v.includes("secrets."));
        if (name !== "macos-helpers") expect(fromSecret).toEqual([]);
      }
    }
    const secrets = [...buildRaw().matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]);
    expect(new Set(secrets)).toEqual(
      new Set(["MACOS_DEVID_P12_BASE64", "MACOS_DEVID_P12_PASSWORD", "MACOS_DEVID_IDENTITY"]),
    );
  });

  // Mutation: `echo "${P12_PASSWORD}"`, `set -x`, or drop the add-mask of the
  // generated keychain password → red.
  test("no secret is echoed: no tracing, no echo of a secret variable, the keychain password masked", () => {
    const runs = helperSteps()
      .map((step) => step.run ?? "")
      .join("\n");
    expect(runs).not.toMatch(/set -[a-z]*x/);
    // Any line that names a secret variable next to a printing command is a
    // leak, except the ONE decode of the p12 into a file.
    const printing =
      /\b(echo|printf|cat|tee|print|logger|osascript)\b|>>|::(notice|warning|error|debug)::/;
    const allowed = new Set(['printf \'%s\' "${P12_BASE64}" | base64 --decode > "${p12}"']);
    for (const line of runs.split("\n").map((l) => l.trim())) {
      if (!/\$\{?(P12_BASE64|P12_PASSWORD|SIGN_IDENTITY)\b/.test(line)) continue;
      if (allowed.has(line)) continue;
      expect({ line, prints: printing.test(line) }).toEqual({ line, prints: false });
    }
    const imp = helperSteps().find((step) => (step.run ?? "").includes("security import"));
    expect(imp?.run).toContain('echo "::add-mask::${keychain_password}"');
    expect(imp?.run).toContain('-P "${P12_PASSWORD}"');
  });

  // Mutation: drop `if: always()` from the cleanup, or move it before the builds →
  // a failed build leaves the private key in a keychain on the runner → red.
  test("the certificate goes into a temporary keychain that is ALWAYS deleted, after every build", () => {
    const importAt = indexOf((step) => (step.run ?? "").includes("security import"));
    const cleanupAt = indexOf((step) => (step.run ?? "").includes("security delete-keychain"));
    const imp = helperSteps()[importAt];
    const cleanup = helperSteps()[cleanupAt];
    expect(imp?.if).toBe(TAG_IF);
    for (const piece of [
      "security create-keychain",
      "security unlock-keychain",
      "security list-keychains -d user -s",
      "base64 --decode",
    ]) {
      expect(imp?.run).toContain(piece);
    }
    expect(cleanup?.if).toBe("always()");
    expect(cleanupAt).toBe(helperSteps().length - 1);
    const lastBuild = Math.max(
      indexOf((step) => (step.run ?? "").includes("bun run voice:build")),
      indexOf((step) => (step.run ?? "").includes("bun run desktop:build")),
    );
    expect(importAt).toBeGreaterThanOrEqual(0);
    expect(importAt).toBeLessThan(lastBuild);
    expect(cleanupAt).toBeGreaterThan(lastBuild);
  });

  // Mutation: drop `--signed` from either build → the tag build ships ad-hoc → red.
  test("both helpers are built --signed on a tag run and ad-hoc, said in the log, otherwise", () => {
    for (const script of ["voice:build", "desktop:build"]) {
      const step = helperSteps().find((s) => (s.run ?? "").includes(`bun run ${script}`));
      expect(step?.run).toContain(`bun run ${script} --universal --signed "\${SIGN_IDENTITY}"`);
      expect(step?.run).toContain("::notice::");
      expect(step?.env?.SIGN_IDENTITY).toBe("${{ secrets.MACOS_DEVID_IDENTITY }}");
      expect(step?.env?.TAG_RUN).toBe(`\${{ ${TAG_IF} }}`);
    }
  });

  // Mutation: drop the cdhash refusal, or one asset from the loop → a tag run
  // could ship an ad-hoc (grant-losing) helper green → red.
  test("a tag run VERIFIES a Developer ID designated requirement on both helpers, or fails", () => {
    const verify = helperSteps().find((step) => (step.run ?? "").includes("codesign -d -r-"));
    expect(verify?.if).toBe(TAG_IF);
    const run = verify?.run ?? "";
    for (const piece of [
      "dist/tentacle-voice-darwin",
      "dist/tentacle-desktop-darwin",
      "*cdhash*",
      'identifier \\"',
      "anchor apple generic",
      "certificate leaf",
      "runtime",
      "Timestamp=",
      "exit 1",
    ]) {
      expect(run).toContain(piece);
    }
    const desktopBuild = indexOf((step) => (step.run ?? "").includes("bun run desktop:build"));
    const verifyAt = indexOf((step) => (step.run ?? "").includes("codesign -d -r-"));
    expect(verifyAt).toBeGreaterThan(desktopBuild);
  });

  // ROUND 2 (review findings 1, 2, 3, 5): the job's REAL run scripts, executed by
  // `support/macos-helpers-sim.ts` with fake tools, for a tag ref and a branch ref.
  const TAG = "refs/tags/v9.9.9";
  const BRANCH = "refs/heads/feat/some-branch";
  const job = (): SimJob => (jobs().jobs?.["macos-helpers"] ?? {}) as SimJob;
  const sentinels = Object.values(SENTINEL_SECRETS);
  // Each simulation spawns one `bash` per step plus the fake tools: measured
  // under a deliberately over-loaded parallel gate (docs/feat/desktop-helper-signing.md,
  // Execution — round 3) the worst full tag run took 3.4 s and the five Verify
  // cases 2.1 s, so 20 s is ~6x the worst seen — the default 5 s was not.
  const SIM_TIMEOUT_MS = 20_000;

  // Mutation: compare TAG_RUN to "never" (the signed branch dead) → no `--signed`
  // on a tag → red. Verify only `arm64` → no x86_64 check → red. `printf "%s\n"
  // "$SIGN_IDENTITY"` anywhere → the sentinel reaches the log → red.
  test(
    "a tag run TAKES the signed branch, verifies both slices of both helpers, prints no secret",
    () => {
      const run = simulateMacosHelpers(job(), TAG);
      expect(run.failedStep).toBeUndefined();
      const bun = run.calls.filter((c) => c.startsWith("bun "));
      expect(bun).toEqual([
        `bun run voice:build --universal --signed ${SENTINEL_SECRETS.MACOS_DEVID_IDENTITY}`,
        `bun run desktop:build --universal --signed ${SENTINEL_SECRETS.MACOS_DEVID_IDENTITY}`,
      ]);
      for (const file of ["dist/tentacle-voice-darwin", "dist/tentacle-desktop-darwin"]) {
        for (const arch of ["arm64", "x86_64"]) {
          const checked = run.calls.filter((c) => c.includes(`-a ${arch}`) && c.endsWith(file));
          expect({ file, arch, requirement: checked.some((c) => c.includes("-r-")) }).toEqual({
            file,
            arch,
            requirement: true,
          });
          expect({ file, arch, details: checked.some((c) => /-dvv\b/.test(c)) }).toEqual({
            file,
            arch,
            details: true,
          });
        }
      }
      expect(run.output).not.toContain("::notice::");
      for (const secret of sentinels) expect(run.output).not.toContain(secret);
      const security = run.calls.filter((c) => c.startsWith("security "));
      expect(security).toContain("security import");
      expect(security.at(-1)).toBe("security delete-keychain");
    },
    SIM_TIMEOUT_MS,
  );

  // Mutation: compare TAG_RUN to "false" the wrong way round → a branch run tries
  // `--signed` with an empty identity → red.
  test(
    "a branch run gets no environment, no secret, builds ad hoc and says so",
    () => {
      const run = simulateMacosHelpers(job(), BRANCH);
      expect(run.failedStep).toBeUndefined();
      expect(run.calls.filter((c) => c.startsWith("bun "))).toEqual([
        "bun run voice:build --universal",
        "bun run desktop:build --universal",
      ]);
      expect(run.calls.some((c) => c.startsWith("security "))).toBe(false);
      expect(run.calls.some((c) => c.includes("-r-"))).toBe(false);
      expect(run.output.match(/::notice::not a v\* tag run/g)?.length).toBe(2);
    },
    SIM_TIMEOUT_MS,
  );

  // Mutation: replace the hardened-runtime grep by `true` → `no-runtime` passes →
  // red. Drop the Authority check → `no-authority` passes → red. Each failing
  // Verify still deletes the keychain (`always()`).
  test(
    "Verify fails a tag run on each missing property, and the keychain is still deleted",
    () => {
      const cases: readonly [SignerMode, string][] = [
        ["cdhash", "the designated requirement is a code hash"],
        ["wrong-identifier", "not the expected identifier"],
        ["no-runtime", "no hardened runtime"],
        ["no-authority", "not signed by a Developer ID Application certificate"],
        ["no-timestamp", "no secure timestamp"],
      ];
      for (const [mode, message] of cases) {
        // Only Verify and the cleanup, from the state the earlier steps leave: the
        // full job is the tag test's, and five full runs time out under load.
        const run = simulateMacosHelpers(job(), TAG, {
          signer: mode,
          seeded: true,
          steps: (name) => name.startsWith("Verify ") || name === "Delete the signing keychain",
        });
        expect({ mode, failedStep: run.failedStep }).toEqual({
          mode,
          failedStep: "Verify the Developer ID signatures (v* tag only)",
        });
        expect({ mode, said: run.output.includes(message) }).toEqual({ mode, said: true });
        expect({ mode, last: run.calls.at(-1) }).toEqual({
          mode,
          last: "security delete-keychain",
        });
      }
    },
    SIM_TIMEOUT_MS,
  );
});
