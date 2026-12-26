/**
 * Runs the REAL `run` scripts of build.yml's `macos-helpers` job, in order, with
 * fake `bun` / `codesign` / `security` / `lipo` / `openssl` / `base64` on PATH
 * (docs/feat/desktop-helper-signing.md, review round 2). It evaluates the few
 * expressions the job uses — the `environment`, each step's `if` and `env` — for a
 * given `github.ref`, so a test sees which branch a tag run actually TAKES, not
 * which substrings the file contains. An expression it does not know throws: a
 * changed condition must be taught here, never silently treated as true.
 *
 * GitHub semantics modelled: environment secrets reach the job only when its
 * `environment` evaluates to `release`; a step with no `if` runs only while no
 * earlier step failed; `always()` runs regardless; the shell is
 * `bash --noprofile --norc -eo pipefail` (GitHub's `bash` default).
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface SimStep {
  readonly name?: string;
  readonly if?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
}

export interface SimJob {
  readonly environment?: unknown;
  readonly steps?: readonly SimStep[];
}

/** What the fake codesign reports for `-d -r-` / `-dv…` (`good` = a Developer ID release build). */
export type SignerMode =
  | "good"
  | "cdhash"
  | "wrong-identifier"
  | "no-runtime"
  | "no-authority"
  | "no-timestamp";

export interface SimResult {
  /** The first step that failed (undefined = the job succeeded). */
  readonly failedStep: string | undefined;
  /** Every step's stdout + stderr, in order (what the job log would show). */
  readonly output: string;
  /** One line per fake-tool call: `bun …`, `codesign …`, `security …`. */
  readonly calls: readonly string[];
}

/** The three environment secrets, as recognisable sentinel values. */
export const SENTINEL_SECRETS: Readonly<Record<string, string>> = {
  MACOS_DEVID_P12_BASE64: "SENTINEL-P12-BLOB",
  MACOS_DEVID_P12_PASSWORD: "SENTINEL-P12-PASSWORD",
  MACOS_DEVID_IDENTITY: "SENTINEL-SIGNING-IDENTITY",
};

const STARTS_WITH = /^startsWith\(github\.ref, '([^']*)'\)$/;
const ENV_EXPR = /^\$\{\{ startsWith\(github\.ref, '([^']*)'\) && '([^']+)' \|\| '' \}\}$/;

/** A job's `environment` for this ref (`''` = none). */
export function evalEnvironment(value: unknown, ref: string): string {
  if (value === undefined) return "";
  const m = typeof value === "string" ? ENV_EXPR.exec(value) : null;
  if (m === null) throw new Error(`sim: unknown environment expression ${String(value)}`);
  return ref.startsWith(m[1] ?? "\0") ? (m[2] ?? "") : "";
}

/** A step `if` (bare expression): true when the step should run. */
function evalIf(condition: string | undefined, ref: string, failed: boolean): boolean {
  if (condition === undefined) return !failed;
  if (condition === "always()") return true;
  const m = STARTS_WITH.exec(condition);
  if (m === null) throw new Error(`sim: unknown step condition ${condition}`);
  return !failed && ref.startsWith(m[1] ?? "\0");
}

/** A step `env` value: a literal, or one `${{ … }}` the sim knows. */
function evalEnvValue(value: string, ref: string, secrets: Record<string, string>): string {
  const m = /^\$\{\{ (.*) \}\}$/.exec(value);
  if (m === null) return value;
  const expr = m[1] ?? "";
  const secret = /^secrets\.([A-Z0-9_]+)$/.exec(expr);
  if (secret !== null) return secrets[secret[1] ?? ""] ?? "";
  const starts = STARTS_WITH.exec(expr);
  if (starts !== null) return ref.startsWith(starts[1] ?? "\0") ? "true" : "false";
  throw new Error(`sim: unknown env expression ${value}`);
}

const FAKE_BUN = `#!/bin/sh
echo "bun $*" >> "$SIM_CALLS"
mkdir -p dist
case "$2" in
  voice:build) printf '#!/bin/sh\\necho "tentacle-voice 0.0.0 protocol 4"\\n' > dist/tentacle-voice; chmod +x dist/tentacle-voice ;;
  desktop:build) printf '#!/bin/sh\\ncase "$1" in --version) echo "tentacle-desktop 0.0.0 protocol 6" ;; --shot-program) echo "aaaa bbbb" ;; esac\\n' > dist/tentacle-desktop; chmod +x dist/tentacle-desktop ;;
esac
`;

const FAKE_CODESIGN = `#!/bin/sh
echo "codesign $*" >> "$SIM_CALLS"
f=""; verbose=1; req=0
for a in "$@"; do
  case "$a" in
    --verify) exit 0 ;;
    -r-) req=1 ;;
    -dvv|-dvvv|--verbose=2|--verbose=3|--verbose=4) verbose=2 ;;
  esac
  f="$a"
done
case "$f" in *voice*) id=dev.tentacle.voice ;; *) id=dev.tentacle.desktop ;; esac
[ "$SIM_SIGNER" = wrong-identifier ] && id=dev.tentacle.other
echo "Executable=$f" >&2
if [ "$req" = 1 ]; then
  if [ "$SIM_SIGNER" = cdhash ]; then echo '# designated => cdhash H"0000000000000000000000000000000000000000"'; exit 0; fi
  echo "designated => identifier \\"$id\\" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = SIMTEAM"
  exit 0
fi
echo "Identifier=$id" >&2
flags="0x10000(runtime)"; [ "$SIM_SIGNER" = no-runtime ] && flags="0x0(none)"
echo "CodeDirectory v=20500 size=1 flags=$flags hashes=1+1 location=embedded" >&2
if [ "$verbose" = 2 ]; then
  if [ "$SIM_SIGNER" = no-authority ]; then echo "Authority=Apple Development: SIM (SIMTEAM)" >&2
  else echo "Authority=Developer ID Application: SIM (SIMTEAM)" >&2; fi
  echo "Authority=Developer ID Certification Authority" >&2
  echo "Authority=Apple Root CA" >&2
fi
[ "$SIM_SIGNER" = no-timestamp ] || echo "Timestamp=26 Dec 2026 at 10:00:00" >&2
echo "Runtime Version=26.0.0" >&2
`;

const FAKE_SECURITY = `#!/bin/sh
echo "security $1" >> "$SIM_CALLS"
case "$1" in
  create-keychain) for a in "$@"; do last="$a"; done; : > "$last" ;;
  delete-keychain) rm -f "$2" ;;
  find-identity) echo "  1) 0000000000000000000000000000000000000000 \\"$SIM_KEYCHAIN_IDENTITY\\"" ;;
  list-keychains) echo '    "/Users/runner/Library/Keychains/login.keychain-db"' ;;
esac
exit 0
`;

const FAKES: Readonly<Record<string, string>> = {
  bun: FAKE_BUN,
  codesign: FAKE_CODESIGN,
  security: FAKE_SECURITY,
  lipo: '#!/bin/sh\necho "x86_64 arm64"\n',
  openssl: "#!/bin/sh\necho 0123456789abcdef0123456789abcdef0123456789abcdef\n",
  base64: "#!/bin/sh\ncat > /dev/null\n",
};

/**
 * Start the job part-way (cheaper: each step is a `bash` spawn, and the parallel
 * gate is loaded). `steps` names the steps to run (the others are not run at
 * all); `seeded` lays down what the skipped earlier steps would have left — the
 * two release assets in `dist/` and the temporary keychain — so a later step
 * runs against the same state as in a full run.
 */
export interface SimOptions {
  readonly signer?: SignerMode;
  readonly steps?: (name: string) => boolean;
  readonly seeded?: boolean;
}

/** Run the job for `ref`; secrets reach it only through the `release` environment. */
export function simulateMacosHelpers(
  job: SimJob,
  ref: string,
  options: SimOptions = {},
): SimResult {
  const signer = options.signer ?? "good";
  const root = mkdtempSync(join(tmpdir(), "macos-helpers-sim-"));
  try {
    const bin = join(root, "bin");
    const work = join(root, "work");
    const runnerTemp = join(root, "runner-temp");
    for (const dir of [bin, work, runnerTemp]) mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(FAKES)) {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    }
    const callsFile = join(root, "calls.log");
    writeFileSync(callsFile, "");
    if (options.seeded === true) {
      mkdirSync(join(work, "dist"), { recursive: true });
      for (const asset of ["tentacle-voice-darwin", "tentacle-desktop-darwin"]) {
        writeFileSync(join(work, "dist", asset), "#!/bin/sh\n");
      }
      writeFileSync(join(runnerTemp, "tentacle-signing.keychain-db"), "");
    }
    const secrets: Record<string, string> =
      evalEnvironment(job.environment, ref) === "release" ? { ...SENTINEL_SECRETS } : {};
    let failedStep: string | undefined;
    let output = "";
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (step.run === undefined) continue;
      if (options.steps !== undefined && !options.steps(step.name ?? "")) continue;
      if (!evalIf(step.if, ref, failedStep !== undefined)) continue;
      const env: Record<string, string> = {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: root,
        RUNNER_TEMP: runnerTemp,
        GITHUB_ENV: join(root, "github-env"),
        SIM_CALLS: callsFile,
        SIM_SIGNER: signer,
        SIM_KEYCHAIN_IDENTITY: SENTINEL_SECRETS.MACOS_DEVID_IDENTITY ?? "",
      };
      for (const [key, value] of Object.entries(step.env ?? {})) {
        env[key] = evalEnvValue(value, ref, secrets);
      }
      const script = join(root, `step-${index}.sh`);
      writeFileSync(script, step.run);
      const done = Bun.spawnSync(["bash", "--noprofile", "--norc", "-eo", "pipefail", script], {
        cwd: work,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      output += done.stdout.toString() + done.stderr.toString();
      if (done.exitCode !== 0 && failedStep === undefined) failedStep = step.name ?? `#${index}`;
    }
    const calls = readFileSync(callsFile, "utf8").split("\n").filter(Boolean);
    return { failedStep, output, calls };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
