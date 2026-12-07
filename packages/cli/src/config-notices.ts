/**
 * What the config file itself makes a start say, once, where a person sees it
 * (the TUI's notices, or a daemon's log). Pure. Never called for `-p` or JSON.
 */
import { type IgnoredConfigKey, ignoredKeyNotices, titleConfigNotice } from "@tentacle/config";

/** docs/feat/model-providers.md D6. */
export const OLD_SHAPE_NOTICE = "○ This config uses the old format · tentacle config migrate";

export function configNotices(
  config: Parameters<typeof titleConfigNotice>[0] & {
    readonly oldShape?: true;
    readonly ignoredConfigKeys?: readonly IgnoredConfigKey[];
  },
): string[] {
  const title = titleConfigNotice(config);
  return [
    ...(title !== null ? [title] : []),
    ...(config.oldShape ? [OLD_SHAPE_NOTICE] : []),
    ...ignoredKeyNotices(config.ignoredConfigKeys ?? []),
  ];
}
