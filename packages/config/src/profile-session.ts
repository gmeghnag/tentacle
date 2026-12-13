import type { TentacleConfig } from "./load.ts";
/**
 * Profile switching for a LIVE session (docs/feat/model-providers-s4.md D2):
 * what `/profile` changes from the next turn, and what needs a restart. Pure:
 * no I/O, no model calls. `load.ts` carries the start-time copy the CLI prepares
 * a profile from; `cli/src/profile-switch.ts` folds the prepared config over the
 * start one with `sessionOverlay`.
 *
 * The classification is an ALLOWLIST, exhaustive at compile time (S4-OD3): a new
 * schema key is a type error until it is called `session` or `process`. Session
 * = the settings a live agent can be rebuilt with; everything else belongs to
 * the process (hooks, MCP servers, packages, writable dirs, relay, push, …) and
 * is named in the row / the warning as `restart to apply`.
 */
import { applyProfile } from "./profile.ts";
import type { FileConfig, ProfileConfig } from "./schema.ts";

/** What a live session rebuild may change, or what needs a restart. */
export type ProfileKeyScope = "session" | "process";

/**
 * Every top-level profile key, classified (S4-OD3/D12). Exhaustive: adding a
 * key to `ProfileSchema` without classifying it here is a compile error.
 */
export const PROFILE_KEY_SCOPE = {
  model: "session",
  autoTitle: "session",
  titleModel: "session",
  imageDetail: "process",
  models: "process",
  hooks: "process",
  systemPromptFile: "session",
  loadAgentsMd: "session",
  systemPromptEnvironment: "session",
  loadSkills: "session",
  skills: "session",
  maxIterations: "session",
  subagents: "session",
  harnesses: "process",
  context: "session",
  contextAwareness: "session",
  contextReset: "session",
  contextPrune: "session",
  sessionHop: "process",
  workloadShell: "process",
  previews: "process",
  desktop: "process",
  apps: "process",
  schedules: "process",
  autoWake: "process",
  engine: "process",
  network: "process",
  rm: "process",
  detach: "process",
  tui: "process",
  beta: "process",
  sessions: "process",
  // Read at each agent build (the browser tools' gate), so a live profile
  // switch applies it from the next turn (docs/feat/browser-auto-approve.md).
  browser: "session",
  voice: "process",
  relay: "process",
  push: "process",
  liveActivity: "process",
  mount: "process",
  mcpServers: "process",
  packages: "process",
  tools: "session", // only `tools.enabled`; the other sub-keys are process (below)
} satisfies Record<keyof ProfileConfig, ProfileKeyScope>;

/** `tools`' own keys, classified the same way (`tools.enabled` only is session). */
export const TOOL_KEY_SCOPE = {
  maxInlineOutputChars: "process",
  outputRetentionDays: "process",
  redactSecrets: "process",
  dedupOutput: "process",
  tabulateJson: "process",
  summarizeLargeOutput: "process",
  execution: "process",
  maxParallel: "process",
  writableDirs: "process",
  enabled: "session",
} satisfies Record<keyof NonNullable<ProfileConfig["tools"]>, ProfileKeyScope>;

/**
 * The `TentacleConfig` fields the session's settings produce (S4-OD3). The
 * overlay takes THESE from the profile's load and every other field from the
 * start config, by reference. Only `model`'s own connection fields travel with
 * it: a profile cannot name `providers` (OD4), so every profile sees the same
 * servers and keys — only which alias is the main model differs.
 */
const SESSION_CONFIG_KEYS = [
  "provider",
  "baseURL",
  "model",
  "contextWindow",
  "maxTokens",
  "maxImageBytes",
  "images",
  "imageTokens",
  "apiKey",
  "apiKeyVariable",
  "apiKeyCommand",
  "sources",
  "mainEntry",
  "mainProvider",
  "mainProviderModels",
  "namedProvider",
  "namedByFlag",
  "mainProviderAnswer",
  "autoTitle",
  "titleModel",
  "titleAlias",
  "subagentsEnabled",
  "subagentMaxIterations",
  "subagentMaxTokens",
  "subagentExecution",
  "subagentMaxParallel",
  "subagentsTwoWay",
  "agentTaskDescription",
  "subagentModels",
  "selectableModels",
  "disabledTools",
  "toolsEnabled",
  "builtinSkillsEnabled",
  "skillsEnabled",
  "skills",
  "skillDiagnostics",
  "agentsMdEnabled",
  "agentsMdContent",
  "agentsPath",
  "systemPrompt",
  "promptIdentity",
  "systemPromptEnvironment",
  "maxIterations",
  "context",
  "contextAwareness",
  "contextReset",
  "contextPrune",
  "browser",
  "profile",
] as const satisfies readonly (keyof TentacleConfig)[];

/**
 * The start config with ONLY the session fields taken from the profile's load
 * (S4-OD3): every process-level field stays the start's, by reference.
 */
export function sessionOverlay(start: TentacleConfig, loaded: TentacleConfig): TentacleConfig {
  const next = { ...start } as TentacleConfig & Record<string, unknown>;
  const from = loaded as unknown as Record<string, unknown>;
  const into = next as unknown as Record<string, unknown>;
  for (const key of SESSION_CONFIG_KEYS) {
    if (from[key] === undefined) {
      // An optional field the profile does not set must be GONE, not inherited
      // (a start `titleModel` the chosen profile clears).
      delete into[key];
    } else {
      into[key] = from[key];
    }
  }
  return next;
}

/** JSON-value deep equality, key order independent (the restart diff). */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => deepEqual(value, b[index]));
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!deepEqual(left[key], right[key])) {
      return false;
    }
  }
  return true;
}

/**
 * The process-level keys whose EFFECTIVE value differs between the run's start
 * profile and `name` (S4-OD5): dotted names (e.g. `tools.writableDirs`), sorted.
 * The start row shows none. A `tools` sub-key that differs is `tools.<key>`;
 * `tools.enabled` never appears (it is a session setting).
 */
export function restartKeys(
  file: FileConfig,
  startName: string | null | undefined,
  name: string | null | undefined,
): string[] {
  const start = applyProfile(file, startName ?? undefined);
  const target = applyProfile(file, name ?? undefined);
  if (!start.ok || !target.ok) {
    return [];
  }
  const base = start.config as unknown as Record<string, unknown>;
  const next = target.config as unknown as Record<string, unknown>;
  const changed = new Set([...Object.keys(base), ...Object.keys(next)]);
  const restart: string[] = [];
  for (const key of changed) {
    if (key === "tools") {
      const baseTools = (base.tools ?? {}) as Record<string, unknown>;
      const nextTools = (next.tools ?? {}) as Record<string, unknown>;
      const toolKeys = new Set([...Object.keys(baseTools), ...Object.keys(nextTools)]);
      for (const toolKey of toolKeys) {
        if (TOOL_KEY_SCOPE[toolKey as keyof typeof TOOL_KEY_SCOPE] !== "process") {
          continue;
        }
        if (!deepEqual(baseTools[toolKey], nextTools[toolKey])) {
          restart.push(`tools.${toolKey}`);
        }
      }
      continue;
    }
    if (PROFILE_KEY_SCOPE[key as keyof typeof PROFILE_KEY_SCOPE] !== "process") {
      continue;
    }
    if (!deepEqual(base[key], next[key])) {
      restart.push(key);
    }
  }
  return restart.sort();
}

/**
 * A row's display label (S4-OD1): the base is `default`, or `no profile` when
 * the config defines a profile literally named `default` (so `/profile default`
 * is unambiguous).
 */
export function profileLabel(name: string | null, file: FileConfig): string {
  if (name !== null) {
    return name;
  }
  return file.profiles !== undefined && Object.hasOwn(file.profiles, "default")
    ? "no profile"
    : "default";
}

/** One row of `session/profiles` (D1), without the discovery enrichment. */
export interface ProfileRow {
  readonly name: string | null;
  readonly label: string;
  /** The model alias, or an old-shape id; absent when a provider server must name it. */
  readonly model?: string;
  /** The row's model names a PROVIDER (P6): ask its server for the id. */
  readonly provider?: string;
  readonly restart: readonly string[];
}

/** The config's rows, the base first (S4-OD9). Pure; the CLI adds discovery. */
export function profileRows(file: FileConfig, startName: string | null | undefined): ProfileRow[] {
  const names: (string | null)[] = [null, ...Object.keys(file.profiles ?? {})];
  return names.map((name) => {
    const applied = applyProfile(file, name ?? undefined);
    const config = applied.ok ? applied.config : {};
    const row: {
      name: string | null;
      label: string;
      model?: string;
      provider?: string;
      restart: string[];
    } = {
      name,
      label: profileLabel(name, file),
      restart: restartKeys(file, startName, name),
    };
    const model = config.model;
    if (typeof model === "string") {
      if (config.providers !== undefined && Object.hasOwn(config.providers, model)) {
        row.provider = model;
      } else {
        row.model = model;
      }
    } else if (typeof model === "object" && model !== null && typeof model.model === "string") {
      row.model = model.model;
    }
    return row;
  });
}

/**
 * The profile a row names, or the row `null` means (S4-OD1): `/profile default`
 * is the profile literally named `default` when one exists, else the base file.
 */
export function profileChoice(file: FileConfig, name: string | null): string | undefined {
  if (name !== null) {
    return name;
  }
  return file.profiles !== undefined && Object.hasOwn(file.profiles, "default")
    ? "default"
    : undefined;
}
