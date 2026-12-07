/**
 * `tentacle config migrate` (docs/feat/model-providers.md D7): an old-shape file
 * → the new shape. Pure: text in, text out. `config-run.ts` reads, asks, backs
 * up and writes.
 *
 * The plan is checked before anyone is asked: the old and the new file are both
 * resolved, for the base and for every profile, and any difference refuses the
 * whole migration (`migrationDifferences`).
 */
import { stripComments } from "jsonc-parser";
import {
  type EditOp,
  parseConfigText,
  planConfigEdits,
  validateFileConfig,
} from "./config-edit.ts";
import { DEFAULT_ANTHROPIC_BASE_URL } from "./defaults.ts";
import { isFormerDefaultConfig } from "./formers.ts";
import { HOME_PORTS, OLD_BUILT_IN_URL, firstRunConfig } from "./home-probe.ts";
import { CONNECTION_VARIABLES } from "./load.ts";
import { applyProfile } from "./profile.ts";
import {
  isLocalURL,
  keyVariable,
  limitsOf,
  lowerProviders,
  usesOldModelShape,
} from "./providers.ts";
import { type Env, type ResolvedConfig, resolveConfig } from "./resolve.ts";
import type {
  FileConfig,
  ModelConfig,
  ModelEntryConfig,
  ProviderConfig,
  ProviderModelConfig,
} from "./schema.ts";

/** An alias that is not called what the old entry was called. */
export interface RenamedAlias {
  readonly from: string;
  readonly to: string;
}

export type MigrationPlan =
  | { readonly kind: "nothing" }
  | {
      readonly kind: "refused";
      readonly error: string;
      readonly details: readonly string[];
    }
  | {
      readonly kind: "plan";
      readonly text: string;
      /** The parsed documents, for a diff that masks secrets. */
      readonly before: unknown;
      readonly after: unknown;
      readonly renamed: readonly RenamedAlias[];
      /** The old file has comments; those inside the rewritten parts are lost. */
      readonly hasComments: boolean;
      /**
       * Entries that shared a keyless main model's server: `TENTACLE_MODEL_API_KEY`
       * reached them, and in the new shape it reaches only the main model.
       */
      readonly keyless: readonly string[];
      /**
       * An untouched first-run file moves the model server: `this changes the
       * model server from <old> to <new>`. Absent when only the spelling of the
       * same local address changed.
       */
      readonly serverChange?: string;
    };

/** What the port check found, for an untouched first-run file (S3-C C4/C5). */
export interface FormerAnswer {
  /** The ports a model server answers on, in the check's order. */
  readonly ports: readonly number[];
}

/**
 * An untouched first-run file gets the new short one. A model server already
 * answering on 8080 (the old built-in address) wins even over a cloud key: a
 * quiet move of a local user to a paid cloud is not acceptable. Else the
 * first-run rules decide. Skipped (`nothing`) when a `TENTACLE_MODEL*` or
 * `TENTACLE_PROVIDER` variable is set: the file would change which server runs.
 */
function planFormer(text: string, env: Env, answer: FormerAnswer | undefined): MigrationPlan {
  const pinned = Object.entries(env).some(
    ([name, value]) =>
      (name.startsWith("TENTACLE_MODEL") || name === "TENTACLE_PROVIDER") &&
      value !== undefined &&
      value !== "",
  );
  if (pinned) {
    return { kind: "nothing" };
  }
  const ports = answer?.ports ?? [];
  const keepLocal = ports.includes(8080);
  const port = keepLocal ? 8080 : (ports[0] ?? HOME_PORTS[0] ?? 11434);
  const cloud = !keepLocal && Boolean(env.ANTHROPIC_API_KEY);
  const next = firstRunConfig({ port, anthropicKey: cloud });
  const before = parseConfigText(text);
  const after = parseConfigText(next);
  if (!before.ok || !after.ok) {
    return { kind: "nothing" };
  }
  const target = cloud ? "https://api.anthropic.com/v1" : `http://127.0.0.1:${port}/v1`;
  return {
    kind: "plan",
    text: next,
    before: before.value,
    after: after.value,
    renamed: [],
    hasComments: true,
    keyless: [],
    ...(target === "http://127.0.0.1:8080/v1"
      ? {}
      : { serverChange: `this changes the model server from ${OLD_BUILT_IN_URL} to ${target}` }),
  };
}

/** Where a key comes from, as the file says it. Compared, never printed. */
type KeySetting = readonly ["none" | "file" | "command" | "variable", string];

/** A server: what decides which provider a model belongs to. */
interface Connection {
  readonly provider: "openai" | "anthropic";
  readonly baseURL: string;
  readonly key: KeySetting;
}

/** A model as the old file describes it: only limits the user really wrote. */
interface OldModel {
  readonly connection: Connection;
  readonly id: string;
  readonly description?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly images?: boolean | undefined;
}

interface Alias {
  name: string;
  readonly model: OldModel;
  /** Only a main model can have one; `claimed` once a main model uses this alias. */
  imageTokens?: number | undefined;
  claimed: boolean;
}

/** One view of the old file (`undefined`: the base) with its models as aliases. */
interface View {
  readonly profile: string | undefined;
  readonly file: FileConfig;
  readonly resolved: ResolvedConfig;
  readonly main: Alias;
  readonly title: Alias | undefined;
  readonly entries: ReadonlyMap<string, Alias>;
}

const NAME_LIMIT = 64;

const objectModel = (file: FileConfig): ModelConfig =>
  typeof file.model === "object" ? file.model : {};

/** The key setting of a level; `apiKey` wins when a file holds both, as it always did. */
function keyOf(level: {
  readonly apiKey?: string | undefined;
  readonly apiKeyCommand?: string | undefined;
}): KeySetting {
  if (level.apiKey !== undefined) {
    return ["file", level.apiKey];
  }
  return level.apiKeyCommand !== undefined ? ["command", level.apiKeyCommand] : ["none", ""];
}

const connectionKey = (c: Connection): string => JSON.stringify([c.provider, c.baseURL, c.key]);

/** The same model, whatever it is called. The description counts only when given. */
const modelKey = (m: OldModel): string =>
  JSON.stringify([
    connectionKey(m.connection),
    m.id,
    m.contextWindow,
    m.maxTokens,
    m.maxImageBytes,
    m.images,
  ]);

const callKey = (m: OldModel): string => modelKey({ ...m, contextWindow: undefined });

/** Resolve a view of the file alone, unless the check passes connection variables. */
function resolveView(file: FileConfig, env: Env = {}): ResolvedConfig {
  const lowered = lowerProviders(file);
  return resolveConfig({ fileConfig: lowered.fileConfig, lowered, env, defaultCwd: "/" });
}

function viewFile(file: FileConfig, profile: string | undefined): FileConfig {
  const applied = applyProfile(file, profile);
  if (!applied.ok) {
    throw new Error(applied.reason);
  }
  return applied.config;
}

/** A name made of the characters a config name may hold. */
function nameFrom(text: string, fallback: string): string {
  const name = text
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, NAME_LIMIT);
  return name === "" ? fallback : name;
}

/** The first free of `name`, `name-2`, `name-3`… */
function freeName(name: string, taken: ReadonlySet<string>): string {
  if (name !== "default" && name !== "__proto__" && !taken.has(name)) {
    return name;
  }
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const next = `${name.slice(0, NAME_LIMIT - suffix.length)}${suffix}`;
    if (!taken.has(next)) {
      return next;
    }
  }
}

/** What to call a server: `home`, a known vendor, or the main word of its host. */
function providerName(connection: Connection): string {
  if (isLocalURL(connection.baseURL)) {
    return "home";
  }
  const host = new URL(connection.baseURL).hostname;
  const labels = host.split(".");
  if (/^[\d.]+$/.test(host) || labels.length < 2) {
    return nameFrom(labels.length < 2 ? host : "server", "server");
  }
  return nameFrom(labels[labels.length - 2] ?? "", "server");
}

/** Collects the different models of every view, each under one alias. */
class Aliases {
  readonly all: Alias[] = [];
  readonly renamed: RenamedAlias[] = [];
  private readonly taken = new Set<string>();

  /** A `models` entry: keeps its name when that name is free. */
  entry(name: string, model: OldModel): Alias {
    const same = this.all.find(
      (a) => modelKey(a.model) === modelKey(model) && a.model.description === model.description,
    );
    const alias = same ?? this.add(name, model);
    if (alias.name !== name) {
      if (!this.renamed.some((r) => r.from === name && r.to === alias.name)) {
        this.renamed.push({ from: name, to: alias.name });
      }
    }
    return alias;
  }

  /** A main model: may share an entry's alias, and adds its own `imageTokens`. */
  main(model: OldModel, imageTokens: number | undefined): Alias {
    const same = this.all.find(
      (a) => modelKey(a.model) === modelKey(model) && (!a.claimed || a.imageTokens === imageTokens),
    );
    const alias = same ?? this.add(nameFrom(model.id, "main"), model);
    alias.claimed = true;
    alias.imageTokens = imageTokens;
    return alias;
  }

  /** A title model: only what its own call uses has to match. */
  title(model: OldModel): Alias {
    return (
      this.all.find((a) => callKey(a.model) === callKey(model)) ??
      this.add(nameFrom(model.id, "title"), model)
    );
  }

  private add(name: string, model: OldModel): Alias {
    const base = name === "default" ? "main" : name;
    const alias: Alias = { name: freeName(base, this.taken), model, claimed: false };
    this.taken.add(alias.name);
    this.all.push(alias);
    return alias;
  }

  names(): Set<string> {
    return new Set(this.taken);
  }
}

/** The main model of one old view, with only the limits its file states. */
function mainOf(file: FileConfig, resolved: ResolvedConfig): OldModel {
  const raw = objectModel(file);
  const limits = limitsOf(raw);
  return {
    connection: { provider: resolved.provider, baseURL: resolved.baseURL, key: keyOf(raw) },
    id: resolved.model,
    contextWindow: limits.contextWindow,
    maxTokens: limits.maxTokens,
    maxImageBytes: limits.maxImageBytes,
    images: limits.images,
  };
}

/** One old entry: what it does not set comes from the main model, written out. */
function entryOf(
  entry: ModelEntryConfig,
  resolved: ResolvedConfig["models"][string],
  main: OldModel,
): OldModel {
  const limits = limitsOf(entry);
  return {
    connection: {
      provider: resolved.provider,
      baseURL: resolved.baseURL,
      key: resolved.apiKeySource === "inherited" ? main.connection.key : keyOf(entry),
    },
    id: resolved.model,
    description: entry.description,
    contextWindow: limits.contextWindow ?? main.contextWindow,
    maxTokens: limits.maxTokens ?? main.maxTokens,
    maxImageBytes: limits.maxImageBytes ?? main.maxImageBytes,
    images: limits.images ?? main.images,
  };
}

/** Every view of the old file, its models gathered as aliases. */
function collect(file: FileConfig, aliases: Aliases): View[] {
  const names = [undefined, ...Object.keys(file.profiles ?? {})];
  const parts = names.map((profile) => {
    const merged = viewFile(file, profile);
    const resolved = resolveView(merged);
    return { profile, file: merged, resolved, main: mainOf(merged, resolved) };
  });
  // Entries first, in every view: they are the names a person already uses.
  const entries = parts.map(({ file: merged, resolved, main }) => {
    const map = new Map<string, Alias>();
    for (const [name, entry] of Object.entries(merged.models ?? {})) {
      const from = resolved.models[name];
      if (from !== undefined) {
        map.set(name, aliases.entry(name, entryOf(entry, from, main)));
      }
    }
    return map;
  });
  return parts.map((part, i): View => {
    const main = aliases.main(part.main, part.resolved.imageTokens);
    const titleId = part.resolved.titleModel;
    return {
      profile: part.profile,
      file: part.file,
      resolved: part.resolved,
      main,
      title:
        titleId === undefined
          ? undefined
          : titleId === part.main.id
            ? main
            : aliases.title({ ...part.main, id: titleId }),
      entries: entries[i] ?? new Map(),
    };
  });
}

/** The `providers` block: one provider per server, each alias under its own. */
function providersOf(aliases: Aliases): Record<string, ProviderConfig> {
  const taken = aliases.names();
  const groups = new Map<string, { name: string; config: ProviderConfig }>();
  for (const alias of aliases.all) {
    const connection = alias.model.connection;
    const id = connectionKey(connection);
    let group = groups.get(id);
    if (group === undefined) {
      const name = freeName(providerName(connection), taken);
      taken.add(name);
      const [kind, key] = connection.key;
      group = {
        name,
        config: {
          ...(connection.provider === "anthropic" ? { provider: "anthropic" as const } : {}),
          ...(connection.provider === "anthropic" &&
          connection.baseURL === DEFAULT_ANTHROPIC_BASE_URL
            ? {}
            : { baseURL: connection.baseURL }),
          ...(kind === "file" ? { apiKey: key } : {}),
          ...(kind === "command" ? { apiKeyCommand: key } : {}),
          models: {},
        },
      };
      groups.set(id, group);
    }
    const {
      id: modelId,
      description,
      contextWindow,
      maxTokens,
      maxImageBytes,
      images,
    } = alias.model;
    const model: ProviderModelConfig = {
      id: modelId,
      ...(description !== undefined ? { description } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(maxImageBytes !== undefined ? { maxImageBytes } : {}),
      ...(alias.imageTokens !== undefined ? { imageTokens: alias.imageTokens } : {}),
      ...(images !== undefined
        ? { input: images ? (["text", "image"] as const).slice() : (["text"] as const).slice() }
        : {}),
    };
    group.config.models = { ...group.config.models, [alias.name]: model };
  }
  return Object.fromEntries([...groups.values()].map((g) => [g.name, g.config]));
}

type Edit = { readonly segments: readonly string[]; readonly op: EditOp };

const set = (segments: readonly string[], value: unknown): Edit => ({
  segments,
  op: { kind: "set", value },
});
const remove = (segments: readonly string[]): Edit => ({ segments, op: { kind: "delete" } });

/** The old name → its alias in this view; an unknown name is left as it is. */
const renamedIn = (view: View, name: string): string => view.entries.get(name)?.name ?? name;

/** The sub-agent names of one level, rewritten with that level's own view. */
function subagentEdits(
  level: Pick<FileConfig, "subagents">,
  view: View,
  base: View,
  baseFile: FileConfig,
  prefix: readonly string[],
): Edit[] {
  const edits: Edit[] = [];
  for (const [type, block] of Object.entries(level.subagents?.types ?? {})) {
    if (block.model !== undefined && renamedIn(view, block.model) !== block.model) {
      edits.push(
        set([...prefix, "subagents", "types", type, "model"], renamedIn(view, block.model)),
      );
    }
  }
  const list = level.subagents?.selectableModels;
  if (list !== undefined) {
    const next = [...new Set(list.map((name) => renamedIn(view, name)))];
    if (next.join() !== list.join()) {
      edits.push(set([...prefix, "subagents", "selectableModels"], next));
    }
  }
  if (view === base) {
    return edits;
  }
  // A name the profile inherits, but that means another model there.
  for (const [type, block] of Object.entries(baseFile.subagents?.types ?? {})) {
    if (
      block.model !== undefined &&
      level.subagents?.types?.[type] === undefined &&
      renamedIn(view, block.model) !== renamedIn(base, block.model)
    ) {
      edits.push(
        set([...prefix, "subagents", "types", type], {
          ...block,
          model: renamedIn(view, block.model),
        }),
      );
    }
  }
  const inherited = baseFile.subagents?.selectableModels;
  if (inherited !== undefined && list === undefined) {
    const next = [...new Set(inherited.map((name) => renamedIn(view, name)))];
    if (next.join() !== [...new Set(inherited.map((n) => renamedIn(base, n)))].join()) {
      edits.push(set([...prefix, "subagents", "selectableModels"], next));
    }
  }
  return edits;
}

/** The edits that turn the old file into the new one. */
function editsFor(file: FileConfig, views: readonly View[], aliases: Aliases): Edit[] {
  const [base, ...profiles] = views;
  if (base === undefined) {
    return [];
  }
  const edits: Edit[] = [set(["model"], base.main.name)];
  if (file.models !== undefined) {
    edits.push(remove(["models"]));
  }
  edits.push(set(["providers"], providersOf(aliases)));
  const settings = objectModel(file);
  if (file.autoTitle === undefined && settings.autoTitle !== undefined) {
    edits.push(set(["autoTitle"], settings.autoTitle));
  }
  if (file.imageDetail === undefined && settings.imageDetail !== undefined) {
    edits.push(set(["imageDetail"], settings.imageDetail));
  }
  if (base.title !== undefined) {
    edits.push(set(["titleModel"], base.title.name));
  }
  edits.push(...subagentEdits(file, base, base, file, []));
  for (const view of profiles) {
    const name = view.profile ?? "";
    const level = file.profiles?.[name] ?? {};
    const prefix = ["profiles", name];
    if (level.model !== undefined && view.main === base.main) {
      edits.push(remove([...prefix, "model"]));
    } else if (view.main !== base.main) {
      edits.push(set([...prefix, "model"], view.main.name));
    }
    if (level.models !== undefined) {
      edits.push(remove([...prefix, "models"]));
    }
    if (view.resolved.autoTitle !== base.resolved.autoTitle) {
      edits.push(set([...prefix, "autoTitle"], view.resolved.autoTitle));
    }
    if (view.resolved.imageDetail !== base.resolved.imageDetail) {
      edits.push(set([...prefix, "imageDetail"], view.resolved.imageDetail ?? "auto"));
    }
    // A profile cannot unset the base's title model: its own main model writes
    // the titles there, which is what an unset `titleModel` did.
    const title = view.title ?? (base.title !== undefined ? view.main : undefined);
    if (title !== undefined && (title !== base.title || level.titleModel !== undefined)) {
      edits.push(set([...prefix, "titleModel"], title.name));
    }
    edits.push(...subagentEdits(level, view, base, file, prefix));
  }
  return edits;
}

/** What one model call looks like, comparable across the two shapes. */
type Call = Readonly<Record<string, unknown>>;

const keyOfResolved = (
  source: string,
  key: string | undefined,
  command: string | undefined,
): KeySetting => {
  if (source === "command") {
    return ["command", command ?? ""];
  }
  return key === undefined || key === ""
    ? ["none", ""]
    : [keyVariable(key) !== undefined ? "variable" : "file", key];
};

/** The old shape reads `${NAME}` as plain text; only a provider reads a variable. */
const asText = (key: KeySetting, newShape: boolean): KeySetting =>
  !newShape && key[0] === "variable" ? ["file", key[1]] : key;

/** Everything a view does with models, by what it does and not by name. */
function facts(file: FileConfig, env: Env): Readonly<Record<string, unknown>> {
  const r = resolveView(file, env);
  const newShape = file.providers !== undefined;
  const mainKey = asText(keyOfResolved(r.apiKeySource, r.apiKey, r.apiKeyCommand), newShape);
  const main: Call = {
    provider: r.provider,
    baseURL: r.baseURL,
    key: mainKey,
    id: r.model,
    contextWindow: r.contextWindow,
    maxTokens: r.maxTokens,
    maxImageBytes: r.maxImageBytes,
    images: r.images,
  };
  const call = (name: string): Call | undefined => {
    const m = Object.hasOwn(r.models, name) ? r.models[name] : undefined;
    return m === undefined
      ? undefined
      : {
          provider: m.provider,
          baseURL: m.baseURL,
          key:
            m.apiKeySource === "inherited"
              ? mainKey
              : asText(keyOfResolved(m.apiKeySource, m.apiKey, m.apiKeyCommand), newShape),
          id: m.model,
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
          maxImageBytes: m.maxImageBytes,
          images: m.images,
        };
  };
  const described = (name: string) => ({
    ...call(name),
    description: r.models[name]?.description,
  });
  const titleCall: Call =
    r.titleAlias !== undefined
      ? (call(r.titleAlias) ?? {})
      : { ...main, id: r.titleModel ?? r.model };
  const { contextWindow: _window, ...title } = titleCall;
  return {
    "main model": main,
    "image tokens": r.imageTokens,
    "image detail": r.imageDetail ?? "auto",
    "automatic titles": r.autoTitle,
    "title model": title,
    "sub-agent models": Object.fromEntries(
      Object.entries(r.subagentModels).map(([type, name]) => [type, call(name)]),
    ),
    "selectable models": r.selectableModels.map(described),
  };
}

/** The models a view offers under any name, for "is every old one still there?". */
function offered(file: FileConfig, env: Env): string[] {
  const r = resolveView(file, env);
  const newShape = file.providers !== undefined;
  const mainKey = asText(keyOfResolved(r.apiKeySource, r.apiKey, r.apiKeyCommand), newShape);
  return Object.values(r.models).map((m) =>
    JSON.stringify([
      m.provider,
      m.baseURL,
      m.apiKeySource === "inherited"
        ? mainKey
        : asText(keyOfResolved(m.apiKeySource, m.apiKey, m.apiKeyCommand), newShape),
      m.model,
      m.contextWindow,
      m.maxTokens,
      m.maxImageBytes,
      m.images,
      m.description,
    ]),
  );
}

/** Key order must not count: the two shapes build their objects differently. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === "object" && inner !== null && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  ) ?? "";

/**
 * Every way the new file would behave differently from the old one, named by
 * place and setting (never a value: one may be a key). Empty: safe to write.
 */
export function migrationDifferences(
  before: FileConfig,
  after: FileConfig,
  env: Env = {},
): string[] {
  const out: string[] = [];
  for (const profile of [undefined, ...Object.keys(before.profiles ?? {})]) {
    const place = profile === undefined ? "the base settings" : `profile ${profile}`;
    const [oldView, newView] = [viewFile(before, profile), viewFile(after, profile)];
    const [oldFacts, newFacts] = [facts(oldView, env), facts(newView, env)];
    for (const [name, value] of Object.entries(oldFacts)) {
      if (canonical(value) !== canonical(newFacts[name])) {
        out.push(`${place}: ${name}`);
      }
    }
    const kept = new Set(offered(newView, env));
    if (offered(oldView, env).some((model) => !kept.has(model))) {
      out.push(`${place}: one of the models`);
    }
  }
  return out;
}

/** The aliases `MigrationPlan.keyless` names. */
function keylessSharers(views: readonly View[]): string[] {
  const names = new Set<string>();
  for (const view of views) {
    if (view.main.model.connection.key[0] !== "none") {
      continue;
    }
    for (const [name, alias] of view.entries) {
      if (alias !== view.main && view.resolved.models[name]?.apiKeySource === "inherited") {
        names.add(alias.name);
      }
    }
  }
  return [...names];
}

/**
 * Old entries inherit the shell's connection variables from the main model; new
 * aliases do not. A refusal when that changes anything, else `undefined`.
 */
function environmentRefusal(
  before: FileConfig,
  after: FileConfig,
  env: Env,
): MigrationPlan | undefined {
  const set = CONNECTION_VARIABLES.filter((name) => Boolean(env[name]));
  if (set.length === 0) {
    return undefined;
  }
  const connection = Object.fromEntries(set.map((name) => [name, env[name]]));
  const details = migrationDifferences(before, after, connection);
  return details.length === 0
    ? undefined
    : {
        kind: "refused",
        error: `with ${set.join(", ")} set, the new file would not behave the same (only the main model reads it): unset it, migrate, then write it in the provider`,
        details,
      };
}

/**
 * The whole migration, planned and checked. Writes nothing. `env` only feeds the
 * check: its values never reach the new file.
 */
export function planMigration(text: string, env: Env = {}, former?: FormerAnswer): MigrationPlan {
  if (isFormerDefaultConfig(text)) {
    return planFormer(text, env, former);
  }
  const parsed = parseConfigText(text);
  if (!parsed.ok) {
    return { kind: "refused", error: parsed.error, details: parsed.details ?? [] };
  }
  // `[]`: a file with a key this version ignores is not migrated (the new shape
  // could not carry what the key means).
  const valid = validateFileConfig(parsed.value, []);
  if (!valid.ok) {
    return {
      kind: "refused",
      error: "the file has errors: fix them first",
      details: valid.details ?? [],
    };
  }
  const file = valid.config;
  if (file.providers !== undefined || !usesOldModelShape(file)) {
    return { kind: "nothing" };
  }
  const aliases = new Aliases();
  const views = collect(file, aliases);
  const plan = planConfigEdits(text, editsFor(file, views, aliases));
  if (!plan.ok) {
    return { kind: "refused", error: plan.error, details: plan.details ?? [] };
  }
  const differences = migrationDifferences(file, plan.config);
  if (differences.length > 0) {
    return {
      kind: "refused",
      error: "the new file would not behave the same",
      details: differences,
    };
  }
  const refused = environmentRefusal(file, plan.config, env);
  if (refused !== undefined) {
    return refused;
  }
  return {
    kind: "plan",
    text: plan.text,
    before: parsed.value,
    after: plan.value,
    renamed: aliases.renamed,
    hasComments: stripComments(text) !== text,
    keyless: keylessSharers(views),
  };
}
