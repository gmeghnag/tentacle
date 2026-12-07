/**
 * Who gets the sensors privacy notice (docs/feat/mobile-sensors-tools.md §8,
 * owner Q8, D5/D6): a model served by the `anthropic` or `openai` provider is
 * warned by default, every other provider is not, and `providers.<name>.
 * sensorsWarning` overrides it per provider.
 *
 * Pure: the caller passes the resolved config and the CURRENT model entry (the
 * `/model` switch's `current()`, read per round). Never a permission, never a
 * persisted fact. The notice's wording lives with the tools (`@tentacle/tools`).
 */
import type { LoweredProvider } from "./providers.ts";
import type { ResolvedConfig } from "./resolve.ts";

/** The provider NAMES warned by default (the first-run file's two, model-providers D10). */
const WARNED_PROVIDERS: readonly string[] = ["anthropic", "openai"];

/**
 * The fallback, when no provider name is known (an old-shape file, a raw model
 * id): the endpoints of those two providers. The API flavour cannot decide it,
 * because `openai` is also the local default (D6).
 */
const WARNED_HOSTS: Readonly<Record<string, string>> = {
  "api.anthropic.com": "anthropic",
  "api.openai.com": "openai",
};

/** The provider of `entry`: one that defines it as an alias, or one used by its own name. */
function providerOf(
  providers: Readonly<Record<string, LoweredProvider>>,
  entry: string,
): LoweredProvider | undefined {
  const all = Object.values(providers);
  return (
    all.find((provider) => provider.models.includes(entry)) ??
    all.find((provider) => provider.name === entry)
  );
}

function hostOf(baseURL: string): string | undefined {
  try {
    return new URL(baseURL).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * The provider name to warn about, or `undefined` when this model gets no
 * notice. `entry` is the model entry in use (`null`: the run's start model:
 * its alias `mainEntry`, else the provider it NAMED by its own name
 * (`namedProvider`, `model: "home"` — there is no alias in that shape).
 */
export function sensorsNoticeFor(
  config: Pick<ResolvedConfig, "baseURL" | "providers" | "mainEntry"> & {
    readonly namedProvider?: string | undefined;
  },
  entry: string | null,
): string | undefined {
  const name = entry ?? config.mainEntry ?? config.namedProvider;
  const provider = name === undefined ? undefined : providerOf(config.providers, name);
  if (provider !== undefined) {
    const warned = provider.sensorsWarning ?? WARNED_PROVIDERS.includes(provider.name);
    return warned ? provider.name : undefined;
  }
  const host = hostOf(config.baseURL);
  return host !== undefined && Object.hasOwn(WARNED_HOSTS, host) ? WARNED_HOSTS[host] : undefined;
}
