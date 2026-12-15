/**
 * Asking each provider of the daemon's OWN config which models its server
 * serves (docs/feat/model-providers-s2.md D1). `refresh` is the only async
 * part; `snapshot`, `has` and `fact` are plain map reads, so `set_model` checks
 * a discovered pick inside one synchronous step (the load-bearing assumption).
 *
 * Keys: each provider is asked with ITS OWN key (`providerKeys`), never the
 * main one; a provider that needs a key and lacks it is `no-key` and is never
 * asked, nor is a cloud provider with no key at all. Never an error text, a URL
 * or a key leaves this module — only states, ids and facts.
 */
import { type TentacleConfig, isLocalURL } from "@tentacle/config";
import type { DiscoveryRow, ModelDiscovery } from "@tentacle/daemon";
import {
  type ListModelsOptions,
  type ModelFact,
  type ModelList,
  listModels,
} from "@tentacle/providers";

/** An answer younger than this is reused, not asked again. */
export const DISCOVERY_REUSE_MS = 60_000;

export interface CliModelDiscovery extends ModelDiscovery {
  /** What the provider's server said about `id` the last time it listed it. */
  fact(provider: string, id: string): ModelFact | undefined;
}

export interface ModelDiscoveryOptions {
  readonly providers: TentacleConfig["providers"];
  readonly keys?: TentacleConfig["providerKeys"];
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Injected for tests; the real one is `listModels`. */
  readonly list?: (options: ListModelsOptions) => Promise<ModelList>;
}

interface Answer {
  readonly at: number;
  readonly list: ModelList;
}

export function createModelDiscovery(options: ModelDiscoveryOptions): CliModelDiscovery {
  const now = options.now ?? Date.now;
  const list = options.list ?? listModels;
  const keys = options.keys ?? {};
  /** The latest answer per provider (ok or unreachable). */
  const answers = new Map<string, Answer>();
  /** The last ok answer per provider: what a pick is checked against. */
  const lastOk = new Map<string, Extract<ModelList, { kind: "ok" }>>();
  const inFlight = new Map<string, Promise<void>>();

  const entries = () => Object.entries(options.providers);

  /** The key this provider is asked with, or "no-key" when it must not be asked. */
  const keyFor = (name: string): { readonly key?: string } | "no-key" => {
    const provider = options.providers[name];
    if (provider === undefined) {
      return "no-key";
    }
    const key = Object.hasOwn(keys, name) ? keys[name] : undefined;
    if (key !== undefined && key !== "") {
      return { key };
    }
    // A keyed provider without its key (a missing `${VAR}`, a failed or unrun
    // command), or a cloud server with no key at all: never asked.
    if (provider.apiKeySource !== "none" || !isLocalURL(provider.baseURL)) {
      return "no-key";
    }
    return {};
  };

  const ask = (name: string): Promise<void> => {
    const running = inFlight.get(name);
    if (running !== undefined) {
      return running;
    }
    const provider = options.providers[name];
    const key = keyFor(name);
    if (provider === undefined || key === "no-key") {
      return Promise.resolve();
    }
    const fresh = answers.get(name);
    if (fresh !== undefined && fresh.list.kind === "ok" && now() - fresh.at < DISCOVERY_REUSE_MS) {
      return Promise.resolve();
    }
    const flight = (async () => {
      let answer: ModelList;
      try {
        answer = await list({
          kind: provider.provider,
          baseURL: provider.baseURL,
          ...(key.key !== undefined ? { apiKey: key.key } : {}),
          ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        });
      } catch {
        answer = { kind: "unreachable" };
      }
      answers.set(name, { at: now(), list: answer });
      if (answer.kind === "ok") {
        lastOk.set(name, answer);
      }
    })().finally(() => {
      inFlight.delete(name);
    });
    inFlight.set(name, flight);
    return flight;
  };

  return {
    snapshot(): readonly DiscoveryRow[] {
      return entries().map(([name, provider]): DiscoveryRow => {
        const base = {
          provider: name,
          local: isLocalURL(provider.baseURL),
          ...(provider.apiKeyVariable !== undefined
            ? { keyVariable: provider.apiKeyVariable }
            : {}),
        };
        if (keyFor(name) === "no-key") {
          return { ...base, state: "no-key", ids: [] };
        }
        const answer = answers.get(name)?.list;
        if (answer === undefined) {
          return { ...base, state: "asking", ids: [] };
        }
        if (answer.kind === "unreachable") {
          return { ...base, state: "unreachable", ids: [] };
        }
        return {
          ...base,
          state: "ok",
          ids: answer.ids,
          ...(answer.facts !== undefined ? { facts: answer.facts } : {}),
        };
      });
    },
    async refresh(): Promise<void> {
      await Promise.all(entries().map(([name]) => ask(name).catch(() => {})));
    },
    has(provider, id) {
      return lastOk.get(provider)?.ids.includes(id) === true;
    },
    fact(provider, id) {
      const facts = lastOk.get(provider)?.facts;
      return facts !== undefined && Object.hasOwn(facts, id) ? facts[id] : undefined;
    },
  };
}

/**
 * The ONE discovery of a daemon's loaded config: the host lists from it and
 * every agent's switch reads its facts, so a pick and its window come from the
 * same answer. Keyed by the loaded `providers` object (one per load), which a
 * per-session copy (`{ ...config, cwd }`) keeps by reference.
 */
const perLoad = new WeakMap<object, CliModelDiscovery>();

export function modelDiscoveryFor(
  config: Pick<TentacleConfig, "providers" | "providerKeys">,
): CliModelDiscovery {
  // A partial config (a test fixture, an old-shape load) may lack `providers`:
  // a WeakMap key and `Object.entries` must both take an object.
  const key: object | undefined =
    typeof config.providers === "object" && config.providers !== null
      ? config.providers
      : undefined;
  let discovery = key === undefined ? undefined : perLoad.get(key);
  if (discovery === undefined) {
    discovery = createModelDiscovery({
      providers: config.providers ?? {},
      ...(config.providerKeys !== undefined ? { keys: config.providerKeys } : {}),
    });
    if (key !== undefined) {
      perLoad.set(key, discovery);
    }
  }
  return discovery;
}
