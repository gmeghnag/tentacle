/**
 * The new config shape — `providers` + one alias per model
 * (docs/feat/model-providers.md D1/D2/D3). Pure: no I/O, no clocks.
 *
 *  - `modelShapeIssues`: the shape's own rules (a mixed file, a duplicate
 *    alias, a provider/alias name clash, a reserved name, an unknown alias,
 *    `input` beside `images`, two key forms on one provider). Called by the
 *    file schema, so `loadConfig` and `config set`'s whole-file check refuse
 *    exactly the same file.
 *  - `interpolateProviderKeys`: `${NAME}` in a provider's `apiKey`, read from
 *    the environment at load, in memory only. An old-shape `apiKey` stays
 *    literal; nothing else in the file is replaced.
 *  - `lowerProviders`: BOTH shapes become the one internal form `resolveConfig`
 *    reads (`model` as the old settings object, `models` as the old entries),
 *    so the rest of the app never sees the file shape. An old-shape file comes
 *    back untouched, which is why its behaviour cannot move.
 */
import {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_BASE_URL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
} from "./defaults.ts";
import { applyProfile } from "./profile.ts";
import type {
  FileConfig,
  ModelConfig,
  ModelEntryConfig,
  ProviderConfig,
  ProviderModelConfig,
} from "./schema.ts";

/** `openai` (any `/v1/chat/completions`) or `anthropic` (native Messages API). */
type ProviderKind = "openai" | "anthropic";

/** One model limit a level can state; `images` is what `input` becomes. */
export type ModelLimitKey =
  | "contextWindow"
  | "maxTokens"
  | "maxImageBytes"
  | "imageTokens"
  | "images";

/** A level's limits as written (`input: ["text","image"]` reads as `images: true`). */
export interface ModelLimits {
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly imageTokens?: number | undefined;
  readonly images?: boolean | undefined;
}

/** A level's limits, with `input` folded into `images` (`input` lists what it takes in). */
export function limitsOf(level: {
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly imageTokens?: number | undefined;
  readonly images?: boolean | undefined;
  readonly input?: readonly string[] | undefined;
}): ModelLimits {
  return {
    contextWindow: level.contextWindow,
    maxTokens: level.maxTokens,
    maxImageBytes: level.maxImageBytes,
    imageTokens: level.imageTokens,
    images: level.images ?? (level.input !== undefined ? level.input.includes("image") : undefined),
  };
}

/** A provider's key as the file wrote it: the `${VAR}` NAME, and its value at load. */
export interface ProviderKey {
  readonly variable: string;
  /** Absent: the variable is missing or empty, so the provider has no key. */
  readonly value?: string;
}

/**
 * A key that came from `${NAME}`: `variable` is the NAME, kept for the one
 * message that names it (never the value). `hasKey` false: no key at all.
 */
export interface AliasKey {
  readonly variable: string;
  readonly hasKey: boolean;
}

/** One provider, resolved enough to hide its key file and to name it in a message. */
export interface LoweredProvider {
  readonly name: string;
  readonly provider: ProviderKind;
  readonly baseURL: string;
  /** The aliases it defines, in file order. */
  readonly models: readonly string[];
  readonly apiKeySource: "interpolated" | "file" | "command" | "none";
  /** Whether the provider has a key at all (a `${VAR}` that is set, a file key, a command). */
  readonly hasKey?: boolean;
  /** The `${VAR}` NAME when the key came from the environment (never the value). */
  readonly apiKeyVariable?: string;
  /** The command whose stdout is the key: its file is hidden from a container. */
  readonly apiKeyCommand?: string;
  /** This provider's sensors-notice override (unset: on only for `anthropic`/`openai`). */
  readonly sensorsWarning?: boolean;
  /**
   * The limits this provider sets for every model it defines, `input` folded
   * into `images` (docs/feat/model-providers-s2.md D3): a discovered pick of
   * one of its servers starts from these.
   */
  readonly limits?: ModelLimits;
}

/** What `lowerProviders` gives `resolveConfig` and the two readers beside it. */
export interface LoweredProviders {
  /** The old-shape view: `model` is a settings object, `models` the entries map. */
  readonly fileConfig: FileConfig;
  /** The alias the main model came from (the status bar shows it, D4). */
  readonly mainEntry?: string;
  /** The provider the main model names (`"model": "home"`): its model id is not known yet. */
  readonly mainProvider?: string;
  /** That provider's `${VAR}` key (for the missing-key line). */
  readonly mainProviderKey?: AliasKey;
  /** Every provider, including those with NO alias (their key file is hidden too). */
  readonly providers: Readonly<Record<string, LoweredProvider>>;
  /** Per alias: the limits the user really set (never a tentacle default). */
  readonly limitsSet: Readonly<Record<string, readonly ModelLimitKey[]>>;
  /** Per alias: a key that came from `${VAR}` (the schema cannot hold this). */
  readonly aliasKey: Readonly<Record<string, AliasKey>>;
}

/** Names that cannot be an alias or a provider (`/model default` means "the start model"). */
const RESERVED_NAMES = new Set(["default"]);

const has = (map: Readonly<Record<string, unknown>> | undefined, key: string): boolean =>
  map !== undefined && Object.hasOwn(map, key);

const objectModel = (model: FileConfig["model"]): ModelConfig | undefined =>
  typeof model === "object" && model !== null ? model : undefined;

/** The alias → owning provider path (`providers.<name>`), in file order. */
export function aliasOwners(
  providers: Readonly<Record<string, ProviderConfig>> | undefined,
): Map<string, string> {
  const owners = new Map<string, string>();
  for (const [name, provider] of Object.entries(providers ?? {})) {
    for (const alias of Object.keys(provider.models ?? {})) {
      if (!owners.has(alias)) {
        owners.set(alias, `providers.${name}`);
      }
    }
  }
  return owners;
}

/** The aliases one provider defines, in file order. */
function aliasesOf(provider: ProviderConfig | undefined): string[] {
  return Object.keys(provider?.models ?? {});
}

/** Where a level states what it takes in: `images` (older) or `input` (D1). */
function limitIssues(
  label: string,
  level: { readonly images?: boolean | undefined; readonly input?: readonly string[] | undefined },
): string[] {
  return level.images !== undefined && level.input !== undefined
    ? [`${label}: set either "images" or "input", not both`]
    : [];
}

/** The main model of a new-shape file: an alias or a provider name, never a raw server id (D1/D5). */
function mainRefIssues(
  name: string,
  aliases: ReadonlyMap<string, string>,
  providers: Readonly<Record<string, ProviderConfig>>,
): string[] {
  if (aliases.has(name)) {
    return [];
  }
  if (has(providers, name)) {
    // A provider name is the MAIN model only (S3-A): the server says which model.
    return [];
  }
  return [`model: ${JSON.stringify(name)} is not a model alias (${definedAliases(aliases)})`];
}

function definedAliases(aliases: ReadonlyMap<string, string>): string {
  return aliases.size > 0 ? `defined: ${[...aliases.keys()].join(", ")}` : "no aliases defined";
}

/** The alias references one merged view may hold: `model`, `titleModel`, `subagents.*`. */
function refIssues(
  view: FileConfig,
  aliases: ReadonlyMap<string, string>,
  providers: Readonly<Record<string, ProviderConfig>>,
  prefix: string,
): string[] {
  const issues: string[] = [];
  if (typeof view.model === "string") {
    issues.push(...mainRefIssues(view.model, aliases, providers).map((m) => `${prefix}${m}`));
  }
  if (view.titleModel !== undefined && !aliases.has(view.titleModel)) {
    issues.push(
      `${prefix}titleModel: ${JSON.stringify(view.titleModel)} is not a model alias (${definedAliases(aliases)})`,
    );
  }
  for (const [type, block] of Object.entries(view.subagents?.types ?? {})) {
    if (block.model !== undefined && !aliases.has(block.model)) {
      issues.push(
        `${prefix}subagents.types.${type}.model: ${JSON.stringify(block.model)} is not a model alias (${definedAliases(aliases)})`,
      );
    }
  }
  for (const name of view.subagents?.selectableModels ?? []) {
    if (!aliases.has(name)) {
      issues.push(
        `${prefix}subagents.selectableModels: ${JSON.stringify(name)} is not a model alias (${definedAliases(aliases)})`,
      );
    }
  }
  return issues;
}

const MIXED = "this file mixes the two config shapes: remove";

/**
 * Every rule of the provider/model shape (docs/feat/model-providers.md D1),
 * each a clear start-up error naming the exact keys. The `input`-beside-
 * `images` and `apiKey`-beside-`apiKeyCommand` rules apply to BOTH shapes; the
 * rest only to a file that has `providers`. An old-shape file gets nothing else,
 * so its behaviour cannot move.
 */
export function modelShapeIssues(file: FileConfig): string[] {
  const issues: string[] = [];
  for (const [label, level] of objectLevels(file)) {
    issues.push(...limitIssues(label, level));
  }
  const providers = file.providers;
  if (providers === undefined) {
    // An alias with no providers would silently run the built-in default model.
    const views: [string, FileConfig["model"]][] = [["", file.model]];
    for (const [name, profile] of Object.entries(file.profiles ?? {})) {
      views.push([`profiles.${name}.`, profile.model]);
    }
    for (const [prefix, model] of views) {
      if (typeof model === "string") {
        issues.push(
          `${prefix}model: ${JSON.stringify(model)} is a model alias, but the file defines no "providers"`,
        );
      }
    }
    return issues;
  }
  for (const [name, provider] of Object.entries(providers)) {
    if (provider.apiKey !== undefined && provider.apiKeyCommand !== undefined) {
      issues.push(`providers.${name}: set either "apiKey" or "apiKeyCommand", not both`);
    }
    if (RESERVED_NAMES.has(name)) {
      issues.push(
        `providers.${name}: "default" is a reserved name ("/model default" means the start model) — choose another`,
      );
    }
  }
  const aliases = aliasOwners(providers);
  const seen = new Set<string>();
  for (const [alias, owner] of aliasOwnerPairs(providers)) {
    if (seen.has(alias)) {
      issues.push(
        `alias ${JSON.stringify(alias)} is defined in both ${aliases.get(alias)}.models and ${owner}.models`,
      );
      continue;
    }
    seen.add(alias);
    if (RESERVED_NAMES.has(alias)) {
      issues.push(
        'providers: "default" is a reserved name ("/model default" means the start model) — choose another',
      );
    }
    if (has(providers, alias)) {
      issues.push(
        `${JSON.stringify(alias)} is both a provider name and an alias: rename one (a model is named by alias only)`,
      );
    }
  }
  if (file.models !== undefined) {
    issues.push(`${MIXED} models`);
  }
  if (objectModel(file.model) !== undefined) {
    issues.push(`${MIXED} model`);
  }
  for (const [name, profile] of Object.entries(file.profiles ?? {})) {
    if (profile.models !== undefined) {
      issues.push(`profiles.${name}: ${MIXED} models`);
    }
    if (objectModel(profile.model) !== undefined) {
      issues.push(`profiles.${name}: ${MIXED} model`);
    }
  }
  if (issues.some((issue) => issue.includes(MIXED))) {
    return issues;
  }
  if (typeof file.model !== "string") {
    issues.push('providers: set "model" to a model alias');
    return issues;
  }
  const base = applyProfile(file, undefined);
  const baseIssues = base.ok ? refIssues(base.config, aliases, providers, "") : [];
  issues.push(...baseIssues);
  for (const name of Object.keys(file.profiles ?? {})) {
    const applied = applyProfile(file, name);
    if (!applied.ok) {
      continue;
    }
    for (const found of refIssues(applied.config, aliases, providers, `profiles.${name}: `)) {
      const unprefixed = found.slice(`profiles.${name}: `.length);
      if (!baseIssues.includes(unprefixed)) {
        issues.push(found);
      }
    }
  }
  return issues;
}

/** Every level of the file that can state limits, labelled by its config path. */
function objectLevels(file: FileConfig): [string, ModelLimits][] {
  const levels: [string, ModelLimits][] = [];
  const model = objectModel(file.model);
  if (model !== undefined) {
    levels.push(["model", model]);
  }
  for (const [name, entry] of Object.entries(file.models ?? {})) {
    levels.push([`models.${name}`, entry]);
  }
  for (const [name, provider] of Object.entries(file.providers ?? {})) {
    levels.push([`providers.${name}`, provider]);
    for (const [alias, entry] of Object.entries(provider.models ?? {})) {
      levels.push([`providers.${name}.models.${alias}`, entry]);
    }
  }
  for (const [name, profile] of Object.entries(file.profiles ?? {})) {
    const profileModel = objectModel(profile.model);
    if (profileModel !== undefined) {
      levels.push([`profiles.${name}.model`, profileModel]);
    }
    for (const [entry, value] of Object.entries(profile.models ?? {})) {
      levels.push([`profiles.${name}.models.${entry}`, value]);
    }
  }
  return levels;
}

/** `[alias, owner]` in file order, duplicates included (the first one wins in `aliasOwners`). */
function aliasOwnerPairs(providers: Readonly<Record<string, ProviderConfig>>): [string, string][] {
  return Object.entries(providers).flatMap(([name, provider]) =>
    Object.keys(provider.models ?? {}).map((alias): [string, string] => [
      alias,
      `providers.${name}`,
    ]),
  );
}

/** `"${NAME}"` exactly; anything else is a literal key and stays one. */
export function keyVariable(apiKey: string | undefined): string | undefined {
  const match = apiKey === undefined ? null : /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(apiKey);
  return match?.[1];
}

/**
 * `${NAME}` in a provider's `apiKey` → the environment's value, in memory only
 * (D3). A missing or empty variable means "no key": the key is dropped, and
 * `keys` keeps the NAME so a message can name it and a relay can answer
 * `unavailable`. Nothing else in the file is replaced.
 */
export function interpolateProviderKeys(
  file: FileConfig,
  env: Readonly<Record<string, string | undefined>>,
): { readonly file: FileConfig; readonly keys: Readonly<Record<string, ProviderKey>> } {
  const providers = file.providers;
  if (providers === undefined) {
    return { file, keys: {} };
  }
  const keys: Record<string, ProviderKey> = {};
  const next: Record<string, ProviderConfig> = {};
  for (const [name, provider] of Object.entries(providers)) {
    const variable = keyVariable(provider.apiKey);
    if (variable === undefined) {
      next[name] = provider;
      continue;
    }
    const raw = env[variable];
    const { apiKey: _drop, ...rest } = provider;
    if (raw === undefined || raw === "") {
      keys[name] = { variable };
      next[name] = rest;
      continue;
    }
    keys[name] = { variable, value: raw };
    next[name] = { ...rest, apiKey: raw };
  }
  return { file: { ...file, providers: next }, keys };
}

/** A provider's defaults: its kind and endpoint (`DEFAULT_PROVIDER` fills both). */
function providerEndpoints(provider: ProviderConfig): {
  readonly provider: ProviderKind;
  readonly baseURL: string;
} {
  const providerKind = provider.provider ?? DEFAULT_PROVIDER;
  const baseURL =
    provider.baseURL ??
    (providerKind === "anthropic" ? DEFAULT_ANTHROPIC_BASE_URL : DEFAULT_BASE_URL);
  return { provider: providerKind, baseURL };
}

/**
 * One alias as an old-shape entry with its OWN connection (D2): no limit is
 * inherited from the main model — model, provider, tentacle default, in that
 * order — so a local model never gets a cloud model's window (the repro's trap).
 */
function lowerAlias(provider: ProviderConfig, model: ProviderModelConfig): ModelEntryConfig {
  const end = providerEndpoints(provider);
  const own = limitsOf(model);
  const parent = limitsOf(provider);
  const limits: ModelLimits = {
    contextWindow: own.contextWindow ?? parent.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: own.maxTokens ?? parent.maxTokens,
    maxImageBytes: own.maxImageBytes ?? parent.maxImageBytes,
    imageTokens: own.imageTokens ?? parent.imageTokens,
    images: own.images ?? parent.images,
  };
  return {
    provider: end.provider,
    baseURL: end.baseURL,
    model: model.id,
    contextWindow: limits.contextWindow,
    ...(limits.maxTokens !== undefined ? { maxTokens: limits.maxTokens } : {}),
    ...(limits.maxImageBytes !== undefined ? { maxImageBytes: limits.maxImageBytes } : {}),
    ...(limits.images !== undefined ? { images: limits.images } : {}),
    // Sampling values are the MODEL's only (owner Q3): never inherited from the
    // provider, exactly like its window and cap.
    ...(model.temperature !== undefined ? { temperature: model.temperature } : {}),
    ...(model.topP !== undefined ? { topP: model.topP } : {}),
    // The extra sampling knobs, likewise the model's only (docs/feat/model-sampling-params.md).
    ...(model.topK !== undefined ? { topK: model.topK } : {}),
    ...(model.minP !== undefined ? { minP: model.minP } : {}),
    ...(model.presencePenalty !== undefined ? { presencePenalty: model.presencePenalty } : {}),
    ...(model.frequencyPenalty !== undefined ? { frequencyPenalty: model.frequencyPenalty } : {}),
    ...(model.repetitionPenalty !== undefined
      ? { repetitionPenalty: model.repetitionPenalty }
      : {}),
    ...(model.reasoningEffort !== undefined ? { reasoningEffort: model.reasoningEffort } : {}),
    ...(model.description !== undefined ? { description: model.description } : {}),
    ...(provider.apiKey !== undefined ? { apiKey: provider.apiKey } : {}),
    ...(provider.apiKeyCommand !== undefined ? { apiKeyCommand: provider.apiKeyCommand } : {}),
  };
}

/**
 * A provider as the MAIN model (S3-A): its kind, address, key and shared limits,
 * with an EMPTY model id (the server says which one; `pick` keeps the empty
 * string, so the built-in `localhost:8080` / `default` never comes back).
 */
function providerAsMain(provider: ProviderConfig, file: FileConfig): ModelConfig {
  const end = providerEndpoints(provider);
  const limits = limitsOf(provider);
  return {
    provider: end.provider,
    baseURL: end.baseURL,
    model: "",
    ...(limits.contextWindow !== undefined ? { contextWindow: limits.contextWindow } : {}),
    ...(limits.maxTokens !== undefined ? { maxTokens: limits.maxTokens } : {}),
    ...(limits.maxImageBytes !== undefined ? { maxImageBytes: limits.maxImageBytes } : {}),
    ...(limits.imageTokens !== undefined ? { imageTokens: limits.imageTokens } : {}),
    ...(limits.images !== undefined ? { images: limits.images } : {}),
    ...(provider.apiKey !== undefined ? { apiKey: provider.apiKey } : {}),
    ...(provider.apiKeyCommand !== undefined ? { apiKeyCommand: provider.apiKeyCommand } : {}),
    ...(file.autoTitle !== undefined ? { autoTitle: file.autoTitle } : {}),
    ...(file.imageDetail !== undefined ? { imageDetail: file.imageDetail } : {}),
  };
}

/** The provider a new-shape file's main model names, when it is one (not an alias). */
export function mainProviderName(file: FileConfig): string | undefined {
  const text = typeof file.model === "string" ? file.model : undefined;
  return text !== undefined &&
    file.providers !== undefined &&
    has(file.providers, text) &&
    aliasOwnerOf(file.providers, text) === undefined
    ? text
    : undefined;
}

/** Which limits a level really set (`input` counts as `images`). */
function setLimits(level: {
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly imageTokens?: number | undefined;
  readonly images?: boolean | undefined;
  readonly input?: readonly string[] | undefined;
}): ModelLimitKey[] {
  return (Object.keys(limitsOf(level)) as ModelLimitKey[]).filter(
    (key) => limitsOf(level)[key] !== undefined,
  );
}

/**
 * Both shapes → the internal form (D2). An old-shape file is returned as it is
 * (so its behaviour cannot move); a new-shape file becomes `model` (the chosen
 * alias, connection and limits) plus one `models` entry per alias, each with
 * its own full connection. Also reports every provider (key files, messages),
 * which limits the user really set (S2's server-wins rule) and which keys came
 * from `${VAR}`.
 */
export function lowerProviders(
  file: FileConfig,
  keys: Readonly<Record<string, ProviderKey>> = {},
): LoweredProviders {
  const providers = file.providers;
  if (providers === undefined) {
    return { fileConfig: file, providers: {}, limitsSet: {}, aliasKey: {} };
  }
  const lowered: Record<string, LoweredProvider> = {};
  const models: Record<string, ModelEntryConfig> = {};
  const limitsSet: Record<string, ModelLimitKey[]> = {};
  const aliasKey: Record<string, AliasKey> = {};
  for (const [name, provider] of Object.entries(providers)) {
    const end = providerEndpoints(provider);
    const key = keys[name];
    lowered[name] = {
      name,
      provider: end.provider,
      baseURL: end.baseURL,
      models: aliasesOf(provider),
      apiKeySource:
        key !== undefined
          ? "interpolated"
          : provider.apiKey !== undefined
            ? "file"
            : provider.apiKeyCommand !== undefined
              ? "command"
              : "none",
      hasKey:
        key !== undefined
          ? key.value !== undefined
          : provider.apiKey !== undefined || provider.apiKeyCommand !== undefined,
      ...(key !== undefined ? { apiKeyVariable: key.variable } : {}),
      ...(provider.apiKeyCommand !== undefined ? { apiKeyCommand: provider.apiKeyCommand } : {}),
      ...(provider.sensorsWarning !== undefined ? { sensorsWarning: provider.sensorsWarning } : {}),
      limits: limitsOf(provider),
    };
    for (const [alias, model] of Object.entries(provider.models ?? {})) {
      const own = setLimits(model);
      limitsSet[alias] = [...own, ...setLimits(provider).filter((k) => !own.includes(k))];
      models[alias] = lowerAlias(provider, model);
      if (key !== undefined) {
        aliasKey[alias] = { variable: key.variable, hasKey: key.value !== undefined };
      }
    }
  }
  const mainAlias = typeof file.model === "string" ? file.model : undefined;
  const mainEntry = mainAlias !== undefined && has(models, mainAlias) ? mainAlias : undefined;
  const owner = mainEntry !== undefined ? aliasOwnerOf(providers, mainEntry) : undefined;
  const mainProvider = owner !== undefined ? providers[owner] : undefined;
  const mainModel = mainEntry !== undefined ? models[mainEntry] : undefined;
  const providerName =
    mainAlias !== undefined && mainEntry === undefined && has(providers, mainAlias)
      ? mainAlias
      : undefined;
  const named = providerName !== undefined ? providers[providerName] : undefined;
  const model: ModelConfig | undefined =
    named !== undefined
      ? providerAsMain(named, file)
      : mainModel === undefined
        ? undefined
        : {
            provider: mainModel.provider,
            baseURL: mainModel.baseURL,
            model: mainModel.model,
            ...(mainModel.contextWindow !== undefined
              ? { contextWindow: mainModel.contextWindow }
              : {}),
            ...(mainModel.maxTokens !== undefined ? { maxTokens: mainModel.maxTokens } : {}),
            ...(mainModel.temperature !== undefined ? { temperature: mainModel.temperature } : {}),
            ...(mainModel.topP !== undefined ? { topP: mainModel.topP } : {}),
            ...(mainModel.topK !== undefined ? { topK: mainModel.topK } : {}),
            ...(mainModel.minP !== undefined ? { minP: mainModel.minP } : {}),
            ...(mainModel.presencePenalty !== undefined
              ? { presencePenalty: mainModel.presencePenalty }
              : {}),
            ...(mainModel.frequencyPenalty !== undefined
              ? { frequencyPenalty: mainModel.frequencyPenalty }
              : {}),
            ...(mainModel.repetitionPenalty !== undefined
              ? { repetitionPenalty: mainModel.repetitionPenalty }
              : {}),
            ...(mainModel.reasoningEffort !== undefined
              ? { reasoningEffort: mainModel.reasoningEffort }
              : {}),
            ...(mainModel.maxImageBytes !== undefined
              ? { maxImageBytes: mainModel.maxImageBytes }
              : {}),
            ...(mainModel.images !== undefined ? { images: mainModel.images } : {}),
            ...(mainEntry !== undefined && limitsSet[mainEntry]?.includes("imageTokens") === true
              ? {
                  imageTokens:
                    mainProvider?.models?.[mainEntry]?.imageTokens ?? mainProvider?.imageTokens,
                }
              : {}),
            ...(mainModel.apiKey !== undefined ? { apiKey: mainModel.apiKey } : {}),
            ...(mainModel.apiKeyCommand !== undefined
              ? { apiKeyCommand: mainModel.apiKeyCommand }
              : {}),
            ...(file.autoTitle !== undefined ? { autoTitle: file.autoTitle } : {}),
            ...(file.imageDetail !== undefined ? { imageDetail: file.imageDetail } : {}),
          };
  const fileConfig: FileConfig = {
    ...file,
    ...(model !== undefined ? { model } : {}),
    models,
  };
  return {
    fileConfig,
    ...(mainEntry !== undefined ? { mainEntry } : {}),
    ...(providerName !== undefined ? { mainProvider: providerName } : {}),
    ...(providerName !== undefined && keys[providerName] !== undefined
      ? {
          mainProviderKey: {
            variable: keys[providerName].variable,
            hasKey: keys[providerName].value !== undefined,
          },
        }
      : {}),
    providers: lowered,
    limitsSet,
    aliasKey,
  };
}

/**
 * Whether a server is on this machine or its private network, read from the URL
 * as written (D9: no DNS lookup).
 */
export { isLocalURL } from "@tentacle/core";

/**
 * Whether the file states models the old way: a non-empty `model` object or
 * `models` map, at the top or in a profile. An empty `{ "model": {} }` (the
 * first-run file) states nothing, so it has nothing to migrate.
 */
export function usesOldModelShape(file: FileConfig): boolean {
  return [file, ...Object.values(file.profiles ?? {})].some(
    (level) =>
      Object.keys(objectModel(level.model) ?? {}).length > 0 ||
      Object.keys(level.models ?? {}).length > 0,
  );
}

/** How `--model <text>` / `TENTACLE_MODEL` reads on a new-shape file (D2). */
export type ModelText =
  | { readonly kind: "alias"; readonly alias: string; readonly id: string }
  | { readonly kind: "provider"; readonly name: string }
  | { readonly kind: "id" };

/** An alias, then a provider name (the server says the model, S3-A), then a server id. */
export function readModelText(
  providers: Readonly<Record<string, ProviderConfig>>,
  text: string,
): ModelText {
  const owner = aliasOwnerOf(providers, text);
  const model = owner === undefined ? undefined : providers[owner]?.models?.[text];
  if (model !== undefined) {
    return { kind: "alias", alias: text, id: model.id };
  }
  return has(providers, text) ? { kind: "provider", name: text } : { kind: "id" };
}

/** The provider that defines `alias` (the first, as `aliasOwners` resolves it). */
function aliasOwnerOf(
  providers: Readonly<Record<string, ProviderConfig>>,
  alias: string,
): string | undefined {
  for (const [name, provider] of Object.entries(providers)) {
    if (has(provider.models, alias)) {
      return name;
    }
  }
  return undefined;
}
