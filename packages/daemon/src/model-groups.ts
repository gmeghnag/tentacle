/**
 * `session/models`' `groups`: what each provider of the daemon's OWN config
 * offers, its aliases first and then the ids its server listed
 * (docs/feat/model-providers-s2.md D3). Pure — the caller passes the loaded
 * catalogue and the last discovery snapshot, so this is testable without a
 * server, a session or a socket.
 *
 * Two rules the wire promises:
 *  - never a host, a URL or a key: a group carries `local: boolean` and, when
 *    it has no key, the `${VAR}` NAME (`S2-OD5`);
 *  - the server's own facts beat the config's (P7), because they are newer.
 */
import type { ModelsResult } from "@tentacle/protocol";

/** One alias a provider defines, as the loaded config knows it. */
export interface CatalogueAlias {
  readonly alias: string;
  readonly id: string;
  readonly description?: string;
  readonly images?: boolean;
  readonly contextWindow: number;
}

/** One provider of the daemon's config and its aliases, in file order. */
export interface CatalogueProvider {
  readonly provider: string;
  readonly local: boolean;
  readonly aliases: readonly CatalogueAlias[];
}

/** What one provider's server said the last time it answered (`model-discovery.ts`). */
export interface DiscoveryRow {
  readonly provider: string;
  readonly local: boolean;
  readonly state: "ok" | "asking" | "no-key" | "unreachable";
  /** The `${VAR}` NAME when the provider's key comes from the environment. */
  readonly keyVariable?: string;
  readonly ids: readonly string[];
  /** Per id, what that server said about it: absent = not known (never `false`). */
  readonly facts?: Readonly<
    Record<string, { readonly contextWindow?: number; readonly images?: boolean }>
  >;
}

export type ModelGroup = NonNullable<ModelsResult["groups"]>[number];
export type ModelRow = ModelGroup["models"][number];

/** The old-shape file's one line: where its models come from, and what to run instead. */
export const MIGRATE_HINT = "tentacle config migrate lists each server's models";

/**
 * The groups `session/models` answers. `providers` absent = an old-shape file:
 * ONE group named `models` holding the start model and the `models` entries,
 * with the migrate hint and no discovery (S2-OD4). Otherwise one group per
 * provider, in file order, its state from the snapshot (`asking` when the
 * server has not said anything yet).
 */
export function modelGroups(input: {
  readonly providers?: readonly CatalogueProvider[] | undefined;
  /** The run's own endpoint is local (the old-shape group's word). */
  readonly local?: boolean | undefined;
  readonly start: {
    readonly model: string;
    readonly entry?: string | undefined;
    readonly provider?: string | undefined;
  };
  readonly entries: readonly { readonly name: string; readonly model: string }[];
  readonly discovered: readonly DiscoveryRow[];
}): ModelGroup[] {
  const { providers } = input;
  if (providers === undefined) {
    return [
      {
        provider: "models",
        local: input.local ?? false,
        state: "ok",
        hint: MIGRATE_HINT,
        models: [
          ...(input.start.entry !== undefined
            ? [{ alias: input.start.entry, id: input.start.model }]
            : [{ id: input.start.model }]),
          ...input.entries
            .filter((entry) => entry.name !== input.start.entry)
            .map((entry) => ({ alias: entry.name, id: entry.model })),
        ],
      },
    ];
  }
  const byProvider = new Map(input.discovered.map((row) => [row.provider, row]));
  return providers.map((provider) => {
    const said = byProvider.get(provider.provider);
    const facts = said?.facts ?? {};
    const rows: ModelRow[] = provider.aliases.map((alias) => {
      const fact = facts[alias.id];
      return {
        alias: alias.alias,
        id: alias.id,
        contextWindow: fact?.contextWindow ?? alias.contextWindow,
        ...(alias.description !== undefined ? { description: alias.description } : {}),
        ...(fact?.images !== undefined
          ? { images: fact.images }
          : alias.images !== undefined
            ? { images: alias.images }
            : {}),
      };
    });
    const aliased = new Set(provider.aliases.map((alias) => alias.id));
    for (const id of said?.ids ?? []) {
      if (aliased.has(id)) {
        continue;
      }
      const fact = facts[id];
      rows.push({
        id,
        ...(fact?.contextWindow !== undefined ? { contextWindow: fact.contextWindow } : {}),
        ...(fact?.images !== undefined ? { images: fact.images } : {}),
      });
    }
    return {
      provider: provider.provider,
      local: said?.local ?? provider.local,
      state: said?.state ?? "asking",
      ...(said?.keyVariable !== undefined ? { keyVariable: said.keyVariable } : {}),
      models: rows,
    };
  });
}

/**
 * The start model's `{provider, id}` — the ONE row `/model default` is
 * (`docs/feat/model-providers-s2.md` review round 1). An alias start needs no
 * target (its unique alias row picks `null`); an entry-less start is named by
 * its provider when the config knows it, else only when exactly one group
 * lists the id. Two servers listing it, no named provider: nothing is marked,
 * and either row sends its own pair — never a silent `null` on the wrong server.
 */
export function startTargetOf(
  start: {
    readonly model: string;
    readonly entry?: string | undefined;
    readonly provider?: string | undefined;
  },
  groups: readonly ModelGroup[],
): { readonly provider: string; readonly id: string } | undefined {
  if (start.entry !== undefined) {
    return undefined;
  }
  const listing = groups.filter((group) => group.models.some((row) => row.id === start.model));
  if (start.provider !== undefined) {
    // The config names the start's provider. If that server did not list the id
    // on this answer (`unreachable`, a timeout, `asking`), the start row is not
    // on screen: naming another server that happens to list the same id would
    // mark the wrong row and send `null` (review round 2, finding 2b).
    const named = listing.find((group) => group.provider === start.provider);
    return named === undefined ? undefined : { provider: named.provider, id: start.model };
  }
  const only = listing.length === 1 ? listing[0] : undefined;
  return only === undefined ? undefined : { provider: only.provider, id: start.model };
}
