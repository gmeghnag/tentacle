/**
 * What a `run`/`attach` start tells when the laptop's config holds setup a pod
 * session will not use (docs/feat/pod-laptop-only-notice.md). The pod daemon
 * reads ITS OWN config, so a laptop `hooks`, `mcpServers`, `PROMPT.md` identity
 * or `agents/` silently does nothing there; packages have their own line
 * (`main.ts`). Fixed words only: never a value, a count or a path.
 */
import { DEFAULT_SYSTEM_PROMPT, type TentacleConfig } from "./config.ts";
import { loadUserAgentTypes } from "./wiring.ts";

export interface LaptopOnlyFlags {
  readonly hooks: boolean;
  readonly mcpServers: boolean;
  readonly prompt: boolean;
  readonly agents: boolean;
}

/** The one line, naming only what is configured, in a fixed order. `null` for none. */
export function podLaptopOnlyNotice(flags: LaptopOnlyFlags): string | null {
  const items: string[] = [];
  if (flags.hooks) {
    items.push("hooks");
  }
  if (flags.mcpServers) {
    items.push("mcpServers");
  }
  if (flags.prompt) {
    items.push("PROMPT.md");
  }
  if (flags.agents) {
    items.push("agents/");
  }
  if (items.length === 0) {
    return null;
  }
  return `Not applied in a pod session (the pod uses its own): ${items.join(", ")}`;
}

/**
 * Which of the four the laptop really configured. A package's contribution is
 * not the user's: a package hook is tagged `source` (`PackageHook`, and a user
 * hook cannot carry it — the schema is strict) and a package server is
 * namespaced `<pkg>-<server>` by `mergePackageContributions`.
 */
export function laptopOnlyFlags(config: TentacleConfig): LaptopOnlyFlags {
  const packageServers = new Set(
    config.packages.flatMap((pkg) =>
      Object.keys(pkg.mcpServers).map((server) => `${pkg.name}-${server}`),
    ),
  );
  return {
    hooks: config.hooks.some((hook) => !("source" in hook)),
    mcpServers: Object.keys(config.mcpServers).some((key) => !packageServers.has(key)),
    prompt: config.promptIdentity !== DEFAULT_SYSTEM_PROMPT,
    // The user's own dir only: package dirs are the packages line's.
    agents: loadUserAgentTypes(config.configDir).types.length > 0,
  };
}
