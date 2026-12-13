/**
 * The `models` map (docs/feat/models-map.md): named models for sub-agents.
 * Pure — no I/O; `load.ts` runs the entries' key commands.
 *
 *  - `modelRefIssues`: every `models` name `subagents.*` uses exists, in the
 *    base and in each profile's merged view (called by the file schema).
 *  - `resolveModelEntry`: an entry over the main model's EFFECTIVE values
 *    (owner Q2). The connection group moves as a unit, as in a profile: an
 *    entry that sets any connection key inherits none of them, so the main
 *    key is never sent to another endpoint.
 *  - `pickSubagentModel`: which model a sub-agent runs on — the call's `model`
 *    (when selectable) › `subagents.types.<t>.model` › the `agents/*.md`
 *    `model` (a `models` name, else a model id) › the main model.
 */
import { DEFAULT_ANTHROPIC_BASE_URL, DEFAULT_BASE_URL, DEFAULT_PROVIDER } from "./defaults.ts";
import { CONNECTION_KEYS, applyProfile } from "./profile.ts";
import { type LoweredProvider, isLocalURL } from "./providers.ts";
import type { FileConfig, ModelEntryConfig } from "./schema.ts";

/** The extra per-model sampling knobs (docs/feat/model-sampling-params.md). */
export interface SamplingExtra {
  readonly topK?: number;
  readonly minP?: number;
  readonly presencePenalty?: number;
  readonly frequencyPenalty?: number;
  readonly repetitionPenalty?: number;
}

/** The five keys, in one place (schemas, docs and copy sites agree). */
export const SAMPLING_EXTRA_KEYS = [
  "topK",
  "minP",
  "presencePenalty",
  "frequencyPenalty",
  "repetitionPenalty",
] as const;

/** Only the values that are set: a copy site spreads this, so unset sends nothing. */
export function pickSamplingExtra(src: SamplingExtra): SamplingExtra {
  return {
    ...(src.topK !== undefined ? { topK: src.topK } : {}),
    ...(src.minP !== undefined ? { minP: src.minP } : {}),
    ...(src.presencePenalty !== undefined ? { presencePenalty: src.presencePenalty } : {}),
    ...(src.frequencyPenalty !== undefined ? { frequencyPenalty: src.frequencyPenalty } : {}),
    ...(src.repetitionPenalty !== undefined ? { repetitionPenalty: src.repetitionPenalty } : {}),
  };
}

/** The main model's effective values, as `resolveConfig` resolved them. */
export interface MainModel extends SamplingExtra {
  readonly provider: "openai" | "anthropic";
  readonly baseURL: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly maxTokens?: number;
  /** `model.temperature`, inherited like `maxTokens` when the entry sets none. */
  readonly temperature?: number;
  readonly topP?: number;
  readonly reasoningEffort?: "off" | "low" | "medium" | "high";
  /** `model.maxImageBytes`, inherited like `maxTokens` when the entry sets none. */
  readonly maxImageBytes?: number;
  /** `model.images`, inherited like `maxTokens` when the entry sets none. */
  readonly images?: boolean;
  /** The main key when known without a command (env or file); a command's is filled in by load. */
  readonly apiKey?: string;
}

/** A `models` entry, resolved. Holds the key in memory only: never printed, never carried. */
export interface ResolvedModel extends SamplingExtra {
  readonly provider: "openai" | "anthropic";
  readonly baseURL: string;
  readonly model: string;
  /** True when `model` is the main model's id (the entry sets none): `withRunModel` re-points it. */
  readonly modelInherited?: true;
  readonly contextWindow: number;
  readonly maxTokens?: number;
  /** Sampling values: this entry's own, or the main model's in the old shape. */
  readonly temperature?: number;
  readonly topP?: number;
  readonly reasoningEffort?: "off" | "low" | "medium" | "high";
  /** `model.maxImageBytes`: raw bytes one image may have on this model's wire. */
  readonly maxImageBytes?: number;
  /** `model.images` (or `input`): whether this model takes images (`imageLimits` reads it). */
  readonly images?: boolean;
  readonly description?: string;
  /**
   * Where the key comes from — never the key. `inherited` = the main model's
   * (same endpoint); `interpolated` = a provider's `"${NAME}"` (D3), whose NAME
   * is kept for the one message that names it.
   */
  readonly apiKeySource: "inherited" | "file" | "command" | "interpolated" | "none";
  /** The `${VAR}` NAME when `apiKeySource` is `interpolated` (never the value). */
  readonly apiKeyVariable?: string;
  /** The entry's OWN command (never inherited): run by load, hidden from a workspace mount. */
  readonly apiKeyCommand?: string;
  /** The key: its own literal, or (after load) its command's output or the inherited main key. */
  readonly apiKey?: string;
}

/** Which model a sub-agent runs on. `default` = the parent's model, as before. */
export type ModelChoice =
  | { readonly kind: "default" }
  | { readonly kind: "entry"; readonly name: string; readonly contextWindow: number }
  | { readonly kind: "id"; readonly id: string; readonly contextWindow?: number };

const has = (map: Readonly<Record<string, unknown>> | undefined, key: string): boolean =>
  map !== undefined && Object.hasOwn(map, key);

/** An entry over the main model (rules in the module comment). */
export function resolveModelEntry(
  main: MainModel,
  entry: ModelEntryConfig,
  /**
   * Whether an entry without its own limit takes the main model's (old shape,
   * `docs/feat/models-map.md`). A new-shape alias passes `false`: it resolves
   * against BLANK limits, model → provider → tentacle default, so a local model
   * never inherits a cloud model's window, tokens or image support
   * (docs/feat/model-providers.md D2).
   */
  inheritLimits = true,
): ResolvedModel {
  const ownsConnection = CONNECTION_KEYS.some((key) => entry[key] !== undefined);
  const maxTokens = inheritLimits ? (entry.maxTokens ?? main.maxTokens) : entry.maxTokens;
  const temperature = inheritLimits ? (entry.temperature ?? main.temperature) : entry.temperature;
  const topP = inheritLimits ? (entry.topP ?? main.topP) : entry.topP;
  const samplingExtra = pickSamplingExtra(
    inheritLimits
      ? {
          topK: entry.topK ?? main.topK,
          minP: entry.minP ?? main.minP,
          presencePenalty: entry.presencePenalty ?? main.presencePenalty,
          frequencyPenalty: entry.frequencyPenalty ?? main.frequencyPenalty,
          repetitionPenalty: entry.repetitionPenalty ?? main.repetitionPenalty,
        }
      : entry,
  );
  const reasoningEffort = inheritLimits
    ? (entry.reasoningEffort ?? main.reasoningEffort)
    : entry.reasoningEffort;
  const maxImageBytes = inheritLimits
    ? (entry.maxImageBytes ?? main.maxImageBytes)
    : entry.maxImageBytes;
  const images = inheritLimits
    ? (entry.images ??
      (entry.input !== undefined ? entry.input.includes("image") : undefined) ??
      main.images)
    : (entry.images ?? (entry.input !== undefined ? entry.input.includes("image") : undefined));
  const rest = {
    model: entry.model ?? main.model,
    ...(entry.model === undefined ? { modelInherited: true as const } : {}),
    contextWindow: entry.contextWindow ?? main.contextWindow,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...samplingExtra,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(maxImageBytes !== undefined ? { maxImageBytes } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(entry.description !== undefined ? { description: entry.description } : {}),
  };
  if (!ownsConnection) {
    return {
      provider: main.provider,
      baseURL: main.baseURL,
      ...rest,
      apiKeySource: "inherited",
      ...(main.apiKey !== undefined ? { apiKey: main.apiKey } : {}),
    };
  }
  const provider = entry.provider ?? DEFAULT_PROVIDER;
  const baseURL =
    entry.baseURL ?? (provider === "anthropic" ? DEFAULT_ANTHROPIC_BASE_URL : DEFAULT_BASE_URL);
  if (entry.apiKey !== undefined) {
    return { provider, baseURL, ...rest, apiKeySource: "file", apiKey: entry.apiKey };
  }
  if (entry.apiKeyCommand !== undefined) {
    return {
      provider,
      baseURL,
      ...rest,
      apiKeySource: "command",
      apiKeyCommand: entry.apiKeyCommand,
    };
  }
  return { provider, baseURL, ...rest, apiKeySource: "none" };
}

/**
 * The run's model on a loaded config: `config.model` and every entry that
 * inherited the main id (a `--model` reaches a relay or an `attach` only
 * after the load). The same object when nothing changes.
 */
export function withRunModel<
  C extends {
    model: string;
    models: Readonly<Record<string, ResolvedModel>>;
    mainEntry?: string;
    mainProvider?: string;
    mainProviderAnswer?: "unreachable" | "empty";
    namedProvider?: string;
    namedByFlag?: true;
    mainProviderModels?: number;
  },
>(config: C, model: string): C {
  // `?? {}`: a partial config (a test fixture) has no `models`.
  const inheriting = Object.entries(config.models ?? {}).filter(
    ([, entry]) => entry.modelInherited === true && entry.model !== model,
  );
  if (config.model === model && inheriting.length === 0) {
    return config;
  }
  // Another id than the alias's: the screen must not show that alias (D4).
  // A known id also ends "unknown": the provider name and its answer go with it.
  const {
    mainEntry,
    mainProvider: _p,
    mainProviderAnswer: _a,
    namedProvider: _n,
    namedByFlag: _f,
    mainProviderModels: _m,
    ...rest
  } = config;
  const base = (config.model === model && mainEntry !== undefined
    ? { ...rest, mainEntry }
    : rest) as unknown as C;
  if (inheriting.length === 0) {
    return { ...base, model };
  }
  const models: Record<string, ResolvedModel> = { ...config.models };
  for (const [name, entry] of inheriting) {
    models[name] = { ...entry, model };
  }
  return { ...base, model, models };
}

/** The main model's name on screen: the alias, else the server id (D4). */
export function modelLabel(config: {
  readonly model: string;
  readonly baseURL?: string | undefined;
  readonly mainEntry?: string | undefined;
}): string {
  return config.mainEntry ?? (config.model !== "" ? config.model : addressLabel(config.baseURL));
}

/** `127.0.0.1:11434` — what stands for a model whose id is not known yet (never the word `home`). */
export function addressLabel(baseURL: string | undefined): string {
  try {
    return baseURL === undefined ? "" : new URL(baseURL).host;
  } catch {
    return "";
  }
}

/** What `/model` may list: names, model ids and windows — never a URL or a key. */
export interface ModelCatalogue {
  readonly start: {
    readonly model: string;
    readonly contextWindow: number;
    readonly entry?: string;
    /**
     * The provider the main model NAMED (`namedProvider`, S3-A), when there is
     * one: the picker's `startTarget` (docs/feat/model-providers-s2.md review
     * round 1), so only that provider's row is the start.
     */
    readonly provider?: string;
  };
  readonly entries: readonly {
    readonly name: string;
    readonly model: string;
    readonly contextWindow: number;
  }[];
  /** The run's own endpoint is on this machine (`isLocalURL`): the old-shape group's word. */
  readonly local?: boolean;
  /**
   * Per provider of a new-shape file: the aliases it defines, in file order
   * (docs/feat/model-providers-s2.md D3). Absent for an old-shape file, where
   * the picker shows one `models` group.
   */
  readonly providers?: readonly CatalogueProvider[];
}

/** One provider's aliases, as the picker's group shows them. */
export interface CatalogueProvider {
  readonly provider: string;
  /** Its server is on this machine or a private network (never a host/URL). */
  readonly local: boolean;
  readonly aliases: readonly {
    readonly alias: string;
    readonly id: string;
    readonly description?: string;
    readonly images?: boolean;
    readonly contextWindow: number;
  }[];
}

/** The main-model fields of a config (`withMainEntry`). */
interface MainModelFields extends SamplingExtra {
  readonly provider: "openai" | "anthropic";
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly contextWindow: number;
  readonly maxTokens?: number;
  /** The main model's sampling values: an ENTRY's replace them (`withMainEntry`). */
  readonly temperature?: number;
  readonly topP?: number;
  readonly reasoningEffort?: "off" | "low" | "medium" | "high";
  readonly maxImageBytes?: number;
  readonly images?: boolean;
  readonly titleModel?: string;
  readonly mainEntry?: string;
  /** The provider the main model NAMED (`"model": "home"`): the start row's group. */
  readonly namedProvider?: string;
  readonly models: Readonly<Record<string, ResolvedModel>>;
  /** A new-shape file's providers, for the picker's groups (absent for the old shape). */
  readonly providers?: Readonly<Record<string, LoweredProvider>>;
}

/**
 * The run's main model becomes entry `name` (`--model <entry>`,
 * docs/feat/model-switch.md): its connection, ids, limits and sampling values
 * replace the main ones (a value the entry does not carry is dropped, never
 * sent from the main model to another endpoint). The key is the ENTRY's — with
 * none the main key is removed, never sent to another endpoint — and an entry
 * with its own connection drops
 * `titleModel` (an id on the old endpoint). `models` is untouched.
 */
export function withMainEntry<C extends MainModelFields>(config: C, name: string): C {
  const entry = has(config.models, name) ? config.models[name] : undefined;
  if (entry === undefined) {
    throw new Error(`no models entry ${JSON.stringify(name)}`);
  }
  const {
    apiKey: _apiKey,
    maxTokens: _maxTokens,
    maxImageBytes: _maxImageBytes,
    images: _images,
    temperature: _temperature,
    topP: _topP,
    topK: _topK,
    minP: _minP,
    presencePenalty: _presencePenalty,
    frequencyPenalty: _frequencyPenalty,
    repetitionPenalty: _repetitionPenalty,
    reasoningEffort: _reasoningEffort,
    titleModel,
    ...rest
  } = config;
  return {
    ...rest,
    provider: entry.provider,
    baseURL: entry.baseURL,
    model: entry.model,
    contextWindow: entry.contextWindow,
    ...(entry.apiKey !== undefined ? { apiKey: entry.apiKey } : {}),
    ...(entry.maxTokens !== undefined ? { maxTokens: entry.maxTokens } : {}),
    ...(entry.temperature !== undefined ? { temperature: entry.temperature } : {}),
    ...(entry.topP !== undefined ? { topP: entry.topP } : {}),
    ...pickSamplingExtra(entry),
    ...(entry.reasoningEffort !== undefined ? { reasoningEffort: entry.reasoningEffort } : {}),
    ...(entry.maxImageBytes !== undefined ? { maxImageBytes: entry.maxImageBytes } : {}),
    ...(entry.images !== undefined ? { images: entry.images } : {}),
    ...(titleModel !== undefined && entry.apiKeySource === "inherited" ? { titleModel } : {}),
    mainEntry: name,
  } as unknown as C;
}

/** The `/model` list of a run: its start model and every entry, sorted by name. */
export function modelCatalogue(config: MainModelFields): ModelCatalogue {
  return {
    start: {
      model: config.model !== "" ? config.model : addressLabel(config.baseURL),
      contextWindow: config.contextWindow,
      ...(config.mainEntry !== undefined ? { entry: config.mainEntry } : {}),
      ...(config.namedProvider !== undefined ? { provider: config.namedProvider } : {}),
    },
    // `?? {}`: a partial config (a test fixture) has no `models`.
    entries: Object.entries(config.models ?? {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, entry]) => ({ name, model: entry.model, contextWindow: entry.contextWindow })),
    local: isLocalURL(config.baseURL),
    // An old-shape file lowers to NO providers (`{}`, not absent): one `models` group.
    ...(config.providers === undefined || Object.keys(config.providers).length === 0
      ? {}
      : { providers: catalogueProviders(config.providers, config.models ?? {}) }),
  };
}

/**
 * Each provider's aliases, in file order, for the picker's groups
 * (docs/feat/model-providers-s2.md D3): the alias, its id, and what the config
 * itself knows about it. The server's own facts win later, on the daemon.
 */
function catalogueProviders(
  providers: Readonly<Record<string, LoweredProvider>>,
  models: Readonly<Record<string, ResolvedModel>>,
): CatalogueProvider[] {
  return Object.entries(providers).map(([provider, lowered]) => ({
    provider,
    local: isLocalURL(lowered.baseURL),
    aliases: lowered.models.flatMap((alias) => {
      const entry = models[alias];
      return entry === undefined
        ? []
        : [
            {
              alias,
              id: entry.model,
              contextWindow: entry.contextWindow,
              ...(entry.description !== undefined ? { description: entry.description } : {}),
              ...(entry.images !== undefined ? { images: entry.images } : {}),
            },
          ];
    }),
  }));
}

/** The part of a config view the reference check reads. */
interface RefView {
  readonly models?: Readonly<Record<string, unknown>> | undefined;
  readonly subagents?:
    | {
        readonly types?: Readonly<Record<string, { readonly model?: string | undefined }>>;
        readonly selectableModels?: readonly string[] | undefined;
      }
    | undefined;
}

function viewIssues(view: RefView): string[] {
  const names = Object.keys(view.models ?? {}).sort();
  const defined = names.length > 0 ? `defined: ${names.join(", ")}` : "no models defined";
  const issues: string[] = [];
  for (const [type, block] of Object.entries(view.subagents?.types ?? {})) {
    if (block.model !== undefined && !has(view.models, block.model)) {
      issues.push(
        `subagents.types.${type}.model: ${JSON.stringify(block.model)} is not a models entry (${defined})`,
      );
    }
  }
  for (const name of view.subagents?.selectableModels ?? []) {
    if (!has(view.models, name)) {
      issues.push(
        `subagents.selectableModels: ${JSON.stringify(name)} is not a models entry (${defined})`,
      );
    }
  }
  return issues;
}

/**
 * Every `models` name `subagents.*` uses that does not exist: the base view's
 * issues as they are, then each profile's NEW ones, prefixed `profiles.<p>: `.
 */
export function modelRefIssues(file: FileConfig): string[] {
  // A new-shape file names models by ALIAS, and `providers.ts` checks those
  // against the aliases it defines; `models` is refused beside `providers`.
  if (file.providers !== undefined) {
    return [];
  }
  const base = applyProfile(file, undefined);
  const baseIssues = base.ok ? viewIssues(base.config) : [];
  const out = [...baseIssues];
  for (const name of Object.keys(file.profiles ?? {})) {
    const applied = applyProfile(file, name);
    if (!applied.ok) {
      continue;
    }
    for (const issue of viewIssues(applied.config)) {
      if (!baseIssues.includes(issue)) {
        out.push(`profiles.${name}: ${issue}`);
      }
    }
  }
  return out;
}

/** The pick (precedence in the module comment); `Object.hasOwn` for every lookup. */
export function pickSubagentModel(
  input: {
    /** The call's `model`; used only when listed in `selectableModels`. */
    readonly requested?: string | undefined;
    readonly typeName: string;
    /** The type's `agents/*.md` `model`. */
    readonly frontmatterModel?: string | undefined;
    /** The type's `agents/*.md` `contextWindow`. */
    readonly frontmatterWindow?: number | undefined;
  },
  config: {
    /** Only the window is read: a pod has no more than that (`PublishedModels`). */
    readonly models: Readonly<Record<string, Pick<ResolvedModel, "contextWindow">>>;
    readonly subagentModels: Readonly<Record<string, string>>;
    readonly selectableModels: readonly string[];
  },
): ModelChoice {
  const entry = (name: string): Pick<ResolvedModel, "contextWindow"> | undefined =>
    has(config.models, name) ? config.models[name] : undefined;
  const { requested, typeName, frontmatterModel, frontmatterWindow } = input;
  if (requested !== undefined && config.selectableModels.includes(requested)) {
    const chosen = entry(requested);
    if (chosen) {
      return { kind: "entry", name: requested, contextWindow: chosen.contextWindow };
    }
  }
  const typeModel = has(config.subagentModels, typeName)
    ? config.subagentModels[typeName]
    : undefined;
  if (typeModel !== undefined) {
    const chosen = entry(typeModel);
    if (chosen) {
      // The frontmatter window describes the frontmatter's model: not this one.
      return { kind: "entry", name: typeModel, contextWindow: chosen.contextWindow };
    }
  }
  if (frontmatterModel !== undefined) {
    const chosen = entry(frontmatterModel);
    if (chosen) {
      return {
        kind: "entry",
        name: frontmatterModel,
        contextWindow: frontmatterWindow ?? chosen.contextWindow,
      };
    }
    return {
      kind: "id",
      id: frontmatterModel,
      ...(frontmatterWindow !== undefined ? { contextWindow: frontmatterWindow } : {}),
    };
  }
  return { kind: "default" };
}

/**
 * What a laptop publishes to a pod (docs/feat/models-map-pod.md): names and
 * numbers, never a model id, a URL or a key. Structurally the wire's
 * `PublishedModels`; this package does not depend on the protocol.
 */
export interface PublishedModels {
  readonly models: {
    readonly name: string;
    readonly contextWindow: number;
    readonly description?: string | undefined;
  }[];
  readonly types: { readonly type: string; readonly model: string }[];
  readonly selectable: string[];
}

interface ModelsView {
  readonly models: Readonly<Record<string, ResolvedModel>>;
  readonly subagentModels: Readonly<Record<string, string>>;
  readonly selectableModels: readonly string[];
}

/**
 * THE allowlist: the names a pod may ask this laptop for — the entries
 * `subagents.types` and `subagents.selectableModels` use, sorted. The laptop's
 * own config is its only input: what a pod says never widens it (AGENTS §7).
 */
export function publishedModelNames(config: ModelsView): string[] {
  const used = [...Object.values(config.subagentModels), ...config.selectableModels];
  return [...new Set(used)].filter((name) => has(config.models, name)).sort();
}

/** What travels (`undefined`: nothing). Sorted, so equal configs give equal JSON. */
export function publishedModels(config: ModelsView): PublishedModels | undefined {
  const names = publishedModelNames(config);
  if (names.length === 0) {
    return undefined;
  }
  const published = new Set(names);
  const selectable = [...new Set(config.selectableModels)].filter((name) => published.has(name));
  return {
    models: names.map((name) => {
      const contextWindow = config.models[name]?.contextWindow ?? 0;
      const description = selectable.includes(name) ? config.models[name]?.description : undefined;
      return { name, contextWindow, ...(description !== undefined ? { description } : {}) };
    }),
    types: Object.entries(config.subagentModels)
      .filter(([, model]) => published.has(model))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([type, model]) => ({ type, model })),
    selectable,
  };
}

/** A configured type that no built-in or `agents/*.md` defines: its model is unused. */
export function unknownTypeModelWarnings(
  subagentModels: Readonly<Record<string, string>>,
  knownTypes: readonly string[],
): string[] {
  return Object.keys(subagentModels)
    .filter((type) => !knownTypes.includes(type))
    .map(
      (type) =>
        `subagents.types.${type}: no sub-agent type ${JSON.stringify(type)} (known: ${knownTypes.join(", ")}) — its model is not used`,
    );
}
