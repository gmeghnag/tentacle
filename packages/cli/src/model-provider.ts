/**
 * The real model provider for a resolved config — the one place the CLI builds
 * one. Every construction site (the agent, the sub-agents' per-type models, the
 * laptop side of the pod reverse-tunnel) calls this, so each gets the same
 * connection retry AND logs each retried drop to the daemon log: a recovered
 * blip shows nothing on screen, and this line is its only trace.
 */
import type { AgentType, SubagentModel } from "@tentacle/agent";
import {
  DEFAULT_CONTEXT_WINDOW,
  type PublishedModels,
  type TentacleConfig,
  addressLabel,
  isLocalURL,
  pickSamplingExtra,
  pickSubagentModel,
} from "@tentacle/config";
import type { ModelProvider } from "@tentacle/core";
import type { ModelSwitch } from "@tentacle/daemon";
import {
  type CreateModelProviderOptions,
  type ListModelsOptions,
  type ModelFact,
  type ModelList,
  createModelProvider,
  listModels,
} from "@tentacle/providers";
import { logModelRetry } from "./daemon-log.ts";

/** How a provider is built; tests inject a spy (`BuildAgentOptions.createProvider`). */
export type ProviderFactory = (options: CreateModelProviderOptions) => ModelProvider;

/** The providers of one agent's sub-agents (docs/feat/models-map.md), lazily, once each. */
export interface ModelProviders {
  /** A `models` entry's provider: ITS endpoint and key only (never the main key). */
  forEntry(name: string): ModelProvider;
  /** An `agents/*.md` model id that is no `models` name: the MAIN endpoint and key. */
  forId(modelId: string): ModelProvider;
  /**
   * An id a provider's server listed (docs/feat/model-providers-s2.md D3): THAT
   * provider's endpoint, its OWN key and its provider-level limits; the server's
   * facts win. Throws when the provider needs a key it lacks (never called keyless).
   */
  forDiscovered(
    provider: string,
    id: string,
    fact?: ModelFact,
  ): { readonly provider: ModelProvider; readonly contextWindow: number };
}

/**
 * A `models` entry whose key was never found (its `${VAR}` is missing, or its
 * command failed): it must never be called, because a request with no key would
 * still leave the laptop (docs/feat/model-providers.md D3).
 */
export function entryLacksKey(
  entry: Pick<TentacleConfig["models"][string], "apiKeySource" | "apiKey">,
): boolean {
  return (
    (entry.apiKeySource === "command" || entry.apiKeySource === "interpolated") && !entry.apiKey
  );
}

/** Why that entry cannot be called: names the variable, never a value. */
function missingKeyError(name: string, entry: TentacleConfig["models"][string]): Error {
  return new Error(
    entry.apiKeyVariable !== undefined
      ? `${name} needs ${entry.apiKeyVariable}`
      : `${name} has no key: its apiKeyCommand failed or did not run`,
  );
}

/**
 * The provider that writes titles: the alias `titleModel` names (its own server
 * and key), else the old-shape id on the main server; `undefined`: the main one.
 */
export function titleProvider(
  config: Parameters<typeof configuredModelProvider>[0] &
    Pick<TentacleConfig, "titleModel" | "titleAlias">,
  providers: ModelProviders,
  create: ProviderFactory = createModelProvider,
): ModelProvider | undefined {
  if (config.titleAlias !== undefined) {
    return providers.forEntry(config.titleAlias);
  }
  return config.titleModel !== undefined
    ? configuredModelProvider(config, config.titleModel, create)
    : undefined;
}

export function createModelProviders(
  config: Pick<
    TentacleConfig,
    | "provider"
    | "baseURL"
    | "apiKey"
    | "maxTokens"
    | "temperature"
    | "topP"
    | "topK"
    | "minP"
    | "presencePenalty"
    | "frequencyPenalty"
    | "repetitionPenalty"
    | "reasoningEffort"
    | "maxImageBytes"
    | "images"
    | "configDir"
    | "models"
  > &
    Partial<Pick<TentacleConfig, "providers" | "providerKeys">>,
  create: ProviderFactory = createModelProvider,
): ModelProviders {
  const onRetry = (info: Parameters<typeof logModelRetry>[1]) =>
    logModelRetry(config.configDir, info);
  const entries = new Map<string, ModelProvider>();
  const ids = new Map<string, ModelProvider>();
  const discovered = new Map<string, ModelProvider>();
  return {
    forDiscovered(name, id, fact) {
      const lowered =
        config.providers !== undefined && Object.hasOwn(config.providers, name)
          ? config.providers[name]
          : undefined;
      if (lowered === undefined) {
        throw new Error(`no provider ${JSON.stringify(name)}`);
      }
      const keys = config.providerKeys ?? {};
      const key = Object.hasOwn(keys, name) ? keys[name] : undefined;
      // Its OWN key only. Keyed and keyless, or a cloud server with no key: never called.
      if (!key && (lowered.apiKeySource !== "none" || !isLocalURL(lowered.baseURL))) {
        throw new Error(
          lowered.apiKeyVariable !== undefined
            ? `${name} needs ${lowered.apiKeyVariable}`
            : `${name} has no key`,
        );
      }
      const limits = lowered.limits ?? {};
      const images = fact?.images ?? limits.images;
      const contextWindow = fact?.contextWindow ?? limits.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
      const cacheKey = JSON.stringify([name, id]);
      let made = discovered.get(cacheKey);
      if (made === undefined) {
        made = create({
          provider: lowered.provider,
          baseURL: lowered.baseURL,
          model: id,
          ...(key ? { apiKey: key } : {}),
          ...(limits.maxTokens !== undefined ? { maxTokens: limits.maxTokens } : {}),
          ...(limits.maxImageBytes !== undefined ? { maxImageBytes: limits.maxImageBytes } : {}),
          ...(images !== undefined ? { images } : {}),
          onRetry,
        });
        discovered.set(cacheKey, made);
      }
      return { provider: made, contextWindow };
    },
    forEntry(name) {
      const cached = entries.get(name);
      if (cached) {
        return cached;
      }
      const entry = Object.hasOwn(config.models, name) ? config.models[name] : undefined;
      if (!entry) {
        throw new Error(`no models entry ${JSON.stringify(name)}`);
      }
      if (entryLacksKey(entry)) {
        throw missingKeyError(name, entry);
      }
      const made = create({
        provider: entry.provider,
        baseURL: entry.baseURL,
        model: entry.model,
        ...(entry.apiKey ? { apiKey: entry.apiKey } : {}),
        ...(entry.maxTokens !== undefined ? { maxTokens: entry.maxTokens } : {}),
        ...(entry.temperature !== undefined ? { temperature: entry.temperature } : {}),
        ...(entry.topP !== undefined ? { topP: entry.topP } : {}),
        ...pickSamplingExtra(entry),
        ...(entry.reasoningEffort !== undefined ? { reasoningEffort: entry.reasoningEffort } : {}),
        ...(entry.maxImageBytes !== undefined ? { maxImageBytes: entry.maxImageBytes } : {}),
        ...(entry.images !== undefined ? { images: entry.images } : {}),
        onRetry,
      });
      entries.set(name, made);
      return made;
    },
    forId(modelId) {
      const cached = ids.get(modelId);
      if (cached) {
        return cached;
      }
      const made = create({
        provider: config.provider,
        baseURL: config.baseURL,
        model: modelId,
        ...(config.apiKey ? { apiKey: config.apiKey } : {}),
        ...(config.maxTokens !== undefined ? { maxTokens: config.maxTokens } : {}),
        ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
        ...(config.topP !== undefined ? { topP: config.topP } : {}),
        ...(config.reasoningEffort !== undefined
          ? { reasoningEffort: config.reasoningEffort }
          : {}),
        ...pickSamplingExtra(config),
        ...(config.maxImageBytes !== undefined ? { maxImageBytes: config.maxImageBytes } : {}),
        ...(config.images !== undefined ? { images: config.images } : {}),
        onRetry,
      });
      ids.set(modelId, made);
      return made;
    },
  };
}

/** A live agent's main model (docs/feat/model-switch.md D1). */
export interface LiveModelSwitch extends ModelSwitch {
  /** What the agent is built with: every call goes to the selected target. */
  readonly provider: ModelProvider;
  /** The selected target's window and model id, read at each use. */
  contextWindow(): number;
  /** `undefined` while the start model's id is not known yet (never `""`). */
  modelId(): string | undefined;
}

/**
 * The delegating main provider of one agent: `base` (the run's start model) or
 * a `models` entry's, from the SAME `providers` the sub-agents use, so an entry
 * keeps its own endpoint and key. `id` follows the target: another provider's
 * reasoning is then skipped by its `source`.
 */
export function createModelSwitch(
  config: Pick<TentacleConfig, "model" | "contextWindow" | "models" | "mainEntry" | "baseURL">,
  base: ModelProvider,
  providers: ModelProviders,
  /** What the daemon's discovery last heard about a listed id (S2-D3). */
  facts?: (provider: string, id: string) => ModelFact | undefined,
): LiveModelSwitch {
  interface Target {
    readonly name: string | null;
    /** A discovered pick: its provider and id (`name` is then the id). */
    readonly pair?: { readonly provider: string; readonly id: string };
    readonly provider: ModelProvider;
    readonly model: string | undefined;
    readonly contextWindow: number;
  }
  // The start model's id may be learnt after the start (a provider name): read
  // it at each use, never the empty string.
  const start: Target = {
    name: config.mainEntry ?? null,
    provider: base,
    get model() {
      return knownModelId(base, config.model);
    },
    contextWindow: config.contextWindow,
  };
  let target: Target = start;
  return {
    provider: {
      get id() {
        return target.provider.id;
      },
      stream: (request) => target.provider.stream(request),
      // `undefined` = this target cannot count: the caller estimates.
      countTokens: (request) =>
        target.provider.countTokens?.(request) ?? Promise.resolve(undefined),
      // The CURRENT target's cap and server window (docs/feat/context-exhaustion-s2.md).
      get maxOutputTokens() {
        return target.provider.maxOutputTokens;
      },
      serverContextWindow: () =>
        target.provider.serverContextWindow?.() ?? Promise.resolve(undefined),
    },
    contextWindow: () => target.contextWindow,
    modelId: () => target.model,
    current: () => target.name,
    currentTarget: () => target.pair,
    select(name) {
      if (name === null) {
        target = start;
      } else if (typeof name !== "string") {
        // Throws before `target` moves (no provider, or no key for it).
        const made = providers.forDiscovered(
          name.provider,
          name.id,
          facts?.(name.provider, name.id),
        );
        target = {
          name: name.id,
          pair: { provider: name.provider, id: name.id },
          provider: made.provider,
          model: name.id,
          contextWindow: made.contextWindow,
        };
      } else {
        // Both can throw: before `target` moves.
        const provider = providers.forEntry(name);
        const entry = config.models[name];
        target = {
          name,
          provider,
          model: entry?.model ?? name,
          contextWindow: entry?.contextWindow ?? start.contextWindow,
        };
      }
      return {
        model: target.model ?? addressLabel(config.baseURL),
        contextWindow: target.contextWindow,
      };
    },
  };
}

/** `SubagentDeps.modelFor` for this config: `pickSubagentModel`, mapped to providers. */
export function subagentModelResolver(
  config: Pick<TentacleConfig, "model" | "models" | "subagentModels" | "selectableModels">,
  providers: ModelProviders,
): (type: AgentType, requested: string | undefined) => SubagentModel | undefined {
  return (type, requested) => {
    const choice = pickSubagentModel(
      {
        requested,
        typeName: type.name,
        frontmatterModel: type.model,
        frontmatterWindow: type.contextWindow,
      },
      config,
    );
    switch (choice.kind) {
      case "default":
        return undefined;
      case "id":
        // A bare id is not a `models` NAME (AGENTS §7): it never reaches a row.
        return {
          provider: providers.forId(choice.id),
          modelId: choice.id,
          ...(choice.contextWindow !== undefined ? { contextWindow: choice.contextWindow } : {}),
        };
      case "entry": {
        // The NAME is what the panel may show, and the ID is what "differs from
        // the main agent" is decided against — by the DAEMON, on every publish
        // (docs/feat/subagent-panel.md, Review round 3 M2: a `/model` under a
        // running child re-decides it). Here both facts are reported as they
        // are; nothing is frozen. The wire carries a `models` NAME, never an id
        // (AGENTS §7).
        const entry = config.models[choice.name];
        return {
          provider: providers.forEntry(choice.name),
          contextWindow: choice.contextWindow,
          modelId: entry?.model ?? choice.name,
          name: choice.name,
        };
      }
    }
  };
}

/**
 * `SubagentDeps.modelFor` over the pod tunnel (docs/feat/models-map-pod.md): the
 * same pick, on what the laptop published, without the pod's frontmatter
 * `model` (unlike a local run). Only an entry gets a name on the wire: a
 * frontmatter model is never sent, the child stays on the main tunnel.
 * `modelId` is the NAME, so hooks in a pod do not learn the laptop's id.
 */
export function tunnelSubagentResolver(
  published: PublishedModels,
  tunnel: (name: string) => ModelProvider,
): (type: AgentType, requested: string | undefined) => SubagentModel | undefined {
  const models = Object.fromEntries(published.models.map((m) => [m.name, m]));
  const subagentModels = Object.fromEntries(published.types.map((t) => [t.type, t.model]));
  return (type, requested) => {
    const choice = pickSubagentModel(
      // No `frontmatterModel`: a pod's own agents/*.md never picks a laptop
      // entry; only the laptop's `subagents.types` and the agent's selectable
      // call do (owner Q3 (b)). With no entry the type's own window applies.
      { requested, typeName: type.name, frontmatterWindow: type.contextWindow },
      { models, subagentModels, selectableModels: published.selectable },
    );
    return choice.kind === "entry"
      ? {
          provider: tunnel(choice.name),
          contextWindow: choice.contextWindow,
          modelId: choice.name,
          // Over the tunnel the main model IS the tunnel: any named entry is a
          // different model, so it is named (and it is a name, never an id).
          name: choice.name,
        }
      : undefined;
  };
}

/** A main provider whose model id the server has not said yet (`"model": "home"`). */
export interface AskingModelProvider extends ModelProvider {
  /** The id once the server said it; `undefined` before. */
  knownId(): string | undefined;
}

/** The id this provider really uses, or `fallback` when it has no question to ask. */
export function knownModelId(provider: ModelProvider, fallback: string): string | undefined {
  const asking = provider as Partial<AskingModelProvider>;
  if (typeof asking.knownId === "function") {
    return asking.knownId();
  }
  return fallback === "" ? undefined : fallback;
}

/** The one line for a main model that has no id: `home (127.0.0.1:11434) does not answer`. */
export function unknownModelLine(
  config: Pick<TentacleConfig, "baseURL" | "mainProvider" | "mainProviderAnswer">,
): string {
  return `${config.mainProvider ?? "model server"} (${addressLabel(config.baseURL)}) ${
    config.mainProviderAnswer === "empty" ? "lists no model" : "does not answer"
  }`;
}

/**
 * The main provider of a model whose id is not known: it asks the server at the
 * first request (one question at a time, shared by all callers), builds the
 * normal provider once it has an id and keeps it. A failure is not remembered,
 * so the next message asks again. An empty id is never sent to a server.
 */
export function askingModelProvider(
  config: Parameters<typeof configuredModelProvider>[0] &
    Partial<Pick<TentacleConfig, "mainProvider">>,
  create: ProviderFactory = createModelProvider,
  ask: (options: ListModelsOptions) => Promise<ModelList> = listModels,
): AskingModelProvider {
  let built: ModelProvider | undefined;
  let known: string | undefined;
  let pending: Promise<ModelProvider> | undefined;
  const ensure = (): Promise<ModelProvider> => {
    if (built !== undefined) {
      return Promise.resolve(built);
    }
    pending ??= (async () => {
      try {
        const found = await ask({
          kind: config.provider,
          baseURL: config.baseURL,
          ...(config.apiKey ? { apiKey: config.apiKey } : {}),
        });
        const id = found.kind === "ok" ? (found.id ?? found.ids[0]) : undefined;
        if (id === undefined) {
          throw new Error(
            unknownModelLine({
              baseURL: config.baseURL,
              ...(config.mainProvider !== undefined ? { mainProvider: config.mainProvider } : {}),
              ...(found.kind === "ok" ? { mainProviderAnswer: "empty" as const } : {}),
            }),
          );
        }
        known = id;
        built = configuredModelProvider(config, id, create);
        return built;
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  };
  return {
    get id() {
      return built?.id ?? `${config.provider}:${addressLabel(config.baseURL)}`;
    },
    knownId: () => known,
    get maxOutputTokens() {
      return built !== undefined ? built.maxOutputTokens : config.maxTokens;
    },
    async *stream(request) {
      const real = await ensure();
      yield* real.stream(request);
    },
    countTokens: async (request) => (await ensure()).countTokens?.(request),
    serverContextWindow: async () => built?.serverContextWindow?.(),
  };
}

export function configuredModelProvider(
  config: Pick<
    TentacleConfig,
    | "provider"
    | "baseURL"
    | "model"
    | "apiKey"
    | "maxTokens"
    | "temperature"
    | "topP"
    | "topK"
    | "minP"
    | "presencePenalty"
    | "frequencyPenalty"
    | "repetitionPenalty"
    | "reasoningEffort"
    | "maxImageBytes"
    | "images"
    | "configDir"
  > &
    Partial<Pick<TentacleConfig, "mainProvider">>,
  /** A model id on the same endpoint (the title model); defaults to `config.model`. */
  model: string = config.model,
  create: ProviderFactory = createModelProvider,
): ModelProvider {
  if (model === "") {
    // No id yet: ask the server when a request needs it. Never send an empty id.
    return askingModelProvider(config, create);
  }
  return create({
    provider: config.provider,
    baseURL: config.baseURL,
    model,
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    ...(config.maxTokens !== undefined ? { maxTokens: config.maxTokens } : {}),
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.topP !== undefined ? { topP: config.topP } : {}),
    ...(config.reasoningEffort !== undefined ? { reasoningEffort: config.reasoningEffort } : {}),
    ...pickSamplingExtra(config),
    ...(config.maxImageBytes !== undefined ? { maxImageBytes: config.maxImageBytes } : {}),
    ...(config.images !== undefined ? { images: config.images } : {}),
    onRetry: (info) => logModelRetry(config.configDir, info),
  });
}
