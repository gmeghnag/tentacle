/**
 * The I/O layer: locate the config directory, scaffold it on first run, read
 * and validate `config.jsonc` + `PROMPT.md`, then merge via the pure
 * `resolveConfig` and, if needed, resolve the API key by running
 * `apiKeyCommand`. The secret is only ever held in memory and never logged.
 */
import {
  link as fsLink,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { expandHomeTilde, withHiddenWindow } from "@tentacle/core";
import { requirePosixShell, shellArgv, shellEnv } from "@tentacle/exec/shell";
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser";
import {
  type DecisionConfig,
  type DecisionPlan,
  decisionKeysSet,
  planDecision,
} from "./decision-config.ts";
import {
  AGENTS_FILENAME,
  CONFIG_FILENAME,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_BASE_URL,
  DEFAULT_PROVIDER,
  DEFAULT_SYSTEM_PROMPT,
  FORMER_DEFAULT_SYSTEM_PROMPTS,
  MAX_AGENT_TASK_DESCRIPTION_BYTES,
  PROMPT_FILENAME,
} from "./defaults.ts";
import { HOME_PORTS, firstRunConfig } from "./home-probe.ts";
import { type ProjectHooks, discoverProjectHooks } from "./hooks-scan.ts";
import {
  type PublishedModels,
  type ResolvedModel,
  pickSamplingExtra,
  publishedModelNames,
  withMainEntry,
} from "./models.ts";
import { type RefusedConfigKey, foreignConfigReason } from "./own-config.ts";
import {
  type PackageHook,
  type PackageInfo,
  escapingSymlink,
  mergePackageContributions,
  scanPackages,
} from "./packages.ts";
import { applyProfile } from "./profile.ts";
import {
  type LoweredProvider,
  type LoweredProviders,
  type ProviderKey,
  interpolateProviderKeys,
  isLocalURL,
  lowerProviders,
  mainProviderName,
  readModelText,
  usesOldModelShape,
} from "./providers.ts";
import {
  type ApiKeySource,
  type Env,
  type ResolvedConfig,
  agentsMdEnabled,
  composeSystemPrompt,
  resolveConfig,
  skillsEnabled,
} from "./resolve.ts";
import type { FileConfig } from "./schema.ts";
import { materializeBuiltinSkills, scanSkills, skillRoots } from "./skills-scan.ts";
import { type SkillInfo, catalogCapDiagnostic, mergeSkills, slashCapDiagnostic } from "./skills.ts";
import { type IgnoredConfigKey, parseConfigTolerant } from "./unknown-keys.ts";

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/** Runs a shell command and returns its stdout. Injectable for tests. */
export type CommandRunner = (command: string, signal?: AbortSignal) => Promise<string>;

/** How long a key command may run with no terminal to answer it (the relay's launcher waits 60 s). */
const NO_TERMINAL_KEY_TIMEOUT_MS = 10_000;

/**
 * The user's config file, parsed, validated and with the selected profile folded
 * over it — and NOTHING else: no scaffold, no prompt file, no key command
 * (docs/feat/tui-light-theme.md Q6). `loadConfig` calls this, so the parse stays
 * in one place; `connect` calls it alone, because it needs `tui.theme` and has no
 * model config to build.
 */
export async function readFileConfig(options: {
  readonly env?: Env;
  readonly configDir?: string;
  readonly profile?: string;
}): Promise<FileConfig> {
  const env = options.env ?? process.env;
  const home = env.HOME ?? homedir();
  const configDir = resolveConfigDir(options.configDir, env, home);
  const configPath = join(configDir, CONFIG_FILENAME);
  const { config: parsedFile } = await readAndValidateConfigFile(configPath);
  const profile = options.profile ?? (env.TENTACLE_PROFILE || undefined);
  const applied = applyProfile(parsedFile, profile);
  if (!applied.ok) {
    throw new ConfigError(`${configPath}: ${applied.reason}`);
  }
  return applied.config;
}

/**
 * Read + JSONC-parse + validate the config file at `configPath`. A missing file is
 * `{}`; anything unreadable is a `ConfigError` naming the file and the first
 * issue. Shared by `loadConfig` and `readFileConfig`.
 */
async function readAndValidateConfigFile(
  configPath: string,
  lenient = false,
): Promise<{ readonly config: FileConfig; readonly ignored: readonly IgnoredConfigKey[] }> {
  let text: string;
  try {
    text = await readFile(configPath, "utf8");
  } catch (error) {
    // No file at all is an empty config. A name that is there but cannot be read
    // (a link to nothing, no permission) stops the start: running on the built-in
    // defaults would silently pick another server, and writing through the link
    // would put a file where the user pointed it (S3-C C1).
    const known = await entryExists(configPath);
    if ((error as { code?: string }).code === "ENOENT" && !known) {
      return { config: {}, ignored: [] };
    }
    // A command that reads no model setting (a pod daemon: `ps`, `rm`, ...) keeps
    // the old answer: it needs nothing from this folder (review round 1, 3).
    if (lenient) {
      return { config: {}, ignored: [] };
    }
    // `exists` only when lstat saw the name (a link to nothing); else it is unknown.
    throw new ConfigError(`${configPath} ${known ? "exists but " : ""}cannot be read`);
  }
  const raw = parseConfigFile(text, configPath);
  // An unknown key that is not a typo is ignored and reported (unknown-keys.ts):
  // a file written for a newer tentacle still starts.
  const parsed = parseConfigTolerant(raw);
  if (!parsed.ok) {
    throw new ConfigError(`Invalid ${configPath}: ${parsed.issues[0]?.message ?? "unknown"}`);
  }
  return { config: parsed.config, ignored: parsed.ignored };
}

/** What a model server answered when asked for its models (S3-A). */
export type ModelDiscovery =
  | {
      readonly kind: "ok";
      readonly ids: readonly string[];
      /** The id to use: the loaded one on a local server, else the first. */
      readonly id?: string;
    }
  | { readonly kind: "unreachable" };

/** Asks a server which models it has (the CLI passes `listModels`: `config` never imports `providers`). */
export type ModelResolver = (server: {
  readonly kind: "openai" | "anthropic";
  readonly baseURL: string;
  readonly apiKey?: string;
}) => Promise<ModelDiscovery>;

export interface LoadConfigOptions {
  readonly env?: Env;
  /**
   * Re-load a PROFILE from the start-time copy instead of the file on disk
   * (docs/feat/model-providers-s4.md S4-OD2): the parsed file as read at start,
   * the provider `${VAR}` values the start saw, and only the key answers that
   * SUCCEEDED then. Nothing is read (no scaffold, no home probe) and no key
   * command ever runs: an unknown command is a rejection, never a spawn.
   * `TENTACLE_MODEL`/`TENTACLE_PROFILE` are dropped from `env` (the chosen
   * profile decides). The provider's server may still be asked (`resolveModel`).
   */
  readonly startCopy?: ProfileSource;
  /**
   * The port check of a first run (S3-C): which port a model server answers on,
   * else undefined. Only a model command with NO config file calls it, and only
   * when the caller passed it (the CLI does; a test injects its own). Absent: no
   * request is made and `home` gets the first port.
   */
  readonly probeHome?: () => Promise<number | undefined>;
  /** Explicit config directory (overrides env / XDG / `~/.config`). */
  readonly configDir?: string;
  /** Launch directory, used as the default workspace. */
  readonly cwd?: string;
  /** Create the config dir + template files when missing (default `true`). */
  readonly scaffold?: boolean;
  /** How to run `apiKeyCommand` (default: `/bin/sh -c` via `Bun.spawn`). */
  readonly runCommand?: CommandRunner;
  /** The profile to apply (`--profile`); beats `TENTACLE_PROFILE`. */
  readonly profile?: string;
  /** The model id (`--model`), on the active profile's endpoint; beats `TENTACLE_MODEL`. */
  readonly model?: string;
  /**
   * The local session modes (docs/feat/model-switch.md D6): a `model` that names
   * a `models` entry (of the active profile) makes that entry the run's main
   * model, connection and all, instead of a model id.
   */
  readonly modelEntry?: true;
  /**
   * A load that needs no key: a pod daemon's (`serve --model-proxy`,
   * `--resident-status`, `--resident-stop`) and a command that never calls a
   * model (`ps`, `rm`, `hooks`, `package`: `modeUsesModel`,
   * docs/fix/key-commands-only-for-model-commands.md). It neither runs `apiKeyCommand` nor reads
   * `agentTaskDescriptionFile`, the values the laptop decides that could fail a
   * load, so neither runs code in a pod nor stops the daemon for something it
   * never uses (docs/feat/config-carry.md).
   */
  readonly podDaemon?: boolean;
  /**
   * A process with no terminal: the detached relay, which serves the pod's
   * named model calls (docs/feat/models-map-pod.md D6). The main key as usual.
   * Of the entries, only the PUBLISHED ones run their command, each bounded by
   * `timeoutMs`; one that fails, is empty or runs out of time leaves that entry
   * keyless (the laptop then refuses the name) and is told to `report`, never
   * stopping the load: nobody is there to answer a prompt.
   */
  readonly modelKeysNoTerminal?: {
    readonly report: (name: string, line: string) => void;
    readonly timeoutMs?: number;
  };
  /**
   * A start where `/model` works (the local TUI and the daemon,
   * docs/feat/model-providers.md D3/OD7): every provider's `apiKeyCommand` runs,
   * even one no turn uses, all at once and before Ink. A failure there marks
   * that provider "no key" and never stops the start. Off elsewhere (a `run`,
   * `-p`, `ps`): a provider nobody uses costs no command.
   */
  readonly otherProviderKeys?: true;
  /**
   * A main model that names a PROVIDER (`"model": "home"`) has no id yet: this
   * asks the provider's server (docs/feat/model-providers-s3b.md A2). Absent
   * (a pod daemon, a relay, `ps`): nothing is asked and the id stays empty.
   */
  readonly resolveModel?: ModelResolver;
}

/**
 * The start-time copy a live profile switch is prepared from
 * (docs/feat/model-providers-s4.md D2): plain data, structured-clone safe, in
 * memory only. Carried by a config where `/model` works (the worker, `serve`),
 * so a prepared profile reads neither the file nor the environment again and
 * runs no key command.
 */
export interface ProfileSource {
  /** The config file parsed and validated at start, BEFORE `${{VAR}}` interpolation. */
  readonly file: FileConfig;
  /** The `${VAR}` → value pairs the start resolved, for every provider variable. */
  readonly variables: Readonly<Record<string, string>>;
  /** `apiKeyCommand` → output, for the commands that SUCCEEDED at start only. */
  readonly keyAnswers: Readonly<Record<string, string>>;
  /** The launch directory the start resolved AGENTS.md and skills against. */
  readonly launchCwd: string;
}

export interface TentacleConfig {
  readonly provider: ResolvedConfig["provider"];
  readonly baseURL: string;
  readonly model: string;
  /** Whether a model names each session (default false; on a pod always the laptop's, carried). */
  readonly autoTitle: boolean;
  /** The model id that names sessions when `autoTitle`; unset → `model`. */
  readonly titleModel?: string;
  /** The ALIAS `titleModel` names, when it is one (new shape): the title's own provider. */
  readonly titleAlias?: string;
  readonly cwd: string;
  readonly maxIterations: number;
  readonly contextWindow: number;
  /** The recovery ladder's compaction step (on a pod: its own file, else the laptop's, carried). */
  readonly context: ResolvedConfig["context"];
  /** Tell the model how full its context is (on a pod: its own env and file, else the laptop's, carried). */
  readonly contextAwareness: ResolvedConfig["contextAwareness"];
  /** The model's `context_reset` tool and its cap (on a pod: its own env and file, else the laptop's, carried). */
  readonly contextReset: ResolvedConfig["contextReset"];
  /** Smart compaction of the model's copy (on a pod: its own file, else the laptop's, carried). */
  readonly contextPrune: ResolvedConfig["contextPrune"];
  /** Whether the agent is offered `move_session` (docs/feat/session-hop.md D9). */
  readonly sessionHop: ResolvedConfig["sessionHop"];
  /** Whether the agent is offered `workload_shell` (docs/fix/workload-shell-live.md). */
  readonly workloadShell: ResolvedConfig["workloadShell"];
  /** Whether `serve` offers container previews (docs/feat/container-apps-devices.md). */
  readonly previews: ResolvedConfig["previews"];
  /** The apps the read-only desktop tools never capture (docs/feat/desktop-control-d1.md). */
  readonly desktop: ResolvedConfig["desktop"];
  /** The browser plugin's settings (browser-asks-simplify R2-4); the desktop reads none. */
  readonly browser: ResolvedConfig["browser"];
  /** Whether the agent may publish session apps, and where (docs/feat/session-apps-publish.md). */
  readonly apps: ResolvedConfig["apps"];
  /** This host's limits on the agent's scheduled wakes (docs/feat/cron-tool.md D3). */
  readonly schedules: ResolvedConfig["schedules"];
  readonly maxTokens?: number;
  /** `model.temperature`: sampling temperature, 0–2. Unset sends nothing. */
  readonly temperature?: number;
  /** `model.topP`: nucleus sampling, 0–1. Unset sends nothing. */
  readonly topP?: number;
  /** `model.topK` (docs/feat/model-sampling-params.md): `top_k`, ≥ 1. Unset sends nothing. */
  readonly topK?: number;
  /** `model.minP`: `min_p`, 0–1. Unset sends nothing. */
  readonly minP?: number;
  /** `model.presencePenalty`: `presence_penalty`, −2–2. Unset sends nothing. */
  readonly presencePenalty?: number;
  /** `model.frequencyPenalty`: `frequency_penalty`, −2–2. Unset sends nothing. */
  readonly frequencyPenalty?: number;
  /** `model.repetitionPenalty`: `repetition_penalty`, > 0. Unset sends nothing. */
  readonly repetitionPenalty?: number;
  /** `model.reasoningEffort`: how hard a reasoning model thinks. Unset sends nothing. */
  readonly reasoningEffort?: "off" | "low" | "medium" | "high";
  /**
   * `model.maxImageBytes`: raw bytes one image may have on this model's wire
   * (docs/feat/attachments-core.md, review H1). Unset → the provider's default.
   */
  readonly maxImageBytes?: number;
  /**
   * `model.images`: whether this model takes images at all
   * (docs/feat/attachments-prompt.md D4). Unset → the provider's default.
   */
  readonly images?: boolean;
  /** `model.imageDetail` (docs/feat/image-view.md D6). Unset → `auto`. */
  readonly imageDetail?: "auto" | "low" | "high";
  /** `model.imageTokens` (docs/feat/image-view.md D7). Unset → the provider's estimate. */
  readonly imageTokens?: number;
  readonly systemPrompt: string;
  /** The identity part of `systemPrompt`: with `agentsMdContent`, what a recompose needs. */
  readonly promptIdentity: string;
  /** The AGENTS.md text read at start, whether or not it was folded into `systemPrompt`. */
  readonly agentsMdContent?: string;
  /** `systemPromptEnvironment`: state this process's `cwd` and platform to the model. */
  readonly systemPromptEnvironment: boolean;
  readonly subagentsEnabled: boolean;
  readonly subagentMaxIterations: number;
  /** Sub-agent token budget for its whole life (prompt + completion, summed); a positive integer or -1 (unlimited). */
  readonly subagentMaxTokens: number;
  /** How a parent's `agent_task` calls may overlap (read by `feat/parallel-agents`; on a pod the laptop's, carried). */
  readonly subagentExecution: ResolvedConfig["subagentExecution"];
  /** At most this many sub-agents at once (read by `feat/parallel-agents`; on a pod the laptop's, carried). */
  readonly subagentMaxParallel: number;
  /** May a running background sub-agent message the agent (docs/feat/agent-message-two-way.md; carried, pinned). */
  readonly subagentsTwoWay: boolean;
  /** A custom `agent_task` description, resolved (read by `feat/parallel-agents`; on a pod the laptop's, carried). */
  readonly agentTaskDescription?: string;
  /**
   * The `models` entries, keys resolved (docs/feat/models-map.md). Laptop/serve
   * only: never carried to a pod, never printed; a pod daemon runs no key command.
   */
  readonly models: Readonly<Record<string, ResolvedModel>>;
  /** `subagents.types.<type>.model`: type → `models` name. */
  readonly subagentModels: Readonly<Record<string, string>>;
  /** `subagents.selectableModels` (`[]` = off). */
  readonly selectableModels: readonly string[];
  /** `harnesses.<name>`, defaults filled (docs/feat/subagent-harness-runners.md); laptop/serve only. */
  readonly harnesses: ResolvedConfig["harnesses"];
  /**
   * Over the model tunnel: what the laptop published (docs/feat/models-map-pod.md).
   * Never loaded from a file: only the laptop's carried settings set it.
   */
  readonly publishedModels?: PublishedModels;
  /**
   * Every provider of a new-shape file, including one with no alias
   * (docs/feat/model-providers.md D3: its key file is hidden from a container
   * too). Empty for an old-shape file, which keeps the old list.
   */
  readonly providers: Readonly<Record<string, LoweredProvider>>;
  /**
   * Every provider's key, in memory, for asking each server its models
   * (docs/feat/model-providers-s2.md D1): the file/`${VAR}` value, and where
   * `/model` works its `apiKeyCommand` output too. Absent otherwise (a pod, a
   * relay, `-p`): those never ask a server. Never written anywhere — nothing
   * serialises the whole config, and a pod gets published model names only.
   */
  readonly providerKeys?: Readonly<Record<string, string>>;
  /** The file states models in the old shape (D6: one notice at start). */
  readonly oldShape?: true;
  /**
   * Unknown keys of the file that were ignored (written for a newer tentacle?):
   * one start-up notice. Absent when there are none (unknown-keys.ts).
   */
  readonly ignoredConfigKeys?: readonly IgnoredConfigKey[];
  /**
   * Keys that were set and NOT applied, because this file may not be the person's own
   * (feat/desktop-whole-pc P4 c): one start-up notice each. Absent when there are none.
   */
  readonly refusedConfigKeys?: readonly RefusedConfigKey[];
  /**
   * The decision guard's endpoint (docs/feat/decision-guard.md D4): present only
   * when set in the person's own file, valid, and its key resolved. Laptop only:
   * never carried to a pod, a pod image or the ACP editor.
   */
  readonly decision?: DecisionConfig;
  /** Set when `decision.*`/`guard.*` were set but not usable («guardrail unavailable»). */
  readonly decisionUnavailable?: "foreign" | "invalid";
  /** The `${VAR}` NAME when the main key came from a provider's `"${NAME}"` (never the value). */
  readonly apiKeyVariable?: string;
  /** The `models` entry the run started on (`--model <entry>`); never carried to a pod. */
  readonly mainEntry?: string;
  /**
   * The provider the main model names while its id is UNKNOWN (`model` is `""`):
   * the server has not said which model to use. Absent once known.
   */
  readonly mainProvider?: string;
  /** How many models the provider's server listed when it chose this run's id (one notice). */
  readonly mainProviderModels?: number;
  /**
   * The provider the main model NAMED, known or not (`"model": "home"`): what a
   * daemon this run starts is given (`--model home`) when `--model` chose it,
   * never the discovered id, which it would look up on its own main provider.
   */
  readonly namedProvider?: string;
  /** `namedProvider` came from `--model` (not the file, profile or environment). */
  readonly namedByFlag?: true;
  /** Why it is unknown: the server did not answer, or listed no model. Absent: not asked. */
  readonly mainProviderAnswer?: "unreachable" | "empty";
  readonly maxInlineOutputChars: number;
  /** Days a spilled tool output is kept; `<= 0` = never swept. */
  readonly toolOutputRetentionDays: number;
  readonly redactSecrets: boolean;
  readonly summarizeLargeOutput: boolean;
  readonly dedupOutput: boolean;
  readonly tabulateJson: boolean;
  readonly autoWake: boolean;
  /** How a round's tool calls may overlap (on a pod: its own env and file, else the laptop's, carried). */
  readonly toolExecution: ResolvedConfig["toolExecution"];
  /**
   * Where `fs_write` may write besides the project, `~` expanded
   * (docs/feat/write-tmpdir.md). Daemon-side; NOT carried to a pod.
   */
  readonly writableDirs: readonly string[];
  /**
   * Built-in tools `tools.enabled` switches off (docs/feat/tool-toggles.md):
   * sorted names, groups expanded. Seeds every session this config creates.
   */
  readonly disabledTools: readonly string[];
  /** `tools.enabled` as written (merged profile), for the `true`-has-no-effect notices. */
  readonly toolsEnabled?: Readonly<Record<string, boolean>>;
  /** `skills.builtin` as written (merged profile): the built-in skills turned on. */
  readonly builtinSkillsEnabled?: Readonly<Record<string, boolean>>;
  /** The configured default engine of `run`/`attach` (file/profile); absent = unset. */
  readonly engine?: ResolvedConfig["engine"];
  /** The configured network of `run`'s container (file/profile); absent = the engine's default. */
  readonly network?: ResolvedConfig["network"];
  /** The configured `run --rm` default (file/profile); absent = the CLI default (false: kept). */
  readonly rm?: ResolvedConfig["rm"];
  /** `run --detach`'s settings (file/profile); absent = the relay's defaults. */
  readonly detach?: ResolvedConfig["detach"];
  /** The configured workspace-mount hide list (file/profile); absent = the CLI default list. */
  readonly mount?: ResolvedConfig["mount"];
  /** The configured TUI palette (file or profile); absent = `auto` (the TUI probes). */
  readonly tui?: ResolvedConfig["tui"];
  /** Beta display toggles (`beta.*`, file or profile); absent = all off. LAPTOP-ONLY. */
  readonly beta?: ResolvedConfig["beta"];
  /** The laptop's session-log settings (file or profile); absent = defaults (`keepSuperseded` false). */
  readonly sessions?: ResolvedConfig["sessions"];
  /** Voice dictation (file or profile); absent = the defaults in `voice-session.ts`. */
  readonly voice?: ResolvedConfig["voice"];
  /** The mobile relay's settings (file or profile); absent = enabled, `DEFAULT_RELAY_URL`. */
  readonly relay?: ResolvedConfig["relay"];
  /** Push notifications (file or profile); absent = enabled, a 30 s grace. */
  readonly push?: ResolvedConfig["push"];
  /** Live Activities (file or profile); absent = enabled, a 20 s threshold. */
  readonly liveActivity?: ResolvedConfig["liveActivity"];
  /**
   * The configured `apiKeyCommand` (the command, never its output): the CLI
   * hides the key FILE it reads from a workspace mount.
   */
  readonly apiKeyCommand?: string;
  /** The user's hooks, then the enabled packages' (tagged with `source`). */
  readonly hooks: readonly (ResolvedConfig["hooks"][number] | PackageHook)[];
  /** The user's servers plus the packages' (`<pkg>-<server>`; the user's win a clash). */
  readonly mcpServers: ResolvedConfig["mcpServers"];
  /** Enabled, valid installed packages (docs/feat/packages.md), by name. */
  readonly packages: readonly PackageInfo[];
  /** The config's `packages` map (after the profile): `false` = disabled. */
  readonly packagesEnabled: Readonly<Record<string, boolean>>;
  /** The packages' `agents/` dirs, read after `<configDir>/agents` (first wins). */
  readonly packageAgentDirs: readonly string[];
  /** Packages skipped (malformed) and contributions ignored (name clash), for the user. */
  readonly packageDiagnostics: readonly string[];
  readonly apiKey?: string;
  readonly configDir: string;
  readonly configPath: string;
  readonly promptPath: string;
  /** Whether `systemPromptFile` named `promptPath`: then a missing file is an error, not the default. */
  readonly promptFileRequired: boolean;
  /** Whether a per-repo AGENTS.md is folded into the prompt (the start-up decision, kept for a refresh). */
  readonly agentsMdEnabled: boolean;
  /** Whether skills are discovered (the start-up decision, kept for a refresh). */
  readonly skillsEnabled: boolean;
  /** Resolved path of the auto-loaded AGENTS.md, if one was folded into the prompt. */
  readonly agentsPath?: string;
  /**
   * Discovered Agent Skills, after precedence (empty when disabled), including
   * the ones hidden from the model (`disable-model-invocation`). Built once:
   * a new skill needs a restart (or a context reset: `refreshSessionContext`).
   */
  readonly skills: readonly SkillInfo[];
  /** Skill discovery problems (skipped, shadowed, ignored fields) for the user. */
  readonly skillDiagnostics: readonly string[];
  /**
   * The repo's `.agents/hooks.json` hooks (docs/feat/hooks-project-trust.md),
   * absent when none. They run only once the user trusts them.
   */
  readonly projectHooks?: ProjectHooks;
  /** Project hooks files skipped (malformed, unreadable) for the user. */
  readonly projectHooksDiagnostics: readonly string[];
  /**
   * `TENTACLE_PROJECT_DIR` for every hook (docs/feat/hook-env-dirs.md): the
   * repo root (`.git` holder), else the folder of the nearest project hooks
   * file, else `cwd`.
   */
  readonly projectDir: string;
  /** The profile applied from the config file (`--profile` / `TENTACLE_PROFILE`), if any. */
  readonly profile?: string;
  /**
   * The start-time copy a profile is prepared from (S4-OD2), where `/profile`
   * works (the worker, `serve`). Absent everywhere else; never carried.
   */
  readonly profileSource?: ProfileSource;
  readonly sources: ResolvedConfig["sources"] & { readonly apiKey: ApiKeySource };
}

/**
 * The provider `${VAR}` values the start resolved (S4-OD2): the NAME → value
 * pairs a prepared profile interpolates from, so a changed environment is
 * ignored. A variable that had no value is absent (the prepared load sees it
 * missing again, exactly as the start did).
 */
function startVariables(
  keys: Readonly<Record<string, { readonly variable: string; readonly value?: string }>>,
): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const key of Object.values(keys)) {
    if (key.value !== undefined) {
      variables[key.variable] = key.value;
    }
  }
  return variables;
}

function expandTilde(p: string, home: string): string {
  // `~` and `~/x` on POSIX; `~\x` too on win32 (`config/src/load.ts` D4, W2).
  return expandHomeTilde(p, home, process.platform);
}

/** Whether the NAME is there: a link to nothing counts (`pathExists` follows links). */
async function entryExists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write the first-run file without ever replacing anything: a temp file in the
 * folder, then `link` it to the name (fails when the name is taken, and never
 * shows half a file). Where links do not work the `wx` flag does the same job
 * (a crash there leaves half a file: the next start says it is invalid and never
 * overwrites it). The temp file is always deleted. Taken by someone else: theirs
 * stays, and the caller reads it.
 */
export async function writeFirstRun(
  configPath: string,
  configDir: string,
  text: string,
  link: (existing: string, created: string) => Promise<void> = fsLink,
): Promise<void> {
  const temp = join(
    configDir,
    `.${CONFIG_FILENAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await writeFile(temp, text, { encoding: "utf8", flag: "wx" });
  try {
    try {
      await link(temp, configPath);
    } catch (error) {
      if ((error as { code?: string }).code === "EEXIST") {
        return;
      }
      try {
        await writeFile(configPath, text, { encoding: "utf8", flag: "wx" });
      } catch (second) {
        if ((second as { code?: string }).code !== "EEXIST") {
          throw second;
        }
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Find the nearest `AGENTS.md` walking up from `startDir`. Stops at the first
 * hit, at the repo root (a `.git` directory — never escaping the repo), or at
 * the filesystem root; the step bound guards against a symlink loop. Returns
 * the absolute path, or undefined when none is found.
 */
async function findAgentsFile(startDir: string): Promise<string | undefined> {
  let dir = resolvePath(startDir);
  for (let i = 0; i < 40; i++) {
    const candidate = join(dir, AGENTS_FILENAME);
    if (await pathExists(candidate)) {
      return candidate;
    }
    // Reached the repo root without a hit → stop; don't read a parent repo's rules.
    if (await pathExists(join(dir, ".git"))) {
      return undefined;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined; // filesystem root
    }
    dir = parent;
  }
  return undefined;
}

/**
 * Read the identity prompt file. A missing file is `undefined` (the default
 * prompt applies) unless `required` — an explicit `systemPromptFile` — then it
 * is a `ConfigError`.
 *
 * An untouched scaffold of an earlier default is `undefined` too, when the file
 * is the implicit `PROMPT.md`: it is the built-in default of the version that
 * wrote it, not the user's prompt, so the current default applies (in memory —
 * the file is never rewritten; `FORMER_DEFAULT_SYSTEM_PROMPTS`). Matching is
 * exact: an edited file differs by some byte, and an explicit `systemPromptFile`
 * is always the user's.
 */
async function readPromptFile(promptPath: string, required: boolean): Promise<string | undefined> {
  if (await pathExists(promptPath)) {
    const text = await readFile(promptPath, "utf8");
    return !required && FORMER_DEFAULT_SYSTEM_PROMPTS.includes(text) ? undefined : text;
  }
  if (required) {
    throw new ConfigError(`systemPromptFile not found: ${promptPath}`);
  }
  return undefined;
}

/**
 * The nearest AGENTS.md from `startDir` and its text. Best-effort: an
 * unreadable file is no content (it must never fail a start-up or a reset).
 */
async function readAgentsMd(
  startDir: string,
): Promise<{ file: string | undefined; content: string | undefined }> {
  const file = await findAgentsFile(startDir);
  if (!file) {
    return { file, content: undefined };
  }
  try {
    return { file, content: await readFile(file, "utf8") };
  } catch {
    return { file, content: undefined };
  }
}

export interface DiscoverSkillsInput {
  readonly launchCwd: string;
  readonly home: string;
  readonly configDir: string;
  /** Package `skills/` dirs (user scope), after every root the user owns. */
  readonly packageSkillRoots: readonly string[];
  /** Disabled → no I/O at all. */
  readonly enabled: boolean;
}

/**
 * Discover Agent Skills from the launch folder (the same root as AGENTS.md),
 * the user scopes, then the skills that ship inside tentacle. Best-effort like AGENTS.md: problems are diagnostics, never
 * a failure. The one scan shared by start-up (`loadConfig`) and a context reset
 * (`refreshSessionContext`).
 */
export async function discoverSkills(
  input: DiscoverSkillsInput,
): Promise<{ skills: SkillInfo[]; diagnostics: string[] }> {
  if (!input.enabled) {
    return { skills: [], diagnostics: [] };
  }
  const roots = await skillRoots(
    input.launchCwd,
    input.home,
    input.configDir,
    input.packageSkillRoots,
  );
  // Last: the lowest precedence, and the first the catalog cap drops.
  const builtin = await materializeBuiltinSkills(input.configDir);
  if (builtin.root !== undefined) {
    roots.push({ path: builtin.root, scope: "user", builtin: true });
  }
  const scan = await scanSkills(roots);
  const merged = mergeSkills(scan.candidates);
  const diagnostics = [...builtin.diagnostics, ...scan.diagnostics, ...merged.diagnostics];
  for (const capped of [catalogCapDiagnostic(merged.skills), slashCapDiagnostic(merged.skills)]) {
    if (capped) {
      diagnostics.push(capped);
    }
  }
  return { skills: merged.skills, diagnostics };
}

/** The part of a session's context that comes from files, read again. */
export interface RefreshedSessionContext {
  /** The composed system prompt: identity, AGENTS.md, skills catalog. */
  readonly systemPrompt: string;
  readonly skills: readonly SkillInfo[];
  readonly skillDiagnostics: readonly string[];
}

/**
 * Re-read the FILES that make a session's system prompt and skill set —
 * `PROMPT.md` (or env `TENTACLE_SYSTEM_PROMPT`), the nearest `AGENTS.md`, every
 * skill folder (package `skills/` dirs included, even one created since the
 * start) — applying the start-up's SETTINGS (`systemPromptFile`, `loadAgentsMd`,
 * `loadSkills`, the installed-package list) as kept in `config`: `config.jsonc`
 * is not re-read. Same composition as `loadConfig` (`composeSystemPrompt`,
 * `discoverSkills`), so on an unchanged disk it returns exactly
 * `config.systemPrompt` and `config.skills`. Throws `ConfigError` when a
 * required prompt file is gone.
 */
export async function refreshSessionContext(
  config: Pick<
    TentacleConfig,
    | "cwd"
    | "configDir"
    | "promptPath"
    | "promptFileRequired"
    | "agentsMdEnabled"
    | "skillsEnabled"
    | "packages"
  >,
  env: Env = process.env,
): Promise<RefreshedSessionContext> {
  const fromFile = await readPromptFile(config.promptPath, config.promptFileRequired);
  // Same precedence as `resolveConfig`: env > the prompt file > the default.
  const identity = env.TENTACLE_SYSTEM_PROMPT ?? fromFile ?? DEFAULT_SYSTEM_PROMPT;
  const discovered = await rediscoverSkills(config, env);
  const agents = config.agentsMdEnabled ? await readAgentsMd(config.cwd) : undefined;
  const composed = composeSystemPrompt({
    identity,
    agentsMd: agents?.content,
    agentsEnabled: config.agentsMdEnabled,
    skills: discovered.skills,
  });
  return {
    systemPrompt: composed.systemPrompt,
    skills: discovered.skills,
    skillDiagnostics: discovered.diagnostics,
  };
}

/**
 * Re-read every skill folder (package `skills/` dirs included, even one
 * created since the start) with the start-up's SETTINGS as kept in `config`
 * (`loadSkills`, the installed-package list; `config.jsonc` is not re-read):
 * the skills half of `refreshSessionContext`, shared by a context reset and
 * the user's rescan (docs/feat/skills-hot-reload.md). On an unchanged disk it
 * returns exactly `config.skills`.
 */
export async function rediscoverSkills(
  config: Pick<TentacleConfig, "cwd" | "configDir" | "skillsEnabled" | "packages">,
  env: Env = process.env,
): Promise<{ skills: SkillInfo[]; diagnostics: string[] }> {
  // A package's tree is checked again as at start-up (`loadPackage`): one that
  // now holds a symlink out of it (or is gone) contributes no skill. Only
  // when skills are on: off = no I/O, as `discoverSkills`.
  const packageSkillRoots: string[] = [];
  const packageDiagnostics: string[] = [];
  for (const p of config.skillsEnabled ? config.packages : []) {
    let escaping: string | undefined;
    try {
      escaping = await escapingSymlink(p.dir);
    } catch (error) {
      packageDiagnostics.push(
        `package ${p.name}: skills skipped (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    if (escaping !== undefined) {
      packageDiagnostics.push(
        `package ${p.name}: skills skipped (${escaping} points outside the package)`,
      );
      continue;
    }
    // Derived from the package's dir, not the start-up `skillsDir` (which
    // exists only if the folder existed then).
    packageSkillRoots.push(join(p.dir, "skills"));
  }
  const discovered = await discoverSkills({
    launchCwd: config.cwd,
    home: env.HOME ?? homedir(),
    configDir: config.configDir,
    packageSkillRoots,
    enabled: config.skillsEnabled,
  });
  return {
    skills: discovered.skills,
    diagnostics: [...packageDiagnostics, ...discovered.diagnostics],
  };
}

/**
 * The config dir `loadConfig` would use, without loading or scaffolding
 * anything (for commands that need only the dir, e.g. `tentacle update`).
 */
export function configDirFromEnv(env: Env = process.env): string {
  return resolveConfigDir(undefined, env, env.HOME ?? homedir());
}

function resolveConfigDir(override: string | undefined, env: Env, home: string): string {
  if (override) {
    return resolvePath(expandTilde(override, home));
  }
  if (env.TENTACLE_CONFIG_DIR) {
    return resolvePath(expandTilde(env.TENTACLE_CONFIG_DIR, home));
  }
  if (env.XDG_CONFIG_HOME) {
    return resolvePath(expandTilde(env.XDG_CONFIG_HOME, home), "tentacle");
  }
  return join(home, ".config", "tentacle");
}

/** What `foreignConfigReason` judges: the real paths, and the `.env*` files Bun may have loaded. */
async function configOrigin(configDir: string, home: string, env: Env, folders: readonly string[]) {
  const real = (path: string) => realpath(path).catch(() => path);
  // Bun reads the `.env` files of the folder the PROCESS started in.
  const started = [...new Set([folders[0] ?? process.cwd(), process.cwd()])];
  const envFiles: { path: string; text: string }[] = [];
  for (const folder of started) {
    const names = await readdir(folder).catch((): string[] => []);
    for (const name of names.filter((n) => n.startsWith(".env"))) {
      const path = join(folder, name);
      const text = await readFile(path, "utf8").catch(() => undefined);
      if (text !== undefined) envFiles.push({ path, text });
    }
  }
  return {
    configDir,
    realConfigDir: await real(configDir),
    realHome: await real(home),
    defaultDir: join(home, ".config", "tentacle"),
    folders: await Promise.all(folders.map(real)),
    env,
    envFiles,
  };
}

/** A key command that exited non-zero: `message` carries its stderr (strict loads); `code` alone is safe to log. */
class KeyCommandExit extends ConfigError {
  constructor(
    readonly code: number,
    detail: string,
  ) {
    super(`apiKeyCommand exited with code ${code}: ${detail}`);
  }
}

async function defaultRunner(command: string, signal?: AbortSignal): Promise<string> {
  // A `sh` command is POSIX by contract: Git Bash on win32, never PowerShell
  // (docs/feat/windows-shell.md D1) — and a typed refusal where there is none.
  const shell = requirePosixShell();
  const proc = Bun.spawn(
    shellArgv(shell, command),
    withHiddenWindow({
      env: shellEnv(shell, process.env),
      stdout: "pipe",
      stderr: "pipe",
      ...(signal ? { signal } : {}),
    }),
  );
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new KeyCommandExit(code, stderr.trim() || "(no stderr)");
  }
  return stdout;
}

/** A path a config key names: relative to the config dir, absolute, or `~/…`. */
function configRelativePath(value: string, configDir: string, home: string): string {
  const p = expandTilde(value, home);
  return isAbsolute(p) ? p : join(configDir, p);
}

/**
 * The custom `agent_task` description, resolved once at start: the inline text
 * or the file's, trimmed. Empty, over the cap, or an unreadable file →
 * `ConfigError`, in every runtime: a text valid locally never fails only on `run`.
 */
async function resolveAgentTaskDescription(
  subagents: FileConfig["subagents"],
  configDir: string,
  home: string,
  podDaemon: boolean,
): Promise<string | undefined> {
  const check = (raw: string, setting: string): string => {
    const text = raw.trim();
    if (text === "") {
      throw new ConfigError(`${setting} is empty`);
    }
    if (Buffer.byteLength(text) > MAX_AGENT_TASK_DESCRIPTION_BYTES) {
      throw new ConfigError(`${setting} is over ${MAX_AGENT_TASK_DESCRIPTION_BYTES} bytes`);
    }
    return text;
  };
  if (subagents?.agentTaskDescription !== undefined) {
    try {
      return check(subagents.agentTaskDescription, "subagents.agentTaskDescription");
    } catch (error) {
      // The laptop decides this value: it must not be able to kill a pod's daemon.
      if (podDaemon) {
        return undefined;
      }
      throw error;
    }
  }
  if (subagents?.agentTaskDescriptionFile === undefined || podDaemon) {
    return undefined;
  }
  const path = configRelativePath(subagents.agentTaskDescriptionFile, configDir, home);
  const setting = `subagents.agentTaskDescriptionFile (${path})`;
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    throw new ConfigError(
      `${setting} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return check(raw, setting);
}

function parseConfigFile(text: string, path: string): unknown {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const detail = errors
      .map((e) => `${printParseErrorCode(e.error)} at offset ${e.offset}`)
      .join(", ");
    throw new ConfigError(`Failed to parse ${path}: ${detail}`);
  }
  return value ?? {};
}

/**
 * A key command under a deadline. The abort kills the shell; the race is what
 * ends the wait, because a grandchild can keep the pipe the read is awaiting
 * open long after the shell died (docs/feat/models-map-pod.md, Probe 2).
 */
async function runBounded(run: CommandRunner, command: string, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const seconds = Math.max(1, Math.round(timeoutMs / 1000));
      reject(
        new ConfigError(`apiKeyCommand did not finish within ${seconds}s (it may need a terminal)`),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(command, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `models` entries' keys (docs/feat/models-map.md A5, owner Q4): every
 * DISTINCT own command runs once, in parallel, here — before any TUI, like the
 * main key (a prompting command never lands on Ink's screen). The main
 * command's output is reused, never re-run. An inherited entry gets the main
 * model's final key. `run` undefined (a pod daemon load) → no command runs and
 * a command-keyed entry keeps no key (never used over the tunnel). A failure
 * names the entry (sorted first) and carries stderr only, never a key.
 * `noTerminal` (a detached relay): only the published entries' commands run,
 * bounded, and a failure leaves those entries keyless and is reported.
 */
async function resolveModelKeys(
  models: ResolvedConfig["models"],
  main: { readonly apiKey: string | undefined; readonly apiKeyCommand: string | undefined },
  run: CommandRunner | undefined,
  policy?: {
    /** Only these entries' commands run (a detached relay: the published ones). */
    readonly published?: ReadonlySet<string>;
    /** These entries' commands must NOT run (a new-shape provider nobody uses). */
    readonly skip?: ReadonlySet<string>;
    /** An entry nobody uses: a failure marks it keyless instead of stopping the load. */
    readonly tolerate?: (name: string) => boolean;
    readonly report?: (name: string, line: string) => void;
    /** The limit on a command that may fail (default `NO_TERMINAL_KEY_TIMEOUT_MS`). */
    readonly timeoutMs?: number;
  },
): Promise<Record<string, ResolvedModel>> {
  const names = Object.keys(models).sort();
  const outputs = new Map<string, string>();
  /** A command nobody waits for may not stop the start: it just yields no key. */
  const soft = (name: string): boolean =>
    policy?.published !== undefined || policy?.tolerate?.(name) === true;
  if (main.apiKeyCommand !== undefined && main.apiKey !== undefined && run !== undefined) {
    outputs.set(main.apiKeyCommand, main.apiKey);
  }
  if (run !== undefined) {
    const eligible = names.filter(
      (name) => (policy?.published?.has(name) ?? true) && !(policy?.skip?.has(name) ?? false),
    );
    const owner = new Map<string, string>();
    for (const name of eligible) {
      const command = models[name]?.apiKeyCommand;
      if (command === undefined || outputs.has(command)) {
        continue;
      }
      // One run per command. A strict name owns it when it has both kinds, or an
      // unused alias of the same provider would hide the failure of a used one.
      const current = owner.get(command);
      if (current === undefined || (soft(current) && !soft(name))) {
        owner.set(command, name);
      }
    }
    /** command → what went wrong, after the `models.<name>.` prefix. */
    const failed = new Map<string, string>();
    await Promise.all(
      [...owner].map(async ([command, name]) => {
        let key: string;
        try {
          // Only a command that may fail is limited: a strict one can prompt.
          key = soft(name)
            ? (
                await runBounded(run, command, policy?.timeoutMs ?? NO_TERMINAL_KEY_TIMEOUT_MS)
              ).trim()
            : (await run(command)).trim();
        } catch (error) {
          if (soft(name)) {
            // Only our own text, never what the command printed: a non-zero exit
            // reports its code alone (its stderr stays out of relay.log).
            failed.set(
              command,
              error instanceof KeyCommandExit
                ? `apiKeyCommand exited with code ${error.code}`
                : error instanceof ConfigError
                  ? error.message
                  : "apiKeyCommand failed",
            );
            return;
          }
          if (error instanceof ConfigError) {
            throw new ConfigError(`models.${name}.${error.message}`);
          }
          throw error;
        }
        if (key === "") {
          if (soft(name)) {
            failed.set(command, "apiKeyCommand produced an empty key");
            return;
          }
          throw new ConfigError(`models.${name}.apiKeyCommand produced an empty key`);
        }
        outputs.set(command, key);
      }),
    );
    for (const name of eligible) {
      const command = models[name]?.apiKeyCommand;
      const message = command !== undefined ? failed.get(command) : undefined;
      if (message !== undefined) {
        policy?.report?.(name, `models.${name}.${message}`);
      }
    }
  }
  const out: Record<string, ResolvedModel> = {};
  for (const name of names) {
    const entry = models[name];
    if (entry === undefined) {
      continue;
    }
    const { apiKey: _drop, ...rest } = entry;
    const key =
      entry.apiKeySource === "inherited"
        ? main.apiKey
        : entry.apiKeySource === "command" && entry.apiKeyCommand !== undefined
          ? outputs.get(entry.apiKeyCommand)
          : entry.apiKey;
    out[name] = key !== undefined ? { ...rest, apiKey: key } : rest;
  }
  return out;
}

/**
 * EVERY provider's key, in memory, for asking each of their servers its models
 * (docs/feat/model-providers-s2.md D1): the file/`${VAR}` value, else the
 * `apiKeyCommand` output — alias-less providers included, because discovery
 * asks every provider whether or not an alias is the main model. One run per
 * (shared) command, bounded by the same 10 s, and a failure is simply "no key":
 * the start never stops over a provider nobody may pick.
 */
async function resolveProviderKeys(
  file: FileConfig,
  run: CommandRunner,
): Promise<Record<string, string> | undefined> {
  const keys: Record<string, string> = {};
  /** command → the providers whose key it is (one run serves them all). */
  const commands = new Map<string, string[]>();
  for (const [name, provider] of Object.entries(file.providers ?? {})) {
    if (provider.apiKey !== undefined) {
      keys[name] = provider.apiKey;
      continue;
    }
    if (provider.apiKeyCommand !== undefined) {
      commands.set(provider.apiKeyCommand, [...(commands.get(provider.apiKeyCommand) ?? []), name]);
    }
  }
  await Promise.all(
    [...commands].map(async ([command, names]) => {
      let value: string;
      try {
        value = (await runBounded(run, command, NO_TERMINAL_KEY_TIMEOUT_MS)).trim();
      } catch {
        return;
      }
      if (value === "") {
        return;
      }
      for (const name of names) {
        keys[name] = value;
      }
    }),
  );
  return Object.keys(keys).length > 0 ? keys : undefined;
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<TentacleConfig> {
  const rawBase = options.env ?? process.env;
  // A prepared profile (S4-OD2): the start's provider `${VAR}` values win, and
  // the chosen profile — not the start's flags — decides the model and profile.
  const base = options.startCopy
    ? {
        ...rawBase,
        ...options.startCopy.variables,
        TENTACLE_MODEL: undefined,
        TENTACLE_PROFILE: undefined,
      }
    : rawBase;
  const home = base.HOME ?? homedir();
  const launchCwd = options.startCopy?.launchCwd ?? options.cwd ?? process.cwd();
  const scaffold = options.scaffold ?? true;
  // One run per command: the key the model question used is the key the run uses.
  // A START COPY answers from what succeeded at start and never spawns (S4-OD2).
  const answers = new Map<string, Promise<string>>();
  const keyAnswers: Record<string, string> = {};
  const rawRunCommand: CommandRunner =
    options.startCopy === undefined
      ? (options.runCommand ?? defaultRunner)
      : async (command) => {
          const answer = options.startCopy?.keyAnswers[command];
          if (answer === undefined) {
            throw new ConfigError(
              "this profile's key command did not succeed at start — restart to use it",
            );
          }
          return answer;
        };
  const runCommand: CommandRunner = (command, signal) => {
    const known = answers.get(command);
    if (known !== undefined) {
      return known;
    }
    const started = rawRunCommand(command, signal).then((answer) => {
      keyAnswers[command] = answer;
      return answer;
    });
    answers.set(command, started);
    return started;
  };

  const configDir = resolveConfigDir(options.configDir, base, home);
  const configPath = join(configDir, CONFIG_FILENAME);
  const defaultPromptPath = join(configDir, PROMPT_FILENAME);

  if (scaffold && options.startCopy === undefined) {
    await mkdir(configDir, { recursive: true });
    // A command that never calls a model (`ps`, `rm`, ...) writes no config
    // file: the port check would never run (S3-C OD4). PROMPT.md stays as today.
    if (options.podDaemon !== true && !(await entryExists(configPath))) {
      const port = (await options.probeHome?.()) ?? HOME_PORTS[0] ?? 11434;
      await writeFirstRun(
        configPath,
        configDir,
        firstRunConfig({ port, anthropicKey: Boolean(base.ANTHROPIC_API_KEY) }),
      );
    }
    if (!(await pathExists(defaultPromptPath))) {
      await writeFile(defaultPromptPath, DEFAULT_SYSTEM_PROMPT, "utf8");
    }
  }

  // The file on disk is read ONCE (S4-OD2): a prepared profile uses the start
  // copy, so an edit mid-session can never move what `/profile` applies.
  const { config: parsedFile, ignored: ignoredConfigKeys } =
    options.startCopy !== undefined
      ? { config: options.startCopy.file, ignored: [] as readonly IgnoredConfigKey[] }
      : await readAndValidateConfigFile(configPath, options.podDaemon === true);
  // `${NAME}` in a provider's `apiKey` (docs/feat/model-providers.md D3): read
  // from the environment while loading, in memory only. The file is untouched.
  const interpolated = interpolateProviderKeys(parsedFile, base);

  // Fold the selected profile over the base BEFORE anything reads the file
  // config (prompt file, key command, MCP servers downstream).
  const profile = options.profile ?? (base.TENTACLE_PROFILE || undefined);
  const applied = applyProfile(interpolated.file, profile);
  if (!applied.ok) {
    throw new ConfigError(`${configPath}: ${applied.reason}`);
  }
  const newShape = applied.config.providers !== undefined;
  const firstPick = pickNewShapeModel(applied.config, options.model, base);
  // The provider NAME was the choice (not an id typed over a file whose model
  // is a provider): only then does a started daemon need the name (review 1.2).
  const providerChosen =
    !firstPick.env.TENTACLE_MODEL && mainProviderName(firstPick.file) !== undefined;
  // The provider NAME this run named, kept from BEFORE the server's answer: an
  // answer that maps to one of the provider's aliases makes the run that alias,
  // and `lowered.mainProvider` then sees only an alias — losing the fact that
  // `--model` did NOT choose. A daemon must then read this same file and
  // environment (and ask the same server), never be given `--model <alias>`,
  // which would clear the key and the limits that came with the file (review
  // round 4).
  const namedByProvider = providerChosen ? mainProviderName(firstPick.file) : undefined;
  const asked = await askMainProvider(firstPick, interpolated.keys, options, runCommand);
  const picked = asked.picked;
  // Both shapes become the ONE internal form here (D2), before anything reads
  // the model part; an old-shape file comes back untouched, so its behaviour
  // cannot move.
  const lowered = lowerProviders(picked.file, interpolated.keys);
  const fileConfig = lowered.fileConfig;

  // `--model <entry>` (docs/feat/model-switch.md D6): a `models` name wins over
  // a model id, where the caller allows entries. Old shape only: a new-shape
  // alias is already the main model (`pickNewShapeModel`).
  const mainEntry =
    !newShape &&
    options.modelEntry === true &&
    options.model !== undefined &&
    Object.hasOwn(fileConfig.models ?? {}, options.model)
      ? options.model
      : undefined;
  // `--model <id>` is TENTACLE_MODEL's CLI twin: resolved from a COPY, so no
  // child process (nor the caller) ever sees it in its environment.
  const env = newShape
    ? picked.env
    : options.model !== undefined && mainEntry === undefined
      ? { ...base, TENTACLE_MODEL: options.model }
      : base;

  // Resolve the prompt file: explicit `systemPromptFile` (relative to the
  // config dir) or the default `PROMPT.md`.
  const promptPath = fileConfig.systemPromptFile
    ? configRelativePath(fileConfig.systemPromptFile, configDir, home)
    : defaultPromptPath;
  const promptFileRequired = fileConfig.systemPromptFile !== undefined;
  const promptFromFile = await readPromptFile(promptPath, promptFileRequired);
  const agentTaskDescription = await resolveAgentTaskDescription(
    fileConfig.subagents,
    configDir,
    home,
    options.podDaemon === true,
  );

  // Auto-load a per-repo AGENTS.md from the launch workspace (best-effort: an
  // unreadable file must never crash startup over an optional convenience). The
  // compose/enable decision is pure and lives in resolveConfig.
  const { file: agentsFile, content: agentsMd } = await readAgentsMd(launchCwd);

  // Installed packages (user scope: installing is the trust decision, D11).
  // Best-effort: a broken package is a diagnostic, skipped whole.
  const scanned = await scanPackages(configDir, fileConfig.packages ?? {});
  const packageDiagnostics = [...scanned.diagnostics];

  // Discover skills from the launch folder (the same root as AGENTS.md) and the
  // user scopes. Best-effort like AGENTS.md: problems are diagnostics, never
  // a failed startup. Disabled → no I/O at all.
  const skillsOn = skillsEnabled(fileConfig, env);
  const discovered = await discoverSkills({
    launchCwd,
    home,
    configDir,
    packageSkillRoots: scanned.packages.flatMap((p) => (p.skillsDir ? [p.skillsDir] : [])),
    enabled: skillsOn,
  });
  const skills = discovered.skills;
  const skillDiagnostics = discovered.diagnostics;

  // Project hooks (`.agents/hooks.json`, same walk as skills): best-effort,
  // a broken file is a diagnostic. Loaded here; trusted per session later.
  const {
    projectHooks,
    root: projectRoot,
    diagnostics: projectHooksDiagnostics,
  } = await discoverProjectHooks(launchCwd, home);

  const resolved = resolveConfig({
    fileConfig,
    lowered,
    env,
    defaultCwd: launchCwd,
    promptFromFile,
    agentsMd,
    skills,
    agentTaskDescription,
  });

  // The one key that removes questions counts only in the person's own file. A pod
  // daemon's file is the pod's: never, and nobody is there to tell.
  // The decision guard's keys likewise (docs/feat/decision-guard.md D4, R3.5): a
  // foreign file can never bring a guard.
  const foreign =
    (resolved.desktop.autoAllowApps || decisionKeysSet(parsedFile)) && options.podDaemon !== true
      ? foreignConfigReason(
          await configOrigin(configDir, home, base, [
            launchCwd,
            ...(projectRoot !== undefined ? [projectRoot] : []),
          ]),
        )
      : undefined;
  const decisionPlan: DecisionPlan =
    options.podDaemon === true ? { refused: [] } : planDecision(parsedFile, configPath, foreign);
  let decision: DecisionConfig | undefined;
  let decisionUnavailable = decisionPlan.unavailable;
  const decisionRefused: RefusedConfigKey[] = [...decisionPlan.refused];
  if (decisionPlan.config !== undefined) {
    const { apiKeyCommand: keyCommand, ...planned } = decisionPlan.config;
    let key = planned.apiKey;
    if (keyCommand !== undefined) {
      try {
        key = (await runCommand(keyCommand)).trim();
      } catch {
        key = "";
      }
      if (key === "") {
        decisionRefused.push({
          path: "decision.apiKeyCommand",
          file: configPath,
          reason: "the command failed or printed no key",
          kind: "invalid",
          fix: "run decision.apiKeyCommand by hand: it must print the key and exit 0",
        });
        decisionUnavailable = "invalid";
      }
    }
    if (decisionUnavailable === undefined) {
      decision = { ...planned, ...(key !== undefined ? { apiKey: key } : {}) };
    }
  }
  const desktop =
    foreign !== undefined || options.podDaemon === true
      ? { ...resolved.desktop, autoAllowApps: false }
      : resolved.desktop;

  // Which aliases this run really uses (D3): only their keys are mandatory.
  const used = usedAliasNames(resolved);
  // A provider the run uses whose `"${NAME}"` had no value stops the start with
  // one line naming the VARIABLE (never a value), and a profile when one works.
  // A relay stops for its MAIN model only (as a failed main command does): a
  // named entry answers `unavailable` (engine-runtime).
  const missingKey =
    options.podDaemon === true
      ? undefined
      : missingProviderKeyIssue(
          resolved,
          options.modelKeysNoTerminal !== undefined
            ? new Set(resolved.mainEntry !== undefined ? [resolved.mainEntry] : [])
            : used,
          interpolated.file,
          interpolated.keys,
          env,
          lowered.mainProvider,
        );
  if (missingKey !== undefined) {
    throw new ConfigError(missingKey);
  }

  const unknownProvider =
    resolved.model === "" && lowered.mainProvider !== undefined ? lowered.mainProvider : undefined;
  let apiKey = resolved.apiKey;
  if (resolved.apiKeySource === "command" && resolved.apiKeyCommand && options.podDaemon !== true) {
    try {
      apiKey = (await runCommand(resolved.apiKeyCommand)).trim();
    } catch (error) {
      // A no-terminal load (the relay) writes this to its log: the exit code alone,
      // like the entries' path; a terminal user keeps the stderr.
      if (options.modelKeysNoTerminal && error instanceof KeyCommandExit) {
        throw new ConfigError(`apiKeyCommand exited with code ${error.code}`);
      }
      throw error;
    }
    if (apiKey === "") {
      throw new ConfigError("apiKeyCommand produced an empty key");
    }
  }
  const policy =
    options.modelKeysNoTerminal !== undefined
      ? {
          // The laptop answers a pod's title calls too, so the title alias's
          // command runs here; it is not published to the pod by this.
          published: new Set([
            ...publishedModelNames(resolved),
            ...(resolved.titleAlias !== undefined ? [resolved.titleAlias] : []),
          ]),
          report: options.modelKeysNoTerminal.report,
          timeoutMs: options.modelKeysNoTerminal.timeoutMs ?? NO_TERMINAL_KEY_TIMEOUT_MS,
        }
      : options.podDaemon === true || !newShape
        ? undefined
        : {
            // A new-shape file (D3/OD7): the aliases this run USES run their
            // command as ever (no limit: it may prompt). Where `/model` works,
            // the others run too, bounded and tolerantly; elsewhere not at all.
            ...(options.otherProviderKeys === true
              ? { tolerate: (name: string) => !used.has(name) }
              : { skip: unusedAliases(resolved, used) }),
          };
  const models = await resolveModelKeys(
    resolved.models,
    { apiKey, apiKeyCommand: resolved.apiKeyCommand },
    options.podDaemon === true ? undefined : runCommand,
    policy,
  );
  // Every provider's key, for the picker's discovery (S2-D1): only where
  // `/model` works, so a `run`/`-p`/pod costs nothing. The commands already
  // memoised above are reused, never re-run.
  const providerKeys =
    options.otherProviderKeys === true &&
    newShape &&
    options.podDaemon !== true &&
    options.modelKeysNoTerminal === undefined
      ? await resolveProviderKeys(picked.file, runCommand)
      : undefined;
  // The start-time copy a live profile switch prepares from (S4-OD2): where
  // `/model` works, and never on the prepared load itself (it IS the copy).
  const profileSource: ProfileSource | undefined =
    options.startCopy === undefined &&
    options.otherProviderKeys === true &&
    newShape &&
    options.podDaemon !== true &&
    options.modelKeysNoTerminal === undefined
      ? {
          file: parsedFile,
          variables: startVariables(interpolated.keys),
          keyAnswers: { ...keyAnswers },
          launchCwd,
        }
      : undefined;

  const cwd = resolvePath(expandTilde(resolved.cwd, home));
  const contributed = mergePackageContributions(
    resolved.mcpServers,
    resolved.hooks,
    scanned.packages,
  );
  packageDiagnostics.push(...contributed.diagnostics);

  const loaded: TentacleConfig = {
    provider: resolved.provider,
    baseURL: resolved.baseURL,
    model: resolved.model,
    autoTitle: resolved.autoTitle,
    ...(resolved.titleModel !== undefined ? { titleModel: resolved.titleModel } : {}),
    ...(resolved.titleAlias !== undefined ? { titleAlias: resolved.titleAlias } : {}),
    ...(resolved.mainEntry !== undefined && !picked.dropMainEntry
      ? { mainEntry: resolved.mainEntry }
      : {}),
    ...(unknownProvider !== undefined ? { mainProvider: unknownProvider } : {}),
    ...(providerChosen && namedByProvider !== undefined ? { namedProvider: namedByProvider } : {}),
    ...(providerChosen && namedByProvider !== undefined && options.model !== undefined
      ? { namedByFlag: true as const }
      : {}),
    ...(providerChosen && asked.count !== undefined ? { mainProviderModels: asked.count } : {}),
    ...(unknownProvider !== undefined && asked.answer !== undefined
      ? { mainProviderAnswer: asked.answer }
      : {}),
    providers: resolved.providers,
    ...(providerKeys !== undefined ? { providerKeys } : {}),
    ...(profileSource !== undefined ? { profileSource } : {}),
    ...(usesOldModelShape(parsedFile) ? { oldShape: true as const } : {}),
    ...(ignoredConfigKeys.length > 0 ? { ignoredConfigKeys } : {}),
    ...(foreign !== undefined || decisionRefused.length > 0
      ? {
          refusedConfigKeys: [
            ...(foreign !== undefined && resolved.desktop.autoAllowApps
              ? [{ path: "desktop.autoAllowApps", file: configPath, reason: foreign }]
              : []),
            ...decisionRefused,
          ],
        }
      : {}),
    ...(decision !== undefined ? { decision } : {}),
    ...(decisionUnavailable !== undefined ? { decisionUnavailable } : {}),
    cwd,
    maxIterations: resolved.maxIterations,
    contextWindow: resolved.contextWindow,
    context: resolved.context,
    contextAwareness: resolved.contextAwareness,
    contextReset: resolved.contextReset,
    contextPrune: resolved.contextPrune,
    sessionHop: resolved.sessionHop,
    workloadShell: resolved.workloadShell,
    previews: resolved.previews,
    desktop,
    browser: resolved.browser,
    apps: resolved.apps,
    schedules: resolved.schedules,
    ...(resolved.maxTokens !== undefined ? { maxTokens: resolved.maxTokens } : {}),
    ...(resolved.temperature !== undefined ? { temperature: resolved.temperature } : {}),
    ...(resolved.topP !== undefined ? { topP: resolved.topP } : {}),
    ...pickSamplingExtra(resolved),
    ...(resolved.reasoningEffort !== undefined
      ? { reasoningEffort: resolved.reasoningEffort }
      : {}),
    ...(resolved.maxImageBytes !== undefined ? { maxImageBytes: resolved.maxImageBytes } : {}),
    ...(resolved.images !== undefined ? { images: resolved.images } : {}),
    ...(resolved.imageDetail !== undefined ? { imageDetail: resolved.imageDetail } : {}),
    ...(resolved.imageTokens !== undefined ? { imageTokens: resolved.imageTokens } : {}),
    systemPrompt: resolved.systemPrompt,
    promptIdentity: resolved.promptIdentity,
    ...(agentsMd !== undefined ? { agentsMdContent: agentsMd } : {}),
    systemPromptEnvironment: resolved.systemPromptEnvironment,
    subagentsEnabled: resolved.subagentsEnabled,
    subagentMaxIterations: resolved.subagentMaxIterations,
    subagentMaxTokens: resolved.subagentMaxTokens,
    subagentExecution: resolved.subagentExecution,
    subagentMaxParallel: resolved.subagentMaxParallel,
    subagentsTwoWay: resolved.subagentsTwoWay,
    ...(resolved.agentTaskDescription !== undefined
      ? { agentTaskDescription: resolved.agentTaskDescription }
      : {}),
    models,
    subagentModels: resolved.subagentModels,
    selectableModels: resolved.selectableModels,
    harnesses: resolved.harnesses,
    maxInlineOutputChars: resolved.maxInlineOutputChars,
    toolOutputRetentionDays: resolved.toolOutputRetentionDays,
    redactSecrets: resolved.redactSecrets,
    summarizeLargeOutput: resolved.summarizeLargeOutput,
    dedupOutput: resolved.dedupOutput,
    tabulateJson: resolved.tabulateJson,
    autoWake: resolved.autoWake,
    toolExecution: resolved.toolExecution,
    writableDirs: resolved.writableDirs.map((d) => expandTilde(d, home)),
    disabledTools: resolved.disabledTools,
    ...(resolved.toolsEnabled !== undefined ? { toolsEnabled: resolved.toolsEnabled } : {}),
    ...(resolved.builtinSkillsEnabled !== undefined
      ? { builtinSkillsEnabled: resolved.builtinSkillsEnabled }
      : {}),
    ...(resolved.engine !== undefined ? { engine: resolved.engine } : {}),
    ...(resolved.network !== undefined ? { network: resolved.network } : {}),
    ...(resolved.rm !== undefined ? { rm: resolved.rm } : {}),
    ...(resolved.detach !== undefined ? { detach: resolved.detach } : {}),
    ...(resolved.mount !== undefined ? { mount: resolved.mount } : {}),
    ...(resolved.tui !== undefined ? { tui: resolved.tui } : {}),
    ...(resolved.beta !== undefined ? { beta: resolved.beta } : {}),
    ...(resolved.sessions !== undefined ? { sessions: resolved.sessions } : {}),
    ...(resolved.voice !== undefined ? { voice: resolved.voice } : {}),
    ...(resolved.relay !== undefined ? { relay: resolved.relay } : {}),
    ...(resolved.push !== undefined ? { push: resolved.push } : {}),
    ...(resolved.liveActivity !== undefined ? { liveActivity: resolved.liveActivity } : {}),
    ...(resolved.apiKeyCommand !== undefined ? { apiKeyCommand: resolved.apiKeyCommand } : {}),
    ...(resolved.apiKeyVariable !== undefined ? { apiKeyVariable: resolved.apiKeyVariable } : {}),
    hooks: contributed.hooks,
    mcpServers: contributed.mcpServers,
    packages: scanned.packages,
    packagesEnabled: fileConfig.packages ?? {},
    packageAgentDirs: scanned.packages.flatMap((p) => (p.agentsDir ? [p.agentsDir] : [])),
    packageDiagnostics,
    ...(apiKey !== undefined ? { apiKey } : {}),
    configDir,
    configPath,
    promptPath,
    promptFileRequired,
    agentsMdEnabled: agentsMdEnabled(fileConfig, env),
    skillsEnabled: skillsOn,
    ...(resolved.agentsMdLoaded && agentsFile ? { agentsPath: agentsFile } : {}),
    skills: resolved.skills,
    skillDiagnostics,
    ...(projectHooks !== undefined ? { projectHooks } : {}),
    projectHooksDiagnostics,
    projectDir: projectRoot ?? cwd,
    ...(profile !== undefined ? { profile } : {}),
    sources: { ...resolved.sources, apiKey: resolved.apiKeySource },
  };
  return mainEntry === undefined ? loaded : withMainEntry(loaded, mainEntry);
}

/** The variables that describe the main model's connection. */
export const CONNECTION_VARIABLES = [
  "TENTACLE_PROVIDER",
  "TENTACLE_MODEL_BASE_URL",
  "TENTACLE_MODEL_API_KEY",
] as const;

/** `TENTACLE_*` settings that change what the chosen alias would be. */
const MODEL_VARIABLES = [
  ...CONNECTION_VARIABLES,
  "TENTACLE_CONTEXT_WINDOW",
  "TENTACLE_MAX_TOKENS",
] as const;

/** Never send a key to a server the variables changed, just to ask it a question. */
function refuseChangedServer(name: string, base: Env): void {
  const changed = (["TENTACLE_PROVIDER", "TENTACLE_MODEL_BASE_URL"] as const).find((variable) =>
    Boolean(base[variable]),
  );
  if (changed !== undefined) {
    throw new ConfigError(
      `${JSON.stringify(name)} is a provider name, and ${changed} changes its server: set TENTACLE_MODEL too`,
    );
  }
}

type NewShapePick = ReturnType<typeof pickNewShapeModel>;

/**
 * The main model names a provider and no model id was given: ask the provider's
 * server which model to use (S3-A). The key comes first (its command runs once),
 * and a missing `${VAR}` key is not asked with (the load stops on it right after).
 * A listed id that one of the provider's aliases names makes the run that alias.
 */
async function askMainProvider(
  picked: NewShapePick,
  keys: Readonly<Record<string, ProviderKey>>,
  options: LoadConfigOptions,
  runCommand: CommandRunner,
): Promise<{
  readonly picked: NewShapePick;
  readonly answer?: "unreachable" | "empty";
  readonly count?: number;
}> {
  const name = picked.env.TENTACLE_MODEL ? undefined : mainProviderName(picked.file);
  const provider = name !== undefined ? picked.file.providers?.[name] : undefined;
  if (
    name === undefined ||
    provider === undefined ||
    options.resolveModel === undefined ||
    options.podDaemon === true
  ) {
    return { picked };
  }
  const keyed = keys[name];
  const interpolatedMissing = keyed !== undefined && keyed.value === undefined;
  const envKey = picked.env.TENTACLE_MODEL_API_KEY;
  if (interpolatedMissing && !envKey) {
    return { picked };
  }
  const apiKey = envKey
    ? envKey
    : provider.apiKey !== undefined
      ? provider.apiKey
      : provider.apiKeyCommand !== undefined
        ? (await runCommand(provider.apiKeyCommand)).trim()
        : undefined;
  const kind = provider.provider ?? DEFAULT_PROVIDER;
  const found = await options.resolveModel({
    kind,
    baseURL:
      provider.baseURL ?? (kind === "anthropic" ? DEFAULT_ANTHROPIC_BASE_URL : DEFAULT_BASE_URL),
    ...(apiKey !== undefined && apiKey !== "" ? { apiKey } : {}),
  });
  if (found.kind === "unreachable") {
    return { picked, answer: "unreachable" };
  }
  const id = found.id ?? found.ids[0];
  if (id === undefined) {
    return { picked, answer: "empty" };
  }
  const alias = Object.entries(provider.models ?? {}).find(([, entry]) => entry.id === id)?.[0];
  return {
    picked: {
      ...picked,
      file: alias !== undefined ? { ...picked.file, model: alias } : picked.file,
      env: { ...picked.env, TENTACLE_MODEL: id },
    },
    count: found.ids.length,
  };
}

/**
 * `--model <text>` / `TENTACLE_MODEL` on a new-shape file (D2): an alias, then a
 * provider name (the server says the model, S3-A), then a server id on the main
 * provider. An alias becomes the file's `model`, so its whole connection
 * follows. `--model <alias>` ignores the `TENTACLE_MODEL_*` connection, as
 * `--model <entry>` always did: a key stays with its server.
 * `dropMainEntry`: the run is not quite that alias, so the screen must not say so.
 */
function pickNewShapeModel(
  file: FileConfig,
  model: string | undefined,
  base: Env,
): { readonly file: FileConfig; readonly env: Env; readonly dropMainEntry: boolean } {
  const set = (names: readonly string[]): boolean => names.some((name) => Boolean(base[name]));
  const text = model ?? (base.TENTACLE_MODEL || undefined);
  if (file.providers === undefined) {
    return { file, env: base, dropMainEntry: false };
  }
  if (text === undefined) {
    const named = mainProviderName(file);
    if (named !== undefined) {
      refuseChangedServer(named, base);
      // An exported but empty TENTACLE_MODEL is no id: the provider's server says it.
      return { file, env: { ...base, TENTACLE_MODEL: undefined }, dropMainEntry: false };
    }
    return { file, env: base, dropMainEntry: set(MODEL_VARIABLES) };
  }
  const read = readModelText(file.providers, text);
  if (read.kind === "provider") {
    if (model === undefined) {
      refuseChangedServer(read.name, base);
    }
    const env: Record<string, string | undefined> = { ...base, TENTACLE_MODEL: undefined };
    if (model !== undefined) {
      for (const name of MODEL_VARIABLES) {
        env[name] = undefined;
      }
    }
    return { file: { ...file, model: read.name }, env, dropMainEntry: false };
  }
  if (read.kind === "id") {
    return { file, env: { ...base, TENTACLE_MODEL: text }, dropMainEntry: true };
  }
  const env: Record<string, string | undefined> = { ...base, TENTACLE_MODEL: read.id };
  if (model !== undefined) {
    for (const name of MODEL_VARIABLES) {
      env[name] = undefined;
    }
  }
  return {
    file: { ...file, model: read.alias },
    env,
    dropMainEntry: model === undefined && set(MODEL_VARIABLES),
  };
}

/**
 * The model aliases this run really uses (docs/feat/model-providers.md D3): the
 * model it started on, the title model, the sub-agents' models and the ones a
 * sub-agent may be offered. Only these providers' keys are mandatory.
 */
function usedAliasNames(config: {
  readonly mainEntry?: string | undefined;
  readonly titleAlias?: string | undefined;
  readonly subagentModels: Readonly<Record<string, string>>;
  readonly selectableModels: readonly string[];
}): Set<string> {
  const used = new Set<string>(config.selectableModels);
  if (config.mainEntry !== undefined) {
    used.add(config.mainEntry);
  }
  if (config.titleAlias !== undefined) {
    used.add(config.titleAlias);
  }
  for (const name of Object.values(config.subagentModels)) {
    used.add(name);
  }
  return used;
}

/** The provider that defines `alias`, as lowering resolved it. */
function providerOfAlias(
  providers: Readonly<Record<string, LoweredProvider>>,
  alias: string,
): LoweredProvider | undefined {
  return Object.values(providers).find((provider) => provider.models.includes(alias));
}

/**
 * The one line a missing `"${NAME}"` earns (D3), for a provider the run uses:
 * `anthropic needs ANTHROPIC_API_KEY (or start with --profile local)`. The
 * second half appears only when such a profile exists. Undefined: every used
 * provider has a key.
 */
function missingProviderKeyIssue(
  config: ResolvedConfig,
  used: ReadonlySet<string>,
  file: FileConfig,
  keys: Readonly<Record<string, ProviderKey>>,
  env: Env,
  mainProvider?: string,
): string | undefined {
  if (
    mainProvider !== undefined &&
    config.apiKeySource === "interpolated" &&
    config.apiKey === undefined &&
    config.apiKeyVariable !== undefined
  ) {
    const other = profileWithKey(file, env, keys);
    return `${mainProvider} needs ${config.apiKeyVariable}${other !== undefined ? ` (or start with --profile ${other})` : ""}`;
  }
  for (const alias of [...used].sort()) {
    const entry = config.models[alias];
    if (entry === undefined || entry.apiKeySource !== "interpolated") {
      continue;
    }
    if (entry.apiKey !== undefined) {
      continue;
    }
    // The main model may have its key, or its whole server, from the environment.
    if (config.mainEntry === alias && CONNECTION_VARIABLES.some((name) => Boolean(env[name]))) {
      continue;
    }
    const variable = entry.apiKeyVariable;
    if (variable === undefined) {
      continue;
    }
    const name = providerOfAlias(config.providers, alias)?.name ?? "this provider";
    const other = profileWithKey(file, env, keys);
    return `${name} needs ${variable}${other !== undefined ? ` (or start with --profile ${other})` : ""}`;
  }
  return undefined;
}

/** The first profile whose main model has a key, if any (the suggestion above). */
function profileWithKey(
  file: FileConfig,
  env: Env,
  keys: Readonly<Record<string, ProviderKey>>,
): string | undefined {
  for (const name of Object.keys(file.profiles ?? {}).sort()) {
    const applied = applyProfile(file, name);
    if (!applied.ok) {
      continue;
    }
    const lowered = lowerProviders(applied.config, keys);
    const provider =
      lowered.mainEntry !== undefined
        ? providerOfAlias(lowered.providers, lowered.mainEntry)
        : lowered.mainProvider !== undefined
          ? lowered.providers[lowered.mainProvider]
          : undefined;
    if (provider === undefined) {
      continue;
    }
    const fromEnv = env.TENTACLE_MODEL_API_KEY;
    const hasKey =
      fromEnv !== undefined && fromEnv !== ""
        ? true
        : provider.apiKeySource === "interpolated"
          ? keys[provider.name]?.value !== undefined
          : // `none` works for a server that needs no key: a local one.
            provider.apiKeySource !== "none" || isLocalURL(provider.baseURL);
    if (hasKey) {
      return name;
    }
  }
  return undefined;
}

/** The aliases of a new-shape file that this run does not use (an old-shape file: none). */
function unusedAliases(config: ResolvedConfig, used: ReadonlySet<string>): Set<string> {
  const unused = new Set<string>();
  if (Object.keys(config.providers).length === 0) {
    return unused;
  }
  for (const name of Object.keys(config.models).sort()) {
    if (!used.has(name)) {
      unused.add(name);
    }
  }
  return unused;
}
