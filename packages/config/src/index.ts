/**
 * `@tentacle/config` — layered configuration for the harness.
 *
 * Precedence: environment variables > `config.jsonc` > built-in defaults.
 * Secrets are resolved via `apiKeyCommand` so no API key need live in the
 * config file. The merge (`resolveConfig`) is pure; `loadConfig` adds the I/O
 * (scaffold, read, validate, run the key command).
 */
export * from "./schema.ts";
export * from "./defaults.ts";
export * from "./config-keys.ts";
export { type RefusedConfigKey, refusedKeyNotice, refusedKeyNotices } from "./own-config.ts";
export * from "./unknown-keys.ts";
export * from "./config-edit.ts";
export * from "./config-value.ts";
export * from "./key-docs.ts";
export * from "./profile.ts";
export * from "./profile-session.ts";
export * from "./providers.ts";
export * from "./migrate.ts";
export * from "./home-probe.ts";
export * from "./formers.ts";
export * from "./providers-page.ts";
export * from "./models.ts";
export * from "./resolve.ts";
export * from "./load.ts";
export * from "./decision-config.ts";
export * from "./builtin-skills.ts";
export * from "./skills.ts";
export * from "./skills-scan.ts";
export * from "./hooks-scan.ts";
export * from "./packages.ts";
export * from "./tool-groups.ts";
export * from "./sensors-privacy.ts";
