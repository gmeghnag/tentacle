/**
 * Scrub secret-bearing variables from an environment before it is handed to a
 * spawned child (a shell command, an MCP server subprocess). Without this a
 * model-driven `echo $TENTACLE_MODEL_API_KEY` — or any child process — can read
 * the user's keys straight out of its inherited environment, which redaction of
 * tool *output* never catches.
 *
 * A denylist (drop anything that looks like a secret) rather than an allowlist,
 * so ordinary vars a child needs (PATH, HOME, LANG, …) still pass through.
 */
const SENSITIVE_KEY =
  /(API[_-]?KEY|ACCESS[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE[_-]?KEY|AUTH|TLS[_-]?(KEY|CERT|CA))/i;

/** Whether an environment variable name looks like it carries a secret. */
export function isSensitiveEnvKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/**
 * Set by tentacle per child, never inherited: a stale value from the parent
 * would point a non-package hook or MCP server at some package
 * (docs/feat/hook-env-dirs.md).
 */
const PER_CHILD_KEYS = new Set(["TENTACLE_PACKAGE_DIR"]);

/**
 * Windows looks a plain command name (`git`, an MCP `command`) up in the CURRENT
 * folder before `PATH`, unless this variable is set; its value does not matter.
 * `cmd.exe` follows it too, and runs every `.cmd`/`.bat` by looking its name up
 * AGAIN, so the program must be STARTED with it as well (measured,
 * docs/fix/compiled-autoload.md). A name with a `\`, an absolute path and the
 * `PATHEXT` extensions work the same with or without it.
 */
const PATH_ONLY_VARIABLE = "NoDefaultCurrentDirectoryInExePath";
/** Our value, to tell it from one the person set. */
const PATH_ONLY_OURS = "tentacle";

/**
 * From here on this process finds plain command names in `PATH` only: a project
 * must not supply the `git` tentacle starts. Called once, first thing in `main`,
 * so it covers every spawn of every module and the worker. A no-op off Windows
 * (no POSIX spawn looks in the current folder) and where the person set it.
 *
 * A spawn of a plain name must pass `env` (`process.env` or made from it): with
 * none, Bun hands the child the environment of the START, without this.
 */
export function findCommandsInPathOnly(
  platform: string,
  env: Record<string, string | undefined>,
): void {
  if (platform === "win32" && env[PATH_ONLY_VARIABLE] === undefined) {
    env[PATH_ONLY_VARIABLE] = PATH_ONLY_OURS;
  }
}

/**
 * Is this variable the one WE set? A person's shell is started without it
 * (`shellEnv`): what they type there, and their batch files that call a
 * neighbour by name, work as in their own terminal.
 */
export function isOwnPathOnlyVariable(name: string, value: string | undefined): boolean {
  return name === PATH_ONLY_VARIABLE && value === PATH_ONLY_OURS;
}

/** A copy of `env` with secret-looking and per-child keys (and `undefined` values) removed. */
export function scrubSensitiveEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || isSensitiveEnvKey(key) || PER_CHILD_KEYS.has(key)) {
      continue;
    }
    out[key] = value;
  }
  return out;
}
