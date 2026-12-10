/**
 * What the config file itself makes a start say, once, where a person sees it
 * (the TUI's notices, or a daemon's log). Pure. Never called for `-p` or JSON.
 */
import {
  type IgnoredConfigKey,
  type TentacleConfig,
  addressLabel,
  ignoredKeyNotices,
  titleConfigNotice,
} from "@tentacle/config";
import { type Notice, info, warning } from "@tentacle/core";

/** A start-up line: plain text, or a typed notice when it is a warning (docs/fix/notice-typed.md). */
export type ConfigNotice = string | Notice;

/** For the TUI's rows. */
export const asNotice = (line: ConfigNotice): Notice =>
  typeof line === "string" ? info(line) : line;

/**
 * For a sink that draws no rows (a daemon's log, `HH:MM:SS <event> text=…`):
 * a warning's word becomes the event, the rest is `notice`.
 */
export const asLogEvent = (line: ConfigNotice): { event: "notice" | "warning"; text: string } =>
  typeof line === "string"
    ? { event: "notice", text: line }
    : {
        event: line.level === "warning" ? "warning" : "notice",
        text: line.detail ? `${line.text} — ${line.detail}` : line.text,
      };

/** docs/feat/model-providers.md D6. */
export const OLD_SHAPE_NOTICE = "○ This config uses the old format · tentacle config migrate";

/** What a start says when the main model is a provider name whose server named no model (S3-C). */
export function noModelNotice(
  config: Pick<TentacleConfig, "baseURL" | "mainProvider" | "mainProviderAnswer" | "providers">,
): Notice | undefined {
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
  return warning(
    "No model is reachable",
    `${JSON.stringify(config.mainProvider)} (${addressLabel(config.baseURL)}) ${why}: tentacle config docs providers`,
  );
}

/** `○ home has 3 models · using llama3 — /model to change`: a provider name chose the id (S3-A). */
export function providerChoseNotice(
  config: Partial<Pick<TentacleConfig, "model" | "namedProvider" | "mainProviderModels">>,
): string | undefined {
  const { model, namedProvider: name, mainProviderModels: count } = config;
  if (
    name === undefined ||
    count === undefined ||
    count < 2 ||
    model === undefined ||
    model === ""
  ) {
    return undefined;
  }
  return `○ ${name} has ${count} models · using ${model} — /model to change`;
}

export function configNotices(
  config: Parameters<typeof titleConfigNotice>[0] & {
    readonly oldShape?: true;
    readonly ignoredConfigKeys?: readonly IgnoredConfigKey[];
  } & Partial<
      Pick<
        TentacleConfig,
        | "baseURL"
        | "mainProvider"
        | "mainProviderAnswer"
        | "providers"
        | "model"
        | "namedProvider"
        | "mainProviderModels"
      >
    >,
): ConfigNotice[] {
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
    ...(providerChoseNotice(config) !== undefined ? [providerChoseNotice(config) as string] : []),
    ...(config.oldShape ? [OLD_SHAPE_NOTICE] : []),
    ...ignoredKeyNotices(config.ignoredConfigKeys ?? []),
  ];
}
