import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Structural test guard (AGENTS.md §6): no test may reach a real cluster or
 * container engine because of the developer's shell. `bunfig.toml` preloads
 * `scripts/test-preload.ts`, which applies this before ANY test file loads:
 *
 * - every `TENTACLE_*` variable is deleted (tests set their own via `withEnv`);
 * - endpoint variables (`KUBECONFIG`, `DOCKER_HOST`, `CONTAINER_HOST`) point at
 *   paths that do not exist, so an accidental dial fails loudly;
 * - `HOME` / `USERPROFILE` / `XDG_*` point at an empty temp dir, so
 *   `~/.kube/config`, `~/.docker` and podman discovery find nothing (`USERPROFILE`
 *   is what win32 reads for the profile, and what a spawned child's `homedir()`
 *   takes).
 *
 * - `WT_SESSION` is set, so the TUI's glyph choice (`glyphs.ts`: ASCII on win32
 *   outside Windows Terminal) is the Unicode set on EVERY host: the TUI tests
 *   assert Unicode, and a native Windows runner over ssh has no `WT_SESSION`.
 *   `glyphs.test.tsx` pins the ASCII fallback through `setGlyphHost`, not env.
 * - `CI`, `CONTINUOUS_INTEGRATION` and `CI_*` are deleted, so a CI runner's TUI
 *   renders as an interactive one does (docs/fix/ci-test-green-2.md).
 *
 * Explicit opt-ins keep their own variables (the live tests read them at load):
 * `TENTACLE_K8S_SERVER` (+ `_TOKEN`, `_NAMESPACE`) for live-k8s,
 * `TENTACLE_DOCKER_TESTS=1` (+ every `TENTACLE_DOCKER_*`, the docker client
 * env and `HOME`/`USERPROFILE`) for live-docker, `TENTACLE_SLOW_TESTS=1`, and
 * `TENTACLE_DESKTOP_HELPER` (the path of a REAL `tentacle-desktop`, which turns
 * `desktop-helper-contract.test.ts` from the fake onto that helper).
 * `TENTACLE_POD_IMAGE` / `TENTACLE_ENGINE` are never kept.
 *
 * This only moves `HOME`/`USERPROFILE`; `os.homedir()`, `os.userInfo()` and a
 * default-env child still answer the REAL home. `scripts/test-home-guard.ts`
 * closes those routes, and keeps everything real under the live-docker opt-in
 * (whose decision this returns).
 */
type Env = Record<string, string | undefined>;

const DOCKER_CLIENT_ENV = [
  "DOCKER_HOST",
  "CONTAINER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
  "SSH_AUTH_SOCK",
];

export const NONEXISTENT = "/nonexistent-tentacle-test-guard";

/**
 * The guard's endpoint for an engine: the platform's own LOCAL transport, at a
 * name nothing serves. On win32 that is a named pipe — a `unix://C:\…` host is
 * not `/`-absolute there, so the RESOLVER would refuse it and every CLI test
 * would fail before any dial (docs/feat/windows-containers OD11).
 */
export function guardedEngineUrl(platform: string, engine: "docker" | "podman"): string {
  return platform === "win32"
    ? "npipe:////./pipe/tentacle-test-guard-nonexistent"
    : `unix://${NONEXISTENT}/${engine}.sock`;
}

/**
 * Where the preload creates each test file's scratch (docs/fix/process-tests-parallel-flake.md).
 * POSIX: `/tmp`, never the per-user system temp dir — Bun reads every ancestor
 * directory of a script it runs (and of its cwd) at boot, and a system temp dir
 * with millions of entries made each child boot for a minute. win32: the OS temp
 * dir (no evidence of the problem there).
 */
export function testScratchBase(platform: string): string {
  return platform === "win32" ? tmpdir() : "/tmp";
}

/**
 * The temp dir that goes with a scratch HOME: a SIBLING (`<scratch>-tmp`), never
 * inside it — product code treats "outside the home" as the tmp fallback (e.g.
 * the tool-output spill for a session whose cwd is the home), so a temp dir under
 * HOME would make that fallback land in the home.
 */
export function testTmpDir(scratch: string): string {
  return `${scratch}-tmp`;
}

/**
 * `scratch` is the caller's own empty dir (the preload creates it under
 * `testScratchBase`, plus its `testTmpDir`, and removes both after the file).
 */
export function applyTestEnvGuard(
  env: Env,
  scratch: string,
  platform: string = process.platform,
): { liveDocker: boolean } {
  const keep = new Set<string>();
  if (env.TENTACLE_K8S_SERVER) {
    for (const key of ["TENTACLE_K8S_SERVER", "TENTACLE_K8S_TOKEN", "TENTACLE_K8S_NAMESPACE"])
      keep.add(key);
  }
  if (env.TENTACLE_SLOW_TESTS === "1") keep.add("TENTACLE_SLOW_TESTS");
  // The desktop helper contract is opt-in on a Mac that holds both TCC grants:
  // the variable is BOTH the switch and the path (D2 decision 8).
  if (env.TENTACLE_DESKTOP_HELPER) keep.add("TENTACLE_DESKTOP_HELPER");
  const liveDocker = env.TENTACLE_DOCKER_TESTS === "1";
  if (liveDocker) {
    for (const key of Object.keys(env)) {
      if (key.startsWith("TENTACLE_DOCKER_")) keep.add(key);
    }
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith("TENTACLE_") && !keep.has(key)) delete env[key];
  }
  // A first start with no config file asks 127.0.0.1 for a model server: port 1
  // never answers (AGENTS §9), so no test reaches a real server on this machine;
  // and the model on a first run does not depend on the developer's own keys.
  env.TENTACLE_HOME_PORTS = "1";
  for (const key of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) delete env[key];
  env.KUBECONFIG = `${NONEXISTENT}/kubeconfig`;
  if (!liveDocker) {
    for (const key of DOCKER_CLIENT_ENV) delete env[key];
    env.DOCKER_HOST = guardedEngineUrl(platform, "docker");
    env.CONTAINER_HOST = guardedEngineUrl(platform, "podman");
    env.DOCKER_CONFIG = join(scratch, "docker");
    env.HOME = scratch;
    env.USERPROFILE = scratch;
  }
  // CI mode (exactly `is-in-ci`'s inputs) is removed: the TUI tests assert the
  // interactive renderer, and Ink (no frame while mounted) and `@colors/colors`
  // (colour off) freeze it at import. A test that wants CI mode sets it itself
  // (`withEnv`), and gets it only for code it imports after setting it.
  for (const key of Object.keys(env)) {
    if (key === "CI" || key === "CONTINUOUS_INTEGRATION" || key.startsWith("CI_")) delete env[key];
  }
  // The temp dir, always (also under the live-docker opt-in): every test's
  // `mkdtemp(join(tmpdir(), …))`, and so every child's script and cwd, lands in
  // the private scratch, never in the shared system temp dir.
  if (platform === "win32") {
    env.TEMP = testTmpDir(scratch);
    env.TMP = testTmpDir(scratch);
  } else {
    env.TMPDIR = testTmpDir(scratch);
  }
  env.WT_SESSION = "tentacle-test-guard";
  env.XDG_CONFIG_HOME = join(scratch, "config");
  // git's global file, also under the live-docker opt-in (which keeps HOME): a
  // test that writes git's global configuration never reaches the person's
  // (docs/fix/compiled-autoload.md, fix round 4). A test that needs one of its
  // own passes it to its child in `env`, never by changing this.
  env.GIT_CONFIG_GLOBAL = join(scratch, "gitconfig");
  env.XDG_RUNTIME_DIR = join(scratch, "run");
  return { liveDocker };
}
