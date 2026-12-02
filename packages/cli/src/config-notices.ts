/**
 * What the config file itself makes a start say, once, where a person sees it
 * (the TUI's notices, or a daemon's log). Pure. Never called for `-p` or JSON.
 */
import { type TentacleConfig, addressLabel, titleConfigNotice } from "@tentacle/config";

/** docs/feat/model-providers.md D6. */
export const OLD_SHAPE_NOTICE = "○ This config uses the old format · tentacle config migrate";

/** What a start says when the main model is a provider name whose server named no model (S3-C). */
export function noModelNotice(
  config: Pick<TentacleConfig, "baseURL" | "mainProvider" | "mainProviderAnswer" | "providers">,
): string | undefined {
  if (config.mainProvider === undefined) {
    return undefined;
  }
  const state = config.mainProviderAnswer === "empty" ? "lists no model" : "does not answer";
  const keyed = Object.values(config.providers).find(
    (provider) => provider.name !== config.mainProvider && provider.hasKey === true,
  );
  const why =
    keyed !== undefined
      ? `${state}; ${keyed.name} has a key, but no model is set for it`
      : `${state} and no provider has a key — start a local model server, or add an API key`;
  return `○ Warning · No model is reachable\n  ⎿ ${JSON.stringify(config.mainProvider)} (${addressLabel(config.baseURL)}) ${why}: tentacle config docs providers`;
}

export function configNotices(
  config: Parameters<typeof titleConfigNotice>[0] & {
    readonly oldShape?: true;
  } & Partial<
      Pick<TentacleConfig, "baseURL" | "mainProvider" | "mainProviderAnswer" | "providers">
    >,
): string[] {
  const title = titleConfigNotice(config);
  const noModel =
    config.mainProvider !== undefined && config.baseURL !== undefined
      ? noModelNotice({
          baseURL: config.baseURL,
          mainProvider: config.mainProvider,
          ...(config.mainProviderAnswer !== undefined
            ? { mainProviderAnswer: config.mainProviderAnswer }
            : {}),
          providers: config.providers ?? {},
        })
      : undefined;
  return [
    ...(title !== null ? [title] : []),
    ...(noModel !== undefined ? [noModel] : []),
    ...(config.oldShape ? [OLD_SHAPE_NOTICE] : []),
  ];
}
