/**
 * A container session's `/model` and `/profile`, decided ON THE LAPTOP
 * (docs/fix/model-switch-in-pod.md D1): the laptop's own catalogue and
 * providers, one selection per pod session id, and `RemoteClient.servingModel`
 * answers that session's unnamed calls from it. The pod names a session (its
 * stamped `model/stream.sessionId`), never a model — AGENTS §7 "the model stays
 * on the laptop".
 *
 * The pod learns only the new context window, through the existing carried
 * settings (`session/update_settings`, D3); a profile's key and endpoint are
 * used HERE and never leave this machine.
 */
import type {
  ModelPick,
  PodModelSwitches,
  PodProfileTarget,
  PodSwitchTarget,
} from "@tentacle/client";
import { type TentacleConfig, modelCatalogue } from "@tentacle/config";
import type { ModelProvider } from "@tentacle/core";
import { modelGroups, startTargetOf } from "@tentacle/daemon";
import type {
  ModelsResult,
  ProfilesResult,
  SetModelResult,
  SetProfileResult,
} from "@tentacle/protocol";
import { JsonRpcErrorCode } from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import { carriedSettings } from "./carried-settings.ts";
import { type CliModelDiscovery, modelDiscoveryFor } from "./model-discovery.ts";
import {
  type LiveModelSwitch,
  type ModelProviders,
  type ProviderFactory,
  configuredModelProvider,
  createModelProviders,
  createModelSwitch,
} from "./model-provider.ts";
import { type ProfileSwitch, createProfileSwitch } from "./profile-switch.ts";

/**
 * Profile fields a container session cannot take (owner question Q1): the
 * profile's CARRIED values are applied, these keep the run's start value, and
 * the `/profile` notice says so — never a refusal.
 */
const KEPT_PROFILE_KEYS = [
  "disabledTools",
  "toolsEnabled",
  "skills",
  "builtinSkillsEnabled",
  "skillDiagnostics",
  "agentsMdContent",
  "agentsPath",
  "systemPrompt",
  "promptIdentity",
  "systemPromptEnvironment",
  "browser",
  "images",
  "maxImageBytes",
  "imageTokens",
  "titleModel",
  "titleAlias",
] as const;

/** One session's laptop-held config and the switch that serves its turns. */
interface SessionState {
  readonly config: TentacleConfig;
  readonly base: ModelProvider;
  readonly providers: ModelProviders;
  readonly switch: LiveModelSwitch;
}

export interface PodModelSwitchDeps {
  /** The run's start config (its profiles were folded from this copy). */
  readonly config: TentacleConfig;
  /** The start main provider — `laptopModels`' `modelProvider`. */
  readonly modelProvider: ModelProvider;
  /** The start config's entries' providers, shared with its sub-agents. */
  readonly providers: ModelProviders;
  readonly discovery?: CliModelDiscovery;
  /** Injected for tests: the laptop's `/profile` switch over the start copy. */
  readonly profiles?: ProfileSwitch;
  /** Injected for tests: how a provider is built. */
  readonly create?: ProviderFactory;
}

/** The same JSON value (a structured setting arrives as another object each time). */
function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function createPodModelSwitches(deps: PodModelSwitchDeps): PodModelSwitches {
  const startConfig = deps.config;
  const create = deps.create;
  const discovery = deps.discovery ?? modelDiscoveryFor(startConfig);
  const profiles: ProfileSwitch = deps.profiles ?? createProfileSwitch(startConfig, { discovery });
  const facts = (provider: string, id: string) => discovery.fact(provider, id);
  /** Sessions that switched (a model or a profile). An id nobody switched stays unallocated. */
  const states = new Map<string, SessionState>();
  /** A validated pick, waiting for the pod's `session/update_settings` (D4). */
  const pending = new Map<
    string,
    { readonly state: SessionState; readonly result: SetModelResult | SetProfileResult }
  >();
  const profileActive = new Map<string, string | null>();
  const startSwitch = createModelSwitch(startConfig, deps.modelProvider, deps.providers, facts);

  const stateFor = (sessionId: string): SessionState =>
    states.get(sessionId) ?? {
      config: startConfig,
      base: deps.modelProvider,
      providers: deps.providers,
      switch: startSwitch,
    };

  const catalogueOf = (sessionId: string | undefined, wait: boolean): Promise<ModelsResult> => {
    const st = sessionId === undefined ? undefined : states.get(sessionId);
    const catalogue = modelCatalogue(st?.config ?? startConfig);
    const answer = (): ModelsResult => {
      const groups = modelGroups({
        ...(catalogue.providers !== undefined ? { providers: catalogue.providers } : {}),
        ...(catalogue.local !== undefined ? { local: catalogue.local } : {}),
        start: catalogue.start,
        entries: catalogue.entries,
        discovered: discovery.snapshot(),
      });
      const startTarget = startTargetOf(catalogue.start, groups);
      const target = st?.switch.currentTarget?.();
      return {
        start: catalogue.start,
        entries: [...catalogue.entries],
        // The session's selection; the start row's name until one was made (`null`: none).
        active: st?.switch.current() ?? catalogue.start.entry ?? null,
        groups,
        ...(startTarget !== undefined ? { startTarget } : {}),
        ...(target !== undefined ? { activeTarget: target } : {}),
      };
    };
    if (!wait) {
      void discovery.refresh();
      return Promise.resolve(answer());
    }
    return discovery.refresh().then(answer);
  };

  const prepare = async (sessionId: string, pick: ModelPick): Promise<PodSwitchTarget> => {
    const state = stateFor(sessionId);
    const catalogue = modelCatalogue(state.config);
    if (typeof pick !== "string" && pick !== null) {
      // Only an id this laptop's own last answer listed: a picker's pair, never
      // a pod-supplied one (AGENTS §7, the same gate as the daemon's).
      if (!discovery.has(pick.provider, pick.id)) {
        throw new RpcError(
          JsonRpcErrorCode.InvalidParams,
          `${JSON.stringify(pick.id)} is not a model ${JSON.stringify(pick.provider)} listed — ask /model again`,
        );
      }
    }
    if (typeof pick === "string" && !catalogue.entries.some((entry) => entry.name === pick)) {
      const known = catalogue.entries.map((entry) => entry.name).join(", ");
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `no models entry ${JSON.stringify(pick)} (${known ? `known: ${known}` : "no models defined"})`,
      );
    }
    // A fresh switch: building/selecting it moves nothing this client serves.
    const next = createModelSwitch(state.config, state.base, state.providers, facts);
    // Throws before anything moves: an unpublished name, a provider with no key.
    const selected = next.select(pick);
    pending.set(sessionId, {
      state: { ...state, switch: next },
      result: {
        active: next.current(),
        ...selected,
        ...(typeof pick !== "string" && pick !== null
          ? { activeTarget: { provider: pick.provider, id: pick.id } }
          : {}),
      },
    });
    return {
      ...selected,
      settings: { ...carriedSettings(state.config), contextWindow: selected.contextWindow },
    };
  };

  const commit = (sessionId: string): SetModelResult => {
    const prepared = pending.get(sessionId);
    if (prepared === undefined) {
      throw new Error("the model was not prepared");
    }
    pending.delete(sessionId);
    states.set(sessionId, prepared.state);
    return prepared.result as SetModelResult;
  };

  const provider = (sessionId: string | undefined): ModelProvider | undefined =>
    sessionId === undefined ? undefined : states.get(sessionId)?.switch.provider;

  const list = async (sessionId: string | undefined, wait: boolean): Promise<ProfilesResult> => {
    const listing = await profiles.list(wait);
    const chosen = sessionId === undefined ? undefined : profileActive.get(sessionId);
    return {
      start: listing.start,
      active: chosen === undefined ? listing.start : chosen,
      ...(listing.migrate ? { migrate: true as const } : {}),
      profiles: [...listing.profiles],
    };
  };

  const prepareProfile = async (
    sessionId: string,
    name: string | null,
  ): Promise<PodProfileTarget> => {
    try {
      await profiles.prepare(name);
    } catch (error) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        error instanceof Error ? error.message : String(error),
      );
    }
    const folded = profiles.configFor({ name });
    const base = configuredModelProvider(folded, folded.model, create);
    const providers = createModelProviders(folded, create);
    const next = createModelSwitch(folded, base, providers, facts);
    const selected = next.select(null);
    const listing = await profiles.list(false);
    const restart = listing.profiles.find((row) => row.name === name)?.restart ?? [];
    const kept = KEPT_PROFILE_KEYS.filter((key) => !sameJson(folded[key], startConfig[key]));
    pending.set(sessionId, {
      state: { config: folded, base, providers, switch: next },
      // `kept` rides the COMMITTED result too: `setProfile` returns that one (D5).
      result: {
        active: name,
        ...selected,
        restart: [...restart],
        ...(kept.length > 0 ? { kept: [...kept] } : {}),
      },
    });
    return { ...selected, kept, settings: carriedSettings(folded) };
  };

  const commitProfile = (sessionId: string, name: string | null): SetProfileResult => {
    const prepared = pending.get(sessionId);
    if (prepared === undefined) {
      throw new Error("the profile was not prepared");
    }
    pending.delete(sessionId);
    states.set(sessionId, prepared.state);
    profileActive.set(sessionId, name);
    return prepared.result as SetProfileResult;
  };

  return {
    catalogue: catalogueOf,
    prepare,
    commit,
    provider,
    profiles: list,
    prepareProfile,
    commitProfile,
  };
}
