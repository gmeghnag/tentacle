/**
 * The desktop tools' switch (docs/fix/desktop-setup-enable.md): the `desktop`
 * tool group is OFF until `tools.enabled` names it (`desktopDefaultOff`), so a
 * successful `tentacle desktop setup` offers to turn it on. The write goes through
 * `runConfig` — the editor behind `tentacle config set` (comments kept, validated
 * before writing, atomic) — never a second writer.
 */
import { parseConfigText } from "@tentacle/config";
import { type ConfigFs, nodeConfigFs, runConfig } from "./config-run.ts";

/** Are the desktop tools on in this EFFECTIVE `tools.enabled` (profile already merged)? */
export const desktopToolsOn = (enabled: Readonly<Record<string, boolean>> | undefined): boolean =>
  enabled?.desktop === true;

/**
 * Where the key goes. TOP LEVEL by default: the helper and the daemon belong to the
 * machine, not to a profile, so every profile (and a daemon started without one)
 * gets the tools, and a profile's map merges per key over the base's. The ONE
 * exception: the active profile ITSELF names `tools.enabled.desktop` (false) — a
 * top-level `true` would be shadowed, so the edit goes where the override lives.
 */
export function desktopEnableProfile(
  configText: string,
  profile: string | undefined,
): string | undefined {
  if (profile === undefined) return undefined;
  const parsed = parseConfigText(configText);
  if (!parsed.ok) return undefined;
  const root = parsed.value as { profiles?: Record<string, { tools?: { enabled?: object } }> };
  const own = root.profiles?.[profile]?.tools?.enabled;
  return own !== undefined && Object.hasOwn(own, "desktop") ? profile : undefined;
}

/** The one command that turns the tools on later (the profile flag only when it matters). */
export const desktopEnableCommand = (profile?: string): string =>
  `tentacle config set tools.enabled.desktop true${profile === undefined ? "" : ` --profile ${profile}`}`;

export interface EnableResult {
  readonly ok: boolean;
  /** The file written (`tools.enabled.desktop` at the top level or under `profiles.<p>`). */
  readonly where: string;
  readonly profile?: string;
  readonly error?: string;
}

/** The profile an enable would target, read from the file (none → top level). */
export function desktopEnableTarget(input: {
  readonly configPath: string;
  readonly profile?: string;
  readonly fs?: ConfigFs;
}): string | undefined {
  let text = "";
  try {
    text = (input.fs ?? nodeConfigFs).readText(input.configPath);
  } catch {
    // no file yet: the top level
  }
  return desktopEnableProfile(text, input.profile);
}

/** Write `tools.enabled.desktop = true` through the config editor. */
export async function enableDesktopTools(input: {
  readonly configPath: string;
  readonly profile?: string;
  readonly fs?: ConfigFs;
}): Promise<EnableResult> {
  const fs = input.fs ?? nodeConfigFs;
  const profile = desktopEnableTarget({ ...input, fs });
  const result = await runConfig({
    op: {
      kind: "set",
      key: "tools.enabled.desktop",
      value: { from: "argv", text: "true" },
    },
    configPath: input.configPath,
    ...(profile !== undefined ? { profile } : {}),
    json: false,
    yes: true,
    isStdinTerminal: false,
    fs,
  });
  const where =
    profile === undefined ? "tools.enabled.desktop" : `profiles.${profile}.tools.enabled.desktop`;
  if (result.code === 0) return { ok: true, where, ...(profile !== undefined ? { profile } : {}) };
  return {
    ok: false,
    where,
    error:
      result.messages
        .map((m) => (m.level === "error" ? m.what : ""))
        .join(" ")
        .trim() || `exit ${result.code}`,
  };
}
