/**
 * `/profile` on the daemon side (docs/feat/model-providers-s4.md D5): the
 * config's profiles, and the one async half of a switch — folding the named
 * profile's config from the START-TIME copy (S4-OD2: no file read, no key
 * command, the start `${VAR}` values only). Everything it returns is plain
 * data; the daemon's rebuild step is synchronous (`SessionHost.setProfile`).
 */
import {
  type FileConfig,
  type ModelResolver,
  type ProfileSource,
  type TentacleConfig,
  loadConfig,
  profileRows,
  sessionOverlay,
} from "@tentacle/config";
import type { ModelDiscovery, ProfilesListing } from "@tentacle/daemon";
import type { ProfilesResult } from "@tentacle/protocol";
import { listModels } from "@tentacle/providers";

/** The old shape's sentence: profiles need the new config format. */
export const PROFILES_MIGRATE =
  "/profile needs the new config format — run `tentacle config migrate`";
/** A host whose config was not prepared for switching (no start copy). */
const PROFILES_UNAVAILABLE = "profiles can't be switched in this session";

export interface ProfileSwitchDeps {
  /** Injected for tests; the real one asks the endpoint (≤ 2 s, D2). */
  readonly resolveModel?: ModelResolver;
  /** The daemon's discovery (S4-OD7): a provider-name row shows its server's id. */
  readonly discovery?: Pick<ModelDiscovery, "snapshot" | "refresh">;
  /** Injected for tests. */
  readonly load?: typeof loadConfig;
}

export interface ProfileSwitch {
  list(wait: boolean): Promise<ProfilesListing>;
  prepare(name: string | null): Promise<void>;
  /** The config a session's build must use (`undefined` = the start config). */
  configFor(profile?: { readonly name: string | null }): TentacleConfig;
}

const BASE_KEY = "\u0000base";

/**
 * One switch per daemon (the worker, `serve`): the start config BY REFERENCE
 * for the start profile, and a per-name cache of the prepared overlays, filled
 * single-flight. `prepare(null)` with a start profile folds the BASE file
 * (S4-OD1), so the `default` row is reachable from a run started with
 * `--profile work`.
 */
export function createProfileSwitch(
  startConfig: TentacleConfig,
  deps: ProfileSwitchDeps = {},
): ProfileSwitch {
  const load = deps.load ?? loadConfig;
  const resolveModel = deps.resolveModel ?? listModels;
  const source: ProfileSource | undefined = startConfig.profileSource;
  const startName = startConfig.profile ?? null;
  const prepared = new Map<string, TentacleConfig>();
  const inFlight = new Map<string, Promise<void>>();

  const keyOf = (name: string | null) => (name === null ? BASE_KEY : name);

  const prepare = async (name: string | null): Promise<void> => {
    if (startConfig.oldShape) {
      throw new Error(PROFILES_MIGRATE);
    }
    if (source === undefined) {
      throw new Error(PROFILES_UNAVAILABLE);
    }
    if (name === startName) {
      return;
    }
    const key = keyOf(name);
    if (prepared.has(key)) {
      return;
    }
    const running = inFlight.get(key);
    if (running !== undefined) {
      return running;
    }
    const started = (async () => {
      const loaded = await load({
        startCopy: source,
        ...(name !== null ? { profile: name } : {}),
        otherProviderKeys: true,
        resolveModel,
      });
      prepared.set(key, sessionOverlay(startConfig, loaded));
    })().finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, started);
    return started;
  };

  const configFor = (profile?: { readonly name: string | null }): TentacleConfig => {
    if (profile === undefined || profile.name === startName) {
      return startConfig;
    }
    const config = prepared.get(keyOf(profile.name));
    if (config === undefined) {
      // Unreachable through the RPC: `setProfile` prepared before the rebuild.
      throw new Error("the profile was not prepared");
    }
    return config;
  };

  const list = async (wait: boolean): Promise<ProfilesListing> => {
    if (startConfig.oldShape) {
      return { start: null, profiles: [], migrate: true };
    }
    if (source === undefined) {
      throw new Error(PROFILES_UNAVAILABLE);
    }
    if (wait) {
      await deps.discovery?.refresh();
    }
    const file: FileConfig = source.file;
    const snapshot = deps.discovery?.snapshot() ?? [];
    const rows: ProfilesResult["profiles"] = profileRows(file, startName).map((row) => {
      if (row.provider === undefined) {
        return {
          name: row.name,
          label: row.label,
          ...(row.model !== undefined ? { model: row.model } : { modelState: "asking" as const }),
          restart: [...row.restart],
        };
      }
      // A provider-name model (P6): the server's id, never the provider's word.
      const answer = snapshot.find((entry) => entry.provider === row.provider);
      const id = answer?.state === "ok" ? answer.ids[0] : undefined;
      // Not asked yet / still asking → `asking`; any other answer without an id
      // (no key, unreachable, an empty list) → `unreachable`.
      const modelState: "asking" | "unreachable" =
        answer === undefined || answer.state === "asking" ? "asking" : "unreachable";
      return {
        name: row.name,
        label: row.label,
        ...(id !== undefined ? { model: id } : { modelState }),
        restart: [...row.restart],
      };
    });
    // The wire's bounds (D1): at most 64 rows, 32 restart keys each.
    const bounded = rows.slice(0, 64).map((row) => ({ ...row, restart: row.restart.slice(0, 32) }));
    return { start: startName, profiles: bounded };
  };

  return { list, prepare, configFor };
}
