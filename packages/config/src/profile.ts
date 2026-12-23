/**
 * Pure profile merge (docs/feat/config-profiles.md): fold the named profile of
 * the user's own config file over its base settings. No I/O; `load.ts` turns a
 * failure into a `ConfigError`.
 *
 * Rules: a top-level setting in the profile wins; `subagents`/`tools`/
 * `contextAwareness`/`contextReset`/`contextPrune`/`schedules`/`mount`/`detach`/`tui`/`beta` merge per key
 * (and `tools.enabled` per key inside, docs/feat/tool-toggles.md; `skills`
 * likewise, with `skills.builtin` per name); `model` merges per key EXCEPT the connection group (provider, baseURL,
 * apiKey, apiKeyCommand), which moves as a unit, so a key is never sent to an
 * endpoint it was not configured for; `mcpServers` merge by name (a definition
 * is replaced whole, `null` removes it); `models` and `subagents.types` merge by
 * name, a profile's entry replacing the base one WHOLE (docs/feat/models-map.md,
 * owner Q5: a base key never pairs with a profile's endpoint). The result never
 * carries `profiles`.
 */
import type { FileConfig, McpServerConfig, ModelConfig } from "./schema.ts";

export type ProfileResult =
  | { readonly ok: true; readonly config: FileConfig }
  | { readonly ok: false; readonly reason: string };

/**
 * The `model` keys that identify an endpoint and its credentials. Shared with a
 * `models` entry's resolution (`models.ts`): the same unit, the same rule.
 */
export const CONNECTION_KEYS = ["provider", "baseURL", "apiKey", "apiKeyCommand"] as const;

function mergeModel(base: FileConfig["model"], over: ModelConfig | string): FileConfig["model"] {
  // A profile naming an ALIAS replaces the base's model whole (new shape).
  if (typeof over === "string") {
    return over;
  }
  // A mixed pair is refused by the schema; stay total for a partial fixture.
  if (typeof base === "string" || base === undefined) {
    return over;
  }
  const merged: ModelConfig = { ...base };
  // `images` and `input` say one thing: the profile's form replaces the base's.
  if (over.images !== undefined || over.input !== undefined) {
    for (const key of ["images", "input"] as const) {
      delete merged[key];
    }
  }
  if (CONNECTION_KEYS.some((key) => over[key] !== undefined)) {
    for (const key of CONNECTION_KEYS) {
      delete merged[key];
    }
  }
  return { ...merged, ...over };
}

function mergeServers(
  base: Readonly<Record<string, McpServerConfig>> | undefined,
  over: Readonly<Record<string, McpServerConfig | null>>,
): Record<string, McpServerConfig> {
  const merged: Record<string, McpServerConfig> = { ...base };
  for (const [name, server] of Object.entries(over)) {
    if (server === null) {
      delete merged[name];
    } else {
      merged[name] = server;
    }
  }
  return merged;
}

export function applyProfile(file: FileConfig, name: string | undefined): ProfileResult {
  const { profiles, ...base } = file;
  if (name === undefined) {
    return { ok: true, config: base };
  }
  const profile = profiles && Object.hasOwn(profiles, name) ? profiles[name] : undefined;
  if (!profile) {
    const defined = Object.keys(profiles ?? {});
    return {
      ok: false,
      reason: `unknown profile ${JSON.stringify(name)} (${
        defined.length > 0 ? `defined: ${defined.join(", ")}` : "no profiles defined"
      })`,
    };
  }
  const {
    model,
    models,
    subagents,
    tools,
    context,
    contextAwareness,
    contextReset,
    contextPrune,
    sessionHop,
    workloadShell,
    apps,
    previews,
    desktop,
    browser,
    schedules,
    mcpServers,
    mount,
    detach,
    tui,
    beta,
    skills,
    ...scalars
  } = profile;
  const config: FileConfig = { ...base, ...scalars };
  if (skills) {
    // `skills.builtin` merges per name, as `tools.enabled` does.
    config.skills = {
      ...base.skills,
      ...skills,
      ...(base.skills?.builtin !== undefined || skills.builtin !== undefined
        ? { builtin: { ...base.skills?.builtin, ...skills.builtin } }
        : {}),
    };
  }
  if (mount) {
    config.mount = { ...base.mount, ...mount };
  }
  if (detach) {
    config.detach = { ...base.detach, ...detach };
  }
  if (beta) {
    config.beta = { ...base.beta, ...beta };
  }
  if (tui) {
    config.tui = { ...base.tui, ...tui };
  }
  if (model) {
    config.model = mergeModel(base.model, model);
  }
  if (models) {
    config.models = { ...base.models, ...models };
  }
  if (subagents) {
    // The description's two forms are one setting: the profile's replaces the base's.
    const { agentTaskDescription, agentTaskDescriptionFile, ...rest } = base.subagents ?? {};
    const profileHasOne =
      subagents.agentTaskDescription !== undefined ||
      subagents.agentTaskDescriptionFile !== undefined;
    config.subagents = {
      ...rest,
      ...(!profileHasOne && agentTaskDescription !== undefined ? { agentTaskDescription } : {}),
      ...(!profileHasOne && agentTaskDescriptionFile !== undefined
        ? { agentTaskDescriptionFile }
        : {}),
      ...subagents,
      ...(rest.types !== undefined || subagents.types !== undefined
        ? { types: { ...rest.types, ...subagents.types } }
        : {}),
    };
  }
  if (context) {
    config.context = { ...base.context, ...context };
  }
  if (contextAwareness) {
    config.contextAwareness = { ...base.contextAwareness, ...contextAwareness };
  }
  if (contextReset) {
    config.contextReset = { ...base.contextReset, ...contextReset };
  }
  if (contextPrune) {
    config.contextPrune = { ...base.contextPrune, ...contextPrune };
  }
  if (sessionHop) {
    config.sessionHop = { ...base.sessionHop, ...sessionHop };
  }
  if (workloadShell) {
    config.workloadShell = { ...base.workloadShell, ...workloadShell };
  }
  if (apps) {
    config.apps = { ...base.apps, ...apps };
  }
  if (previews) {
    config.previews = { ...base.previews, ...previews };
  }
  if (desktop) {
    config.desktop = { ...base.desktop, ...desktop };
  }
  if (browser) {
    config.browser = { ...base.browser, ...browser };
  }
  if (schedules) {
    config.schedules = { ...base.schedules, ...schedules };
  }
  if (tools) {
    // `tools.enabled` merges per key too (docs/feat/tool-toggles.md Q3): a lean
    // profile adds its switches to the base's, and `true` undoes a base `false`.
    config.tools = {
      ...base.tools,
      ...tools,
      ...(base.tools?.enabled !== undefined || tools.enabled !== undefined
        ? { enabled: { ...base.tools?.enabled, ...tools.enabled } }
        : {}),
    };
  }
  if (mcpServers) {
    config.mcpServers = mergeServers(base.mcpServers, mcpServers);
  }
  return { ok: true, config };
}
