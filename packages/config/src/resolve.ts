/**
 * Pure configuration merge: combine built-in defaults, the parsed config file,
 * and environment variables into a single resolved view, with per-field
 * provenance for diagnostics.
 *
 * This module performs NO I/O: file reading, scaffolding, and running the
 * `apiKeyCommand` all happen in `load.ts`. Keeping the merge pure makes the
 * precedence rules exhaustively testable without touching the filesystem.
 */
import { parseOriginPattern } from "@tentacle/core";
import {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_APPS_DOMAIN,
  DEFAULT_APPS_ENABLED,
  DEFAULT_AUTO_TITLE,
  DEFAULT_AUTO_WAKE,
  DEFAULT_BASE_URL,
  DEFAULT_CONTEXT_AUTO_COMPACT,
  DEFAULT_CONTEXT_AWARENESS,
  DEFAULT_CONTEXT_PRUNE_AT_PERCENT,
  DEFAULT_CONTEXT_PRUNE_ENABLED,
  DEFAULT_CONTEXT_PRUNE_KEEP_RECENT_ROUNDS,
  DEFAULT_CONTEXT_PRUNE_MIN_GAIN_PERCENT,
  DEFAULT_CONTEXT_PRUNE_OUTPUT_CHARS,
  DEFAULT_CONTEXT_RESET_ENABLED,
  DEFAULT_CONTEXT_RESET_MAX_PER_MESSAGE,
  DEFAULT_CONTEXT_STEP_PERCENT,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_DEDUP_OUTPUT,
  DEFAULT_HARNESS_A2A,
  DEFAULT_HARNESS_CLAUDE_CODE,
  DEFAULT_MAX_INLINE_OUTPUT_CHARS,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_MODEL,
  DEFAULT_NEVER_CAPTURE,
  DEFAULT_PREVIEWS_ENABLED,
  DEFAULT_PREVIEWS_LINKS,
  DEFAULT_PROVIDER,
  DEFAULT_REDACT_SECRETS,
  DEFAULT_SCHEDULES_EXPIRY_DAYS,
  DEFAULT_SCHEDULES_MAX_AHEAD_DAYS,
  DEFAULT_SCHEDULES_MAX_JOBS,
  DEFAULT_SCHEDULES_MIN_INTERVAL_MINUTES,
  DEFAULT_SCHEDULES_PROMPT_MAX_CHARS,
  DEFAULT_SESSION_HOP_TOOL,
  DEFAULT_SUBAGENTS_ENABLED,
  DEFAULT_SUBAGENTS_TWO_WAY,
  DEFAULT_SUBAGENT_EXECUTION,
  DEFAULT_SUBAGENT_MAX_ITERATIONS,
  DEFAULT_SUBAGENT_MAX_PARALLEL,
  DEFAULT_SUBAGENT_MAX_TOKENS,
  DEFAULT_SUMMARIZE_LARGE_OUTPUT,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_TABULATE_JSON,
  DEFAULT_TOOL_EXECUTION,
  DEFAULT_TOOL_MAX_PARALLEL,
  DEFAULT_TOOL_OUTPUT_RETENTION_DAYS,
  DEFAULT_WORKLOAD_SHELL_TOOL,
  defaultWritableDirs,
} from "./defaults.ts";
import { type ResolvedModel, pickSamplingExtra, resolveModelEntry } from "./models.ts";
import type { LoweredProvider, LoweredProviders } from "./providers.ts";
import type { FileConfig, HookSpecConfig, McpServerConfig, MountConfig } from "./schema.ts";
import { type SkillInfo, renderSkillsCatalog } from "./skills.ts";
import { disabledToolsOf } from "./tool-groups.ts";

export type Env = Record<string, string | undefined>;

/**
 * Where a resolved value came from. `carried`: on a pod daemon, from the laptop's
 * `session/open.settings` (never from a load; docs/feat/config-carry.md).
 */
export type Source = "env" | "file" | "default" | "carried";

/** `context`, resolved (docs/feat/context-recovery-ladder.md): the recovery ladder's compaction step. */
export interface ContextConfig {
  readonly autoCompact: boolean;
}

/** `contextAwareness`, resolved: a line per `stepPercent` of the window, when `enabled`. */
export interface ContextAwarenessConfig {
  readonly enabled: boolean;
  readonly stepPercent: number;
}

/** `contextReset`, resolved: the model may renew its context, `maxPerMessage` times per user message (-1 = unlimited). */
export interface ContextResetConfig {
  readonly enabled: boolean;
  readonly maxPerMessage: number;
}

/** `contextPrune`, resolved (docs/feat/smart-compaction.md): when `enabled`, the loop prunes the model's copy in batches. */
export interface ContextPruneConfig {
  readonly enabled: boolean;
  readonly pruneAtPercent: number;
  readonly minGainPercent: number;
  readonly keepRecentRounds: number;
  readonly pruneOutputChars: number;
}

/**
 * `sessionHop`, resolved: whether the agent is offered `move_session`
 * (docs/feat/session-hop.md D9). The tool only PROPOSES a move — the owner is
 * asked in the laptop's own TUI at the turn's end, so this is a laptop setting
 * (never a permission: no daemon-side effect exists to gate).
 */
export interface SessionHopConfig {
  readonly tool: boolean;
}

/**
 * `workloadShell`, resolved: whether the agent is offered `workload_shell` — a
 * stateful, non-interactive `sh` on ANOTHER workload, dialled with the laptop's
 * own kubeconfig / docker endpoint (docs/fix/workload-shell-live.md, owner
 * decision 1).
 *
 * **Off by default**, unlike `move_session`: that tool only proposes, while this
 * one runs commands on another workload as soon as the permission answer is yes.
 * A pod daemon never offers it at all (AGENTS §7, "a pod is not trusted").
 */
export interface WorkloadShellConfig {
  readonly tool: boolean;
}

/**
 * `previews`, resolved (docs/feat/container-apps-devices.md): whether `serve`
 * offers `container_preview`. File-only, never carried.
 */
export interface PreviewsConfig {
  readonly enabled: boolean;
  /** `container_share` too (needs `enabled`). */
  readonly links: boolean;
}

/**
 * `desktop`, resolved (docs/feat/desktop-control-d1.md E): the apps the
 * read-only desktop tools never list or capture. File-only, never carried.
 */
/**
 * `browser`, resolved (browser-asks-simplify R2-4): the browser plugin's own
 * settings. The desktop reads none of it (AGENTS §7 separate scopes).
 */
export interface BrowserConfig {
  /**
   * The person's OWN never-read sites, as written, de-duplicated. The browser
   * adds its built-in password-vault list itself (`@tentacle/browser`); config
   * holds no site list.
   */
  readonly neverCaptureOrigins: readonly string[];
}

export interface DesktopConfig {
  /** `DEFAULT_NEVER_CAPTURE` ∪ the person's entries — never a replace (Q4). */
  readonly neverCapture: readonly string[];
  /** EXPERIMENTAL live video of the leased window (docs/feat/live-lv1c.md). Default false. */
  readonly liveVideo: boolean;
  /**
   * The phone's every-2-s playback report (owner 2026-12-17). Default false: the
   * one end summary is logged either way. File-only, like `liveVideo`.
   */
  readonly liveVideoDiagnostics: boolean;
  /**
   * feat/desktop-live-view-manual: a paired phone may watch a Mac window without
   * the model (view only). Default false; needs `liveVideo`. File-only.
   */
  readonly phoneView: boolean;
  /**
   * feat/desktop-whole-pc P4 c: under auto-accept, in the person's own turns, no ordinary
   * app is asked about. Default false. File-only, and only the person's OWN file:
   * `loadConfig` turns it off where the file may be a repo's (`foreignConfigReason`).
   */
  readonly autoAllowApps: boolean;
}

/**
 * `apps`, resolved: whether the agent is offered `app_publish` and the domain it
 * publishes to (docs/feat/session-apps-publish.md D11). File-only, never carried:
 * the host that publishes decides, and a pod never does (AGENTS §7).
 */
export interface AppsConfig {
  readonly enabled: boolean;
  readonly domain: string;
}

/**
 * `schedules`, resolved: THIS host's limits on the agent's scheduled wakes
 * (docs/feat/cron-tool.md D3, owner Q6). File-only, never carried: the host
 * that runs the timer decides.
 */
export interface SchedulesConfig {
  readonly maxJobs: number;
  readonly minIntervalMinutes: number;
  readonly expiryDays: number;
  readonly maxAheadDays: number;
  readonly promptMaxChars: number;
}

/** How the API key will be obtained. */
/**
 * Where the main model's key came from. `interpolated`: a provider's
 * `"${NAME}"` in the new shape (D3), read from the environment at load.
 */
export type ApiKeySource = "env" | "file" | "command" | "interpolated" | "none";

export interface ResolvedConfig {
  readonly provider: "openai" | "anthropic";
  readonly baseURL: string;
  readonly model: string;
  /** Whether a model names each session (file-only, default false). */
  readonly autoTitle: boolean;
  /** The model id that names sessions when `autoTitle` (file-only); unset → `model`. */
  readonly titleModel?: string;
  readonly cwd: string;
  readonly maxIterations: number;
  readonly contextWindow: number;
  /** The recovery ladder's compaction step (file-only, docs/feat/context-recovery-ladder.md). */
  readonly context: ContextConfig;
  /** Tell the model how full its context is (file-only, docs/feat/context-awareness.md). */
  readonly contextAwareness: ContextAwarenessConfig;
  /** The model's `context_reset` tool and its anti-loop cap (docs/feat/context-reset.md). */
  readonly contextReset: ContextResetConfig;
  /** Smart compaction of the model's copy (file-only, docs/feat/smart-compaction.md). */
  readonly contextPrune: ContextPruneConfig;
  /** The agent's `move_session` proposal tool (docs/feat/session-hop.md D9). */
  readonly sessionHop: SessionHopConfig;
  /** The agent's `workload_shell` tool (docs/fix/workload-shell-live.md, owner decision 1). */
  readonly workloadShell: WorkloadShellConfig;
  /** Container previews on `serve` (docs/feat/container-apps-devices.md). */
  readonly previews: PreviewsConfig;
  /** The person's own desktop, read only (docs/feat/desktop-control-d1.md). */
  readonly desktop: DesktopConfig;
  /** The browser plugin's settings (browser-asks-simplify R2-4). File or profile, never carried. */
  readonly browser: BrowserConfig;
  /** The agent's session apps (docs/feat/session-apps-publish.md). */
  readonly apps: AppsConfig;
  /** The host's limits on the agent's scheduled wakes (docs/feat/cron-tool.md D3). */
  readonly schedules: SchedulesConfig;
  /** Max output tokens per response; unset → the provider's own default. */
  readonly maxTokens?: number;
  /** `model.temperature`: sampling temperature, 0–2; unset sends nothing. */
  readonly temperature?: number;
  /** `model.topP`: nucleus sampling, 0–1; unset sends nothing. */
  readonly topP?: number;
  /** `model.topK` (docs/feat/model-sampling-params.md): `top_k`, ≥ 1; unset sends nothing. */
  readonly topK?: number;
  /** `model.minP`: `min_p`, 0–1; unset sends nothing. */
  readonly minP?: number;
  /** `model.presencePenalty`: `presence_penalty`, −2–2; unset sends nothing. */
  readonly presencePenalty?: number;
  /** `model.frequencyPenalty`: `frequency_penalty`, −2–2; unset sends nothing. */
  readonly frequencyPenalty?: number;
  /** `model.repetitionPenalty`: `repetition_penalty`, > 0; unset sends nothing. */
  readonly repetitionPenalty?: number;
  /** `model.reasoningEffort`: how hard a reasoning model thinks; unset sends nothing. */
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
  /** The identity part of `systemPrompt`, before AGENTS.md and the skills catalog. */
  readonly promptIdentity: string;
  /** Whether a per-repo AGENTS.md was folded into `systemPrompt`. */
  readonly agentsMdLoaded: boolean;
  /**
   * `systemPromptEnvironment` (file-only): the agent ends each request's system
   * prompt with the working directory and platform. Not part of `systemPrompt`.
   */
  readonly systemPromptEnvironment: boolean;
  /** Discovered skills (empty when disabled); the offered ones are cataloged in `systemPrompt`. */
  readonly skills: readonly SkillInfo[];
  readonly subagentsEnabled: boolean;
  /** Sub-agent step limit; a positive integer, or -1 (unlimited). */
  readonly subagentMaxIterations: number;
  /** Sub-agent token budget for its whole life; a positive integer, or -1 (unlimited). */
  readonly subagentMaxTokens: number;
  /** How a parent's `agent_task` calls may overlap (read by `feat/parallel-agents`). */
  readonly subagentExecution: ToolExecutionMode;
  /** At most this many sub-agents at once (read by `feat/parallel-agents`). */
  readonly subagentMaxParallel: number;
  /** May a running background sub-agent message the agent (docs/feat/agent-message-two-way.md). */
  readonly subagentsTwoWay: boolean;
  /** A custom `agent_task` description, resolved (I/O in load.ts); absent → the neutral default. */
  readonly agentTaskDescription?: string;
  /**
   * The `models` entries over the effective main model (docs/feat/models-map.md);
   * a command key is not run here (load.ts). Empty when unset.
   */
  readonly models: Readonly<Record<string, ResolvedModel>>;
  /** `subagents.types.<type>.model`: type → `models` name (types without one omitted). */
  readonly subagentModels: Readonly<Record<string, string>>;
  /** `subagents.selectableModels`, de-duplicated in order; `[]` when unset (off). */
  readonly selectableModels: readonly string[];
  /**
   * `harnesses.<name>` with defaults (docs/feat/subagent-harness-runners.md);
   * always holds `claude-code`. Laptop/serve only: a pod ignores it (D5).
   */
  readonly harnesses: Readonly<Record<string, ResolvedHarness>>;
  /** Max characters of a tool result kept inline before spilling to a file. */
  readonly maxInlineOutputChars: number;
  /** Days a spilled tool output is kept; `<= 0` = never swept. */
  readonly toolOutputRetentionDays: number;
  /** Whether to mask secrets in tool output. */
  readonly redactSecrets: boolean;
  /** Whether to summarise large tool output with the model (vs a preview). */
  readonly summarizeLargeOutput: boolean;
  /** Whether to collapse repeated consecutive output lines. */
  readonly dedupOutput: boolean;
  /** Whether to render JSON array-of-objects results as a table. */
  readonly tabulateJson: boolean;
  /** Whether a background-job exit auto-starts a continuation turn while idle. */
  readonly autoWake: boolean;
  /** How a round's tool calls may overlap (`tools.execution` / `tools.maxParallel`). */
  readonly toolExecution: { readonly mode: ToolExecutionMode; readonly maxParallel: number };
  /**
   * Where `fs_write` may write besides the project (docs/feat/write-tmpdir.md):
   * env > file > the system temp dirs. Entries as given (`~` expanded by load.ts).
   */
  readonly writableDirs: readonly string[];
  /**
   * Built-in tools switched off by `tools.enabled` (docs/feat/tool-toggles.md):
   * sorted names, groups expanded. Seeds every session this config creates.
   */
  readonly disabledTools: readonly string[];
  /** `tools.enabled` as written (merged profile), for the `true`-has-no-effect notices. */
  readonly toolsEnabled?: Readonly<Record<string, boolean>>;
  /** `skills.builtin` as written (merged profile): the built-in skills turned on. */
  readonly builtinSkillsEnabled?: Readonly<Record<string, boolean>>;
  /**
   * The configured default engine of `run`/`attach` (file or profile); absent
   * when unset. Its env form (`TENTACLE_ENGINE`) and the flag are layered by
   * the CLI, which refuses an unknown value instead of falling through.
   */
  readonly engine?: "kubernetes" | "docker" | "podman";
  /**
   * The configured network of `run`'s container (file or profile); absent when
   * unset. The CLI layers `--network` and `TENTACLE_NETWORK` over it and
   * refuses a malformed value (`networkValueProblem`) instead of falling through.
   */
  readonly network?: string;
  /** The configured `run --rm` default (file or profile); absent = the CLI default (false: kept). */
  readonly rm?: boolean;
  /** `run --detach`'s settings (file or profile); absent = the relay's defaults. */
  readonly detach?: { readonly keepAwake?: boolean | undefined };
  /** The configured workspace-mount hide list (file or profile); absent = the CLI default list. */
  readonly mount?: MountConfig;
  /** The configured TUI palette (file or profile); absent = `auto` (the TUI probes). */
  readonly tui?: {
    readonly theme?: "auto" | "dark" | "light" | undefined;
    /** A chart's plot glyphs (docs/feat/model-charts.md D5); absent = `braille`. */
    readonly chartGlyphs?: "braille" | "blocks" | undefined;
    /** Tokens per second (docs/feat/tui-tokens-per-second.md); absent = `off`. */
    readonly tokenRate?: "live" | "summary" | "both" | "off" | undefined;
  };
  /** Opt-in display features (docs/feat/shell-intent-line.md); absent = all off. */
  readonly beta?: { readonly compactShell?: boolean | undefined };
  /** The laptop's session-log settings (file or profile); absent = defaults (`keepSuperseded` false). */
  readonly sessions?: { readonly keepSuperseded?: boolean | undefined };
  /** Voice dictation (file or profile); absent = OFF, Ctrl+R, `auto`, no auto-stop. */
  readonly voice?: {
    readonly enabled?: boolean | undefined;
    readonly key?: string | undefined;
    readonly language?: "auto" | "it" | "en" | undefined;
    readonly engine?: "apple" | "parakeet" | undefined;
    readonly autoStop?: boolean | undefined;
    readonly autoStopSilenceMs?: number | undefined;
    readonly maxSeconds?: number | undefined;
    readonly input?: "default" | "builtin" | undefined;
    readonly voiceProcessing?: boolean | undefined;
    readonly modelsDir?: string | undefined;
    readonly helperPath?: string | undefined;
  };
  /**
   * The mobile relay (docs/feat/mobile-relay.md R5a): `enabled` (default true)
   * and `url` (`DEFAULT_RELAY_URL` when unset). Absent when the file omits the
   * section — `serve` applies the defaults, and refuses an unusable `url`.
   */
  readonly relay?: { readonly enabled?: boolean | undefined; readonly url?: string | undefined };
  /**
   * Push notifications (docs/feat/mobile-push.md Design 6): `enabled` (default
   * true) and `graceSeconds` (default 30, range 0–3600 — `serve` applies both,
   * as it does the relay's, so a value nobody reads never refuses a start).
   * Absent when the file omits the section.
   */
  readonly push?: {
    readonly enabled?: boolean | undefined;
    readonly graceSeconds?: number | undefined;
  };
  /**
   * Live Activities (docs/feat/mobile-live-activity.md Design 3): `enabled`
   * (default true) and `startAfterSeconds` (default 20, range 0–3600 — `serve`
   * applies both, so a value nobody reads never refuses a start). Absent when the
   * file omits the section.
   */
  readonly liveActivity?: {
    readonly enabled?: boolean | undefined;
    readonly startAfterSeconds?: number | undefined;
  };
  /** User hooks (file-only, no env form); empty when unset. */
  readonly hooks: readonly HookSpecConfig[];
  /** MCP servers to connect to (from the config file), keyed by name. */
  readonly mcpServers: Readonly<Record<string, McpServerConfig>>;
  /** Present when the key is known without running a command. */
  readonly apiKey?: string;
  /** Present when the key must be obtained by running this shell command. */
  readonly apiKeyCommand?: string;
  readonly apiKeySource: ApiKeySource;
  /** The alias the run's model came from (new shape, D4: the screen shows it). */
  readonly mainEntry?: string;
  /** The alias `titleModel` names, when it is one (new shape): the title's own provider. */
  readonly titleAlias?: string;
  /** The `${VAR}` NAME when the key came from a provider's `"${NAME}"` (never the value). */
  readonly apiKeyVariable?: string;
  /**
   * Every provider of a new-shape file, including those with NO alias
   * (docs/feat/model-providers.md D3: their key file is hidden from a container
   * too). Empty for an old-shape file, which keeps the old list.
   */
  readonly providers: Readonly<Record<string, LoweredProvider>>;
  /** Per-field provenance (never includes secret values). */
  readonly sources: {
    readonly provider: Source;
    readonly baseURL: Source;
    readonly model: Source;
    readonly maxIterations: Source;
    readonly contextWindow: Source;
    readonly maxTokens: Source;
    readonly systemPrompt: Source;
    readonly subagentsEnabled: Source;
    readonly subagentMaxIterations: Source;
    readonly subagentMaxTokens: Source;
    readonly subagentExecution: Source;
    readonly subagentMaxParallel: Source;
    readonly subagentsTwoWay: Source;
    readonly agentTaskDescription: Source;
    readonly autoTitle: Source;
    readonly loadAgentsMd: Source;
    readonly systemPromptEnvironment: Source;
    readonly loadSkills: Source;
    readonly contextAutoCompact: Source;
    readonly contextAwarenessEnabled: Source;
    readonly contextAwarenessStepPercent: Source;
    readonly contextResetEnabled: Source;
    readonly contextResetMaxPerMessage: Source;
    readonly contextPruneEnabled: Source;
    readonly contextPruneAtPercent: Source;
    readonly contextPruneMinGainPercent: Source;
    readonly contextPruneKeepRecentRounds: Source;
    readonly contextPruneOutputChars: Source;
    readonly sessionHopTool: Source;
    readonly workloadShellTool: Source;
    readonly previewsEnabled: Source;
    readonly previewsLinks: Source;
    readonly desktopNeverCapture: Source;
    readonly browserNeverCaptureOrigins: Source;
    readonly desktopLiveVideo: Source;
    readonly desktopLiveVideoDiagnostics: Source;
    readonly desktopPhoneView: Source;
    readonly desktopAutoAllowApps: Source;
    readonly appsEnabled: Source;
    readonly appsDomain: Source;
    readonly schedulesMaxJobs: Source;
    readonly schedulesMinIntervalMinutes: Source;
    readonly schedulesExpiryDays: Source;
    readonly schedulesMaxAheadDays: Source;
    readonly schedulesPromptMaxChars: Source;
    readonly maxInlineOutputChars: Source;
    readonly toolOutputRetentionDays: Source;
    readonly redactSecrets: Source;
    readonly summarizeLargeOutput: Source;
    readonly dedupOutput: Source;
    readonly tabulateJson: Source;
    readonly autoWake: Source;
    readonly toolExecution: Source;
    readonly toolMaxParallel: Source;
    readonly writableDirs: Source;
  };
}

/** `tools.execution` (docs/feat/parallel-tools.md). */
export type ToolExecutionMode = "sequential" | "read-only" | "parallel";

function parseToolExecution(raw: string | undefined): ToolExecutionMode | undefined {
  const v = raw?.trim().toLowerCase();
  return v === "sequential" || v === "read-only" || v === "parallel" ? v : undefined;
}

/**
 * `TENTACLE_WRITABLE_DIRS`: `:`-separated; unset → undefined (fall through);
 * empty → `[]` (project only). Blank entries are skipped. An entry that is not
 * `~`, `~/…` or absolute is KEPT: `HostExecution` drops it (no anchor) and
 * `buildAgent` logs the drop, so it is never silent (review LOW 6).
 */
function parseDirList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw
    .split(":")
    .map((d) => d.trim())
    .filter((d) => d !== "");
}

export interface ResolveContext {
  readonly fileConfig: FileConfig;
  /**
   * Both shapes already lowered to the internal form (docs/feat/model-providers.md
   * D2): the alias facts the schema cannot carry (which key came from `${VAR}`,
   * which provider the run's model came from, which limits the user set).
   * Absent for an old-shape `fileConfig` (nothing to lower).
   */
  readonly lowered?: LoweredProviders | undefined;
  readonly env: Env;
  /** The workspace: always the launch directory (no env/file override). */
  readonly defaultCwd: string;
  /** Contents of the system-prompt file, if one was read. */
  readonly promptFromFile?: string | undefined;
  /** Contents of a per-repo AGENTS.md, if one was found and read (I/O in load.ts). */
  readonly agentsMd?: string | undefined;
  /** Discovered skills, after precedence (I/O in load.ts); ignored when disabled. */
  readonly skills?: readonly SkillInfo[] | undefined;
  /** The custom `agent_task` description, read and checked (I/O in load.ts). */
  readonly agentTaskDescription?: string | undefined;
}

/** Header the auto-loaded AGENTS.md is appended under, after the identity prompt. */
const AGENTS_PROMPT_HEADER = "# Project rules (AGENTS.md)";

/**
 * `desktop.neverCapture`, resolved: the password-manager defaults FIRST, then
 * the person's own entries (trimmed, empty dropped), case-insensitively
 * de-duplicated — a name already in the defaults is not repeated (D1 E).
 */
function mergeNeverCapture(extra: readonly string[] | undefined): string[] {
  const out = [...DEFAULT_NEVER_CAPTURE];
  const seen = new Set(out.map((name) => name.trim().toLowerCase()));
  for (const raw of extra ?? []) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (name === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** The comparison key of one origin entry: scheme, case and a trailing dot drop. */
function originKey(entry: string): string {
  const parsed = parseOriginPattern(entry);
  if (parsed === null) return `invalid:${entry.trim().toLowerCase()}`;
  return `${parsed.subdomains ? "*." : ""}${parsed.host}${parsed.port !== undefined ? `:${parsed.port}` : ""}`;
}

/**
 * `browser.neverCaptureOrigins`, resolved (browser-asks-simplify R3-3): the
 * person's entries only, de-duplicated by what they mean (`https://X.` and `x`
 * are one entry). The browser adds its own built-in list. An invalid entry
 * never reaches here — the config schema refuses it.
 */
function ownNeverCaptureOrigins(extra: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of extra ?? []) {
    const entry = raw.trim();
    const key = originKey(entry);
    if (entry === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function pick<T>(
  envValue: T | undefined,
  fileValue: T | undefined,
  defaultValue: T,
): { value: T; source: Source } {
  if (envValue !== undefined) {
    return { value: envValue, source: "env" };
  }
  if (fileValue !== undefined) {
    return { value: fileValue, source: "file" };
  }
  return { value: defaultValue, source: "default" };
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Any integer (a negative one means "never" for the retention). Else undefined. */
function parseInteger(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const n = Number(raw);
  return Number.isInteger(n) ? n : undefined;
}

function parseNonNegativeInt(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** A step limit: a positive integer, or -1 (unlimited). Else undefined. */
function parseIterationLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isInteger(n) && (n > 0 || n === -1) ? n : undefined;
}

/** Parse a provider env var; unset/unrecognised → undefined (fall through). */
function parseProvider(raw: string | undefined): "openai" | "anthropic" | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const v = raw.trim().toLowerCase();
  return v === "openai" || v === "anthropic" ? v : undefined;
}

/** Parse a boolean env var; unset/unrecognised → undefined (fall through). */
function parseBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const v = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(v)) {
    return false;
  }
  return undefined;
}

/**
 * Whether skills are discovered: env `TENTACLE_NO_SKILLS` (truthy disables,
 * falsy enables; wins) > file `loadSkills` > enabled. Exported because
 * `load.ts` must know it BEFORE scanning (a disabled scan does no I/O).
 */
/** One `harnesses.<name>` with its defaults (docs/feat/subagent-harness-runners.md D6). */
export interface ResolvedClaudeHarness {
  readonly adapter: "claude-code";
  readonly enabled: boolean;
  readonly command: string;
  readonly model: string;
  readonly idleMinutes: number;
  /** The config file wrote this instance (a pod says it ignores it, D5). */
  readonly configured: boolean;
}

/** One `harnesses.<name>` with `adapter: "a2a"` (docs/feat/a2a-client.md C1). */
export interface ResolvedA2AHarness {
  readonly adapter: "a2a";
  readonly enabled: boolean;
  readonly card: string;
  readonly tokenCommand?: string;
  readonly description?: string;
  readonly inputFrom: "parent" | "user" | "both";
  readonly idleMinutes: number;
  /** Always written by the config file. */
  readonly configured: true;
}

export type ResolvedHarness = ResolvedClaudeHarness | ResolvedA2AHarness;

/** `harnesses`, defaults filled: `claude-code` is always there (on by default, Owner A4). */
export function resolveHarnesses(
  file: FileConfig["harnesses"],
): Readonly<Record<string, ResolvedHarness>> {
  const out: Record<string, ResolvedHarness> = {};
  type Entry = NonNullable<FileConfig["harnesses"]>[string];
  const entries: Record<string, Entry | undefined> = { "claude-code": undefined, ...(file ?? {}) };
  for (const [name, entry] of Object.entries(entries)) {
    if (entry?.adapter === "a2a") {
      const a = DEFAULT_HARNESS_A2A;
      out[name] = {
        adapter: "a2a",
        enabled: entry.enabled ?? a.enabled,
        card: entry.card,
        ...(entry.tokenCommand !== undefined ? { tokenCommand: entry.tokenCommand } : {}),
        ...(entry.description !== undefined ? { description: entry.description } : {}),
        inputFrom: entry.inputFrom ?? a.inputFrom,
        idleMinutes: entry.idleMinutes ?? a.idleMinutes,
        configured: true,
      };
      continue;
    }
    const d = DEFAULT_HARNESS_CLAUDE_CODE;
    out[name] = {
      adapter: entry?.adapter ?? "claude-code",
      enabled: entry?.enabled ?? d.enabled,
      command: entry?.command ?? d.command,
      model: entry?.model ?? d.model,
      idleMinutes: entry?.idleMinutes ?? d.idleMinutes,
      configured: entry !== undefined,
    };
  }
  return out;
}

export function skillsEnabled(fileConfig: FileConfig, env: Env): boolean {
  return pickSkillsEnabled(fileConfig, env).value;
}

function pickSkillsEnabled(fileConfig: FileConfig, env: Env): { value: boolean; source: Source } {
  const noSkillsEnv = parseBool(env.TENTACLE_NO_SKILLS);
  return pick(noSkillsEnv !== undefined ? !noSkillsEnv : undefined, fileConfig.loadSkills, true);
}

/**
 * Whether a per-repo AGENTS.md is folded into the prompt: env
 * `TENTACLE_NO_AGENTS_MD` (truthy disables, falsy enables; wins) > file
 * `loadAgentsMd` > enabled. Exported for the same reason as `skillsEnabled`.
 */
export function agentsMdEnabled(fileConfig: FileConfig, env: Env): boolean {
  return pickAgentsMdEnabled(fileConfig, env).value;
}

function pickAgentsMdEnabled(fileConfig: FileConfig, env: Env): { value: boolean; source: Source } {
  const noAgentsEnv = parseBool(env.TENTACLE_NO_AGENTS_MD);
  return pick(noAgentsEnv !== undefined ? !noAgentsEnv : undefined, fileConfig.loadAgentsMd, true);
}

export interface ComposeSystemPromptInput {
  /** The identity prompt (env | PROMPT.md | default). */
  readonly identity: string;
  /** Contents of a per-repo AGENTS.md, if one was found and read. */
  readonly agentsMd?: string | undefined;
  readonly agentsEnabled: boolean;
  /** Discovered skills; the offered ones are cataloged. */
  readonly skills: readonly SkillInfo[];
}

/**
 * The system prompt, composed: the identity, then (when enabled and non-blank)
 * AGENTS.md as repo rules — additive, never replacing the identity — then the
 * skills catalog LAST, only when one is offered (with none the prompt stays
 * byte-identical). Pure: the one composition shared by start-up (`resolveConfig`)
 * and a context reset (`refreshSessionContext`), so they can never disagree.
 */
export function composeSystemPrompt(input: ComposeSystemPromptInput): {
  readonly systemPrompt: string;
  /** Whether AGENTS.md was folded in. */
  readonly agentsMdLoaded: boolean;
} {
  const { identity, agentsMd, agentsEnabled, skills } = input;
  const agentsMdLoaded = agentsEnabled && agentsMd !== undefined && agentsMd.trim() !== "";
  const withAgents = agentsMdLoaded
    ? `${identity.trimEnd()}\n\n${AGENTS_PROMPT_HEADER}\n\n${(agentsMd ?? "").trimEnd()}\n`
    : identity;
  const catalog = renderSkillsCatalog(skills);
  return {
    systemPrompt: catalog === "" ? withAgents : `${withAgents.trimEnd()}\n\n${catalog}\n`,
    agentsMdLoaded,
  };
}

export function resolveConfig(ctx: ResolveContext): ResolvedConfig {
  const { fileConfig, env, defaultCwd, promptFromFile, agentsMd } = ctx;
  // A new-shape file arrives already lowered (load.ts), so `model` is the old
  // settings object; a string here means nobody lowered it (a defensive default).
  const model =
    typeof fileConfig.model === "object" && fileConfig.model !== null ? fileConfig.model : {};

  const provider = pick<"openai" | "anthropic" | undefined>(
    parseProvider(env.TENTACLE_PROVIDER),
    model.provider,
    undefined,
  );
  const providerValue = provider.value ?? DEFAULT_PROVIDER;
  // The default endpoint follows the provider; an explicit baseURL always wins.
  const baseURL = pick(
    env.TENTACLE_MODEL_BASE_URL,
    model.baseURL,
    providerValue === "anthropic" ? DEFAULT_ANTHROPIC_BASE_URL : DEFAULT_BASE_URL,
  );
  const modelId = pick(env.TENTACLE_MODEL, model.model, DEFAULT_MODEL);
  // The workspace is the launch directory, as in Claude Code / opencode / pi:
  // rules (AGENTS.md), skills and tools all start from the same folder.
  const cwd = defaultCwd;
  const maxIterations = pick(
    parseIterationLimit(env.TENTACLE_MAX_ITERATIONS),
    fileConfig.maxIterations,
    DEFAULT_MAX_ITERATIONS,
  );
  const contextWindow = pick(
    parsePositiveInt(env.TENTACLE_CONTEXT_WINDOW),
    model.contextWindow,
    DEFAULT_CONTEXT_WINDOW,
  );
  const maxTokens = pick<number | undefined>(
    parsePositiveInt(env.TENTACLE_MAX_TOKENS),
    model.maxTokens,
    undefined,
  );
  // File-only, no env form and no default: a provider's documented limit is
  // the fallback and it differs by provider (review H1). Read straight off the
  // file, so it needs no `sources` entry (and no env var to trace).
  const maxImageBytes = model.maxImageBytes;
  // The sampling values are the model entry's own (model-providers S5a); no
  // env form and no default — unset sends nothing.
  const temperature = model.temperature;
  const topP = model.topP;
  const samplingExtra = pickSamplingExtra(model);
  const reasoningEffort = model.reasoningEffort;
  // File-only, like `maxImageBytes`: whether this model takes images at all.
  // The effective value (with the provider's default) is `imageLimits()`.
  const images =
    model.images ?? (model.input !== undefined ? model.input.includes("image") : undefined);
  // File-only too (docs/feat/image-view.md D6/D7). `imageDetail` is a top-level
  // setting since the new shape (D1); the old `model.imageDetail` still reads.
  const imageDetail = fileConfig.imageDetail ?? model.imageDetail;
  const imageTokens = model.imageTokens;
  // System prompt = identity (env | PROMPT.md | default). AGENTS.md, when
  // auto-loaded, is appended AFTER it as repo rules — additive, never replacing
  // the identity. Disable via env TENTACLE_NO_AGENTS_MD (truthy, wins) or file
  // `loadAgentsMd: false`. The `systemPrompt` source tracks the identity's
  // provenance; whether AGENTS.md was folded in is reported by `agentsMdLoaded`.
  const systemPrompt = pick(env.TENTACLE_SYSTEM_PROMPT, promptFromFile, DEFAULT_SYSTEM_PROMPT);
  const skills = skillsEnabled(fileConfig, env) ? (ctx.skills ?? []) : [];
  const composed = composeSystemPrompt({
    identity: systemPrompt.value,
    agentsMd,
    agentsEnabled: agentsMdEnabled(fileConfig, env),
    skills,
  });
  const agentsMdLoaded = composed.agentsMdLoaded;
  const systemPromptValue = composed.systemPrompt;
  // File-only, like `autoTitle`: no env form.
  const systemPromptEnvironment = pick(undefined, fileConfig.systemPromptEnvironment, true);
  const subagentsEnabled = pick(
    parseBool(env.TENTACLE_SUBAGENTS),
    fileConfig.subagents?.enabled,
    DEFAULT_SUBAGENTS_ENABLED,
  );
  const subagentMaxIterations = pick(
    parseIterationLimit(env.TENTACLE_SUBAGENT_MAX_ITERATIONS),
    fileConfig.subagents?.maxIterations,
    DEFAULT_SUBAGENT_MAX_ITERATIONS,
  );
  const subagentMaxTokens = pick(
    parseIterationLimit(env.TENTACLE_SUBAGENT_MAX_TOKENS),
    fileConfig.subagents?.maxTokens,
    DEFAULT_SUBAGENT_MAX_TOKENS,
  );
  const subagentExecution = pick<ToolExecutionMode>(
    parseToolExecution(env.TENTACLE_SUBAGENT_EXECUTION),
    fileConfig.subagents?.execution,
    DEFAULT_SUBAGENT_EXECUTION,
  );
  const subagentMaxParallel = pick(
    parsePositiveInt(env.TENTACLE_SUBAGENT_MAX_PARALLEL),
    fileConfig.subagents?.maxParallel,
    DEFAULT_SUBAGENT_MAX_PARALLEL,
  );
  const subagentsTwoWay = pick(
    parseBool(env.TENTACLE_SUBAGENTS_TWO_WAY),
    fileConfig.subagents?.twoWay,
    DEFAULT_SUBAGENTS_TWO_WAY,
  );
  // `autoTitle`/`titleModel` are top-level settings since the new shape (D1: they
  // are not about ONE model); an old-shape `model.*` still reads, and a profile
  // may set either.
  const autoTitle = pick(undefined, fileConfig.autoTitle ?? model.autoTitle, DEFAULT_AUTO_TITLE);
  // The title model: a model ID on the main endpoint (old shape), or an ALIAS
  // with its own provider (new shape, D2). Never both.
  const titleAlias =
    ctx.lowered !== undefined && Object.keys(ctx.lowered.providers).length > 0
      ? fileConfig.titleModel
      : undefined;
  const titleModel =
    titleAlias !== undefined ? undefined : (fileConfig.titleModel ?? model.titleModel);
  // File-only, like the two below: no env form.
  const contextAutoCompact = pick(
    undefined,
    fileConfig.context?.autoCompact,
    DEFAULT_CONTEXT_AUTO_COMPACT,
  );
  const contextAwarenessEnabled = pick(
    undefined,
    fileConfig.contextAwareness?.enabled,
    DEFAULT_CONTEXT_AWARENESS,
  );
  const contextAwarenessStepPercent = pick(
    undefined,
    fileConfig.contextAwareness?.stepPercent,
    DEFAULT_CONTEXT_STEP_PERCENT,
  );
  const contextResetEnabled = pick(
    parseBool(env.TENTACLE_CONTEXT_RESET),
    fileConfig.contextReset?.enabled,
    DEFAULT_CONTEXT_RESET_ENABLED,
  );
  const contextResetMaxPerMessage = pick(
    parseIterationLimit(env.TENTACLE_CONTEXT_RESET_MAX),
    fileConfig.contextReset?.maxPerMessage,
    DEFAULT_CONTEXT_RESET_MAX_PER_MESSAGE,
  );
  // File-only, like `contextAwareness`: no env form.
  const prune = fileConfig.contextPrune;
  const contextPruneEnabled = pick(undefined, prune?.enabled, DEFAULT_CONTEXT_PRUNE_ENABLED);
  const contextPruneAtPercent = pick(
    undefined,
    prune?.pruneAtPercent,
    DEFAULT_CONTEXT_PRUNE_AT_PERCENT,
  );
  const contextPruneMinGainPercent = pick(
    undefined,
    prune?.minGainPercent,
    DEFAULT_CONTEXT_PRUNE_MIN_GAIN_PERCENT,
  );
  const contextPruneKeepRecentRounds = pick(
    undefined,
    prune?.keepRecentRounds,
    DEFAULT_CONTEXT_PRUNE_KEEP_RECENT_ROUNDS,
  );
  const contextPruneOutputChars = pick(
    undefined,
    prune?.pruneOutputChars,
    DEFAULT_CONTEXT_PRUNE_OUTPUT_CHARS,
  );
  // Laptop-side (D9): it decides whether the agent is OFFERED `move_session`.
  // A pod reads its own value — the tool only proposes, and the owner's answer
  // still comes from the laptop's prompt. OFF by default (session-hop-ux OD8):
  // the setting is the opt-in.
  const sessionHopTool = pick(
    parseBool(env.TENTACLE_SESSION_HOP_TOOL),
    fileConfig.sessionHop?.tool,
    DEFAULT_SESSION_HOP_TOOL,
  );
  // Also laptop-side (owner decision 1): the tool dials with THIS host's engine
  // credentials, so the host decides — and by default it does not offer it.
  const workloadShellTool = pick(
    parseBool(env.TENTACLE_WORKLOAD_SHELL_TOOL),
    fileConfig.workloadShell?.tool,
    DEFAULT_WORKLOAD_SHELL_TOOL,
  );
  // File-only: the host that would show a container decides.
  const previewsEnabled = pick(undefined, fileConfig.previews?.enabled, DEFAULT_PREVIEWS_ENABLED);
  const previewsLinks = pick(undefined, fileConfig.previews?.links, DEFAULT_PREVIEWS_LINKS);
  // File-only, and the person's list EXTENDS the defaults (D1 decision 4): a
  // replace would let `[]` silently drop the password-manager protection.
  const desktopNeverCaptureFile = fileConfig.desktop?.neverCapture;
  const desktopNeverCapture: { value: string[]; source: Source } = {
    value: mergeNeverCapture(desktopNeverCaptureFile),
    source: desktopNeverCaptureFile !== undefined ? "file" : "default",
  };
  // The browser plugin's SITES (browser-asks-simplify R2-4): the person's own
  // entries; the browser adds its built-in vault list itself.
  const browserNeverCaptureOriginsFile = fileConfig.browser?.neverCaptureOrigins;
  const browserNeverCaptureOrigins: { value: string[]; source: Source } = {
    value: ownNeverCaptureOrigins(browserNeverCaptureOriginsFile),
    source: browserNeverCaptureOriginsFile !== undefined ? "file" : "default",
  };
  // File-only: the host that would publish decides. `true` (or an object) is
  // on; the object's `diagnostics` turns the phone's periodic report on too.
  const desktopLiveVideoFile = fileConfig.desktop?.liveVideo;
  const desktopLiveVideo = pick(
    undefined,
    desktopLiveVideoFile === undefined
      ? undefined
      : typeof desktopLiveVideoFile === "boolean"
        ? desktopLiveVideoFile
        : true,
    false,
  );
  const desktopLiveVideoDiagnostics = pick(
    undefined,
    typeof desktopLiveVideoFile === "object" && desktopLiveVideoFile !== null
      ? desktopLiveVideoFile.diagnostics
      : undefined,
    false,
  );
  // File-only, like `liveVideo`: the Mac's owner decides (feat/desktop-live-view-manual Q2).
  const desktopPhoneView = pick(undefined, fileConfig.desktop?.phoneView, false);
  // File-only too, and never with a variable of its own: a folder's `.env` sets those.
  const desktopAutoAllowApps = pick(undefined, fileConfig.desktop?.autoAllowApps, false);
  const appsEnabled = pick(undefined, fileConfig.apps?.enabled, DEFAULT_APPS_ENABLED);
  const appsDomain = pick(undefined, fileConfig.apps?.domain, DEFAULT_APPS_DOMAIN);
  // File-only, like `contextAwareness`: the host running the timer decides.
  const schedulesMaxJobs = pick(
    undefined,
    fileConfig.schedules?.maxJobs,
    DEFAULT_SCHEDULES_MAX_JOBS,
  );
  const schedulesMinIntervalMinutes = pick(
    undefined,
    fileConfig.schedules?.minIntervalMinutes,
    DEFAULT_SCHEDULES_MIN_INTERVAL_MINUTES,
  );
  const schedulesExpiryDays = pick(
    undefined,
    fileConfig.schedules?.expiryDays,
    DEFAULT_SCHEDULES_EXPIRY_DAYS,
  );
  const schedulesMaxAheadDays = pick(
    undefined,
    fileConfig.schedules?.maxAheadDays,
    DEFAULT_SCHEDULES_MAX_AHEAD_DAYS,
  );
  const schedulesPromptMaxChars = pick(
    undefined,
    fileConfig.schedules?.promptMaxChars,
    DEFAULT_SCHEDULES_PROMPT_MAX_CHARS,
  );
  const maxInlineOutputChars = pick(
    parseNonNegativeInt(env.TENTACLE_MAX_OUTPUT_CHARS),
    fileConfig.tools?.maxInlineOutputChars,
    DEFAULT_MAX_INLINE_OUTPUT_CHARS,
  );
  const toolOutputRetentionDays = pick(
    parseInteger(env.TENTACLE_TOOL_OUTPUT_RETENTION_DAYS),
    fileConfig.tools?.outputRetentionDays,
    DEFAULT_TOOL_OUTPUT_RETENTION_DAYS,
  );
  const redactSecrets = pick(
    parseBool(env.TENTACLE_REDACT_SECRETS),
    fileConfig.tools?.redactSecrets,
    DEFAULT_REDACT_SECRETS,
  );
  const summarizeLargeOutput = pick(
    parseBool(env.TENTACLE_SUMMARIZE_OUTPUT),
    fileConfig.tools?.summarizeLargeOutput,
    DEFAULT_SUMMARIZE_LARGE_OUTPUT,
  );
  const dedupOutput = pick(
    parseBool(env.TENTACLE_DEDUP_OUTPUT),
    fileConfig.tools?.dedupOutput,
    DEFAULT_DEDUP_OUTPUT,
  );
  const tabulateJson = pick(
    parseBool(env.TENTACLE_TABULATE_JSON),
    fileConfig.tools?.tabulateJson,
    DEFAULT_TABULATE_JSON,
  );
  const autoWake = pick(parseBool(env.TENTACLE_AUTO_WAKE), fileConfig.autoWake, DEFAULT_AUTO_WAKE);
  const toolExecution = pick<ToolExecutionMode>(
    parseToolExecution(env.TENTACLE_TOOL_EXECUTION),
    fileConfig.tools?.execution,
    DEFAULT_TOOL_EXECUTION,
  );
  const toolMaxParallel = pick(
    parsePositiveInt(env.TENTACLE_TOOL_MAX_PARALLEL),
    fileConfig.tools?.maxParallel,
    DEFAULT_TOOL_MAX_PARALLEL,
  );
  // The list REPLACES the default: `[]` = project only (docs/feat/write-tmpdir.md).
  const writableDirs = pick<readonly string[]>(
    parseDirList(env.TENTACLE_WRITABLE_DIRS),
    fileConfig.tools?.writableDirs,
    defaultWritableDirs(env),
  );

  // API key precedence: env var > file `apiKey` > file `apiKeyCommand`.
  let apiKey: string | undefined;
  let apiKeyCommand: string | undefined;
  let apiKeySource: ApiKeySource = "none";
  if (env.TENTACLE_MODEL_API_KEY) {
    apiKey = env.TENTACLE_MODEL_API_KEY;
    apiKeySource = "env";
  } else if (model.apiKey) {
    apiKey = model.apiKey;
    apiKeySource = "file";
  } else if (model.apiKeyCommand) {
    apiKeyCommand = model.apiKeyCommand;
    apiKeySource = "command";
  }
  // A provider's `"${NAME}"` (D3): the key is already interpolated; the SOURCE
  // and the NAME are what the message and a relay's `unavailable` need. An env
  // key still wins (it is not this file's).
  const mainInterpolated =
    ctx.lowered?.mainEntry !== undefined
      ? ctx.lowered.aliasKey[ctx.lowered.mainEntry]
      : ctx.lowered?.mainProviderKey;
  const apiKeyVariable = mainInterpolated?.variable;
  if (mainInterpolated !== undefined && apiKeySource !== "env") {
    apiKeySource = "interpolated";
  }

  // `models` over the EFFECTIVE main model (owner Q2): env and `--model` included.
  const mainModel = {
    provider: providerValue,
    baseURL: baseURL.value,
    model: modelId.value,
    contextWindow: contextWindow.value,
    ...(maxTokens.value !== undefined ? { maxTokens: maxTokens.value } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...samplingExtra,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(maxImageBytes !== undefined ? { maxImageBytes } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
  };
  const models: Record<string, ResolvedModel> = {};
  for (const [name, entry] of Object.entries(fileConfig.models ?? {})) {
    const resolvedEntry = resolveModelEntry(
      mainModel,
      entry,
      // A new-shape alias inherits nothing from the main model (D2).
      ctx.lowered === undefined || Object.keys(ctx.lowered.providers).length === 0,
    );
    const interpolated = ctx.lowered?.aliasKey[name];
    models[name] =
      interpolated === undefined
        ? resolvedEntry
        : {
            ...resolvedEntry,
            apiKeySource: "interpolated",
            apiKeyVariable: interpolated.variable,
          };
  }
  const subagentModels: Record<string, string> = {};
  for (const [type, block] of Object.entries(fileConfig.subagents?.types ?? {})) {
    if (block.model !== undefined) {
      subagentModels[type] = block.model;
    }
  }
  const selectableModels = [...new Set(fileConfig.subagents?.selectableModels ?? [])];
  const harnesses = resolveHarnesses(fileConfig.harnesses);

  return {
    provider: providerValue,
    baseURL: baseURL.value,
    model: modelId.value,
    autoTitle: autoTitle.value,
    ...(titleModel !== undefined ? { titleModel } : {}),
    ...(titleAlias !== undefined ? { titleAlias } : {}),
    ...(ctx.lowered?.mainEntry !== undefined ? { mainEntry: ctx.lowered.mainEntry } : {}),
    cwd,
    maxIterations: maxIterations.value,
    contextWindow: contextWindow.value,
    context: { autoCompact: contextAutoCompact.value },
    contextAwareness: {
      enabled: contextAwarenessEnabled.value,
      stepPercent: contextAwarenessStepPercent.value,
    },
    contextReset: {
      enabled: contextResetEnabled.value,
      maxPerMessage: contextResetMaxPerMessage.value,
    },
    contextPrune: {
      enabled: contextPruneEnabled.value,
      pruneAtPercent: contextPruneAtPercent.value,
      minGainPercent: contextPruneMinGainPercent.value,
      keepRecentRounds: contextPruneKeepRecentRounds.value,
      pruneOutputChars: contextPruneOutputChars.value,
    },
    sessionHop: { tool: sessionHopTool.value },
    workloadShell: { tool: workloadShellTool.value },
    previews: { enabled: previewsEnabled.value, links: previewsLinks.value },
    desktop: {
      neverCapture: desktopNeverCapture.value,
      liveVideo: desktopLiveVideo.value,
      liveVideoDiagnostics: desktopLiveVideoDiagnostics.value,
      phoneView: desktopPhoneView.value,
      autoAllowApps: desktopAutoAllowApps.value,
    },
    browser: { neverCaptureOrigins: browserNeverCaptureOrigins.value },
    apps: { enabled: appsEnabled.value, domain: appsDomain.value },
    schedules: {
      maxJobs: schedulesMaxJobs.value,
      minIntervalMinutes: schedulesMinIntervalMinutes.value,
      expiryDays: schedulesExpiryDays.value,
      maxAheadDays: schedulesMaxAheadDays.value,
      promptMaxChars: schedulesPromptMaxChars.value,
    },
    ...(maxTokens.value !== undefined ? { maxTokens: maxTokens.value } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...samplingExtra,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(maxImageBytes !== undefined ? { maxImageBytes } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(imageDetail !== undefined ? { imageDetail } : {}),
    ...(imageTokens !== undefined ? { imageTokens } : {}),
    systemPrompt: systemPromptValue,
    promptIdentity: systemPrompt.value,
    agentsMdLoaded,
    systemPromptEnvironment: systemPromptEnvironment.value,
    skills,
    subagentsEnabled: subagentsEnabled.value,
    subagentMaxIterations: subagentMaxIterations.value,
    subagentMaxTokens: subagentMaxTokens.value,
    subagentExecution: subagentExecution.value,
    subagentMaxParallel: subagentMaxParallel.value,
    subagentsTwoWay: subagentsTwoWay.value,
    ...(ctx.agentTaskDescription !== undefined
      ? { agentTaskDescription: ctx.agentTaskDescription }
      : {}),
    models,
    subagentModels,
    selectableModels,
    harnesses,
    maxInlineOutputChars: maxInlineOutputChars.value,
    toolOutputRetentionDays: toolOutputRetentionDays.value,
    redactSecrets: redactSecrets.value,
    summarizeLargeOutput: summarizeLargeOutput.value,
    dedupOutput: dedupOutput.value,
    tabulateJson: tabulateJson.value,
    autoWake: autoWake.value,
    toolExecution: { mode: toolExecution.value, maxParallel: toolMaxParallel.value },
    writableDirs: writableDirs.value,
    disabledTools: disabledToolsOf(fileConfig.tools?.enabled ?? {}),
    ...(fileConfig.tools?.enabled !== undefined ? { toolsEnabled: fileConfig.tools.enabled } : {}),
    ...(fileConfig.skills?.builtin !== undefined
      ? { builtinSkillsEnabled: fileConfig.skills.builtin }
      : {}),
    ...(fileConfig.engine !== undefined ? { engine: fileConfig.engine } : {}),
    ...(fileConfig.network !== undefined ? { network: fileConfig.network } : {}),
    ...(fileConfig.rm !== undefined ? { rm: fileConfig.rm } : {}),
    ...(fileConfig.detach !== undefined ? { detach: fileConfig.detach } : {}),
    ...(fileConfig.tui !== undefined ? { tui: fileConfig.tui } : {}),
    ...(fileConfig.beta !== undefined ? { beta: fileConfig.beta } : {}),
    ...(fileConfig.sessions !== undefined ? { sessions: fileConfig.sessions } : {}),
    ...(fileConfig.voice !== undefined ? { voice: fileConfig.voice } : {}),
    ...(fileConfig.relay !== undefined ? { relay: fileConfig.relay } : {}),
    ...(fileConfig.push !== undefined ? { push: fileConfig.push } : {}),
    ...(fileConfig.liveActivity !== undefined ? { liveActivity: fileConfig.liveActivity } : {}),
    ...(fileConfig.mount !== undefined ? { mount: fileConfig.mount } : {}),
    hooks: fileConfig.hooks ?? [],
    // MCP servers are file-only (no env form); empty when unset.
    mcpServers: fileConfig.mcpServers ?? {},
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(apiKeyCommand !== undefined ? { apiKeyCommand } : {}),
    apiKeySource,
    ...(apiKeyVariable !== undefined ? { apiKeyVariable } : {}),
    providers: ctx.lowered?.providers ?? {},
    sources: {
      provider: provider.source,
      baseURL: baseURL.source,
      model: modelId.source,
      maxIterations: maxIterations.source,
      contextWindow: contextWindow.source,
      maxTokens: maxTokens.source,
      systemPrompt: systemPrompt.source,
      subagentsEnabled: subagentsEnabled.source,
      subagentMaxIterations: subagentMaxIterations.source,
      subagentMaxTokens: subagentMaxTokens.source,
      subagentExecution: subagentExecution.source,
      subagentMaxParallel: subagentMaxParallel.source,
      subagentsTwoWay: subagentsTwoWay.source,
      agentTaskDescription: ctx.agentTaskDescription !== undefined ? "file" : "default",
      autoTitle: autoTitle.source,
      loadAgentsMd: pickAgentsMdEnabled(fileConfig, env).source,
      systemPromptEnvironment: systemPromptEnvironment.source,
      loadSkills: pickSkillsEnabled(fileConfig, env).source,
      contextAutoCompact: contextAutoCompact.source,
      contextAwarenessEnabled: contextAwarenessEnabled.source,
      contextAwarenessStepPercent: contextAwarenessStepPercent.source,
      contextResetEnabled: contextResetEnabled.source,
      contextResetMaxPerMessage: contextResetMaxPerMessage.source,
      contextPruneEnabled: contextPruneEnabled.source,
      contextPruneAtPercent: contextPruneAtPercent.source,
      contextPruneMinGainPercent: contextPruneMinGainPercent.source,
      contextPruneKeepRecentRounds: contextPruneKeepRecentRounds.source,
      contextPruneOutputChars: contextPruneOutputChars.source,
      sessionHopTool: sessionHopTool.source,
      workloadShellTool: workloadShellTool.source,
      previewsEnabled: previewsEnabled.source,
      previewsLinks: previewsLinks.source,
      desktopNeverCapture: desktopNeverCapture.source,
      browserNeverCaptureOrigins: browserNeverCaptureOrigins.source,
      desktopLiveVideo: desktopLiveVideo.source,
      desktopLiveVideoDiagnostics: desktopLiveVideoDiagnostics.source,
      desktopPhoneView: desktopPhoneView.source,
      desktopAutoAllowApps: desktopAutoAllowApps.source,
      appsEnabled: appsEnabled.source,
      appsDomain: appsDomain.source,
      schedulesMaxJobs: schedulesMaxJobs.source,
      schedulesMinIntervalMinutes: schedulesMinIntervalMinutes.source,
      schedulesExpiryDays: schedulesExpiryDays.source,
      schedulesMaxAheadDays: schedulesMaxAheadDays.source,
      schedulesPromptMaxChars: schedulesPromptMaxChars.source,
      maxInlineOutputChars: maxInlineOutputChars.source,
      toolOutputRetentionDays: toolOutputRetentionDays.source,
      redactSecrets: redactSecrets.source,
      summarizeLargeOutput: summarizeLargeOutput.source,
      dedupOutput: dedupOutput.source,
      tabulateJson: tabulateJson.source,
      autoWake: autoWake.source,
      toolExecution: toolExecution.source,
      toolMaxParallel: toolMaxParallel.source,
      writableDirs: writableDirs.source,
    },
  };
}

/**
 * The startup notice for a title setting that does nothing: `titleModel` set
 * while `autoTitle` is off (docs/feat/session-titles.md). `null` otherwise.
 * Shown once through the caller's notice path, never a raw terminal write.
 */
export function titleConfigNotice(config: {
  readonly autoTitle: boolean;
  readonly titleModel?: string;
  readonly titleAlias?: string;
}): string | null {
  if (config.titleAlias !== undefined && !config.autoTitle) {
    return "titleModel is set but autoTitle is false; titles are not generated";
  }
  return config.titleModel !== undefined && !config.autoTitle
    ? "model.titleModel is set but model.autoTitle is false; titles are not generated"
    : null;
}
