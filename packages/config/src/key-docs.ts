/**
 * The one place a config key is documented: what it means, its type, its
 * default, its env var, its CLI flag, whether it is carried to a pod, its
 * scope, whether it holds a secret, and an example.
 *
 * The schema (`schema.ts`) keeps SHAPE only (docs/eval/config-cli.md, owner
 * answer Q1 = (b)). Every schema key must have an entry here — `T1` in
 * `test/key-docs.test.ts` fails otherwise, in both directions — and every fact
 * in an entry is pinned against the code that really behaves: the defaults by
 * `resolveConfig` (T2), the env names by `resolveConfig`'s provenance (T3), the
 * flags by `ARGS` (T5), `CARRIED` by `packages/cli` (T6), the secret set (T7).
 *
 * Sections have a `summary` too, so `tentacle explain <section>` can describe
 * itself; and a map's free segment is written `*` (`mcpServers.*.command`),
 * which is also how `explain` prints it.
 */
import { DEFAULT_TOKEN_RATE, TOKEN_RATE_VALUES } from "@tentacle/core";
import {
  DEFAULT_APPS_DOMAIN,
  DEFAULT_APPS_ENABLED,
  DEFAULT_AUTO_TITLE,
  DEFAULT_AUTO_WAKE,
  DEFAULT_BASE_URL,
  DEFAULT_CONTEXT_AUTO_COMPACT,
  DEFAULT_CONTEXT_AWARENESS,
  DEFAULT_CONTEXT_PRUNE_AT_PERCENT,
  DEFAULT_CONTEXT_PRUNE_ENABLED,
  DEFAULT_CONTEXT_PRUNE_KEEP_RECENT_ROUNDS,
  DEFAULT_CONTEXT_PRUNE_MIN_GAIN_PERCENT,
  DEFAULT_CONTEXT_PRUNE_OUTPUT_CHARS,
  DEFAULT_CONTEXT_RESET_ENABLED,
  DEFAULT_CONTEXT_RESET_MAX_PER_MESSAGE,
  DEFAULT_CONTEXT_STEP_PERCENT,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_DEDUP_OUTPUT,
  DEFAULT_MAX_INLINE_OUTPUT_CHARS,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_MODEL,
  DEFAULT_NEVER_CAPTURE,
  DEFAULT_PREVIEWS_ENABLED,
  DEFAULT_PREVIEWS_LINKS,
  DEFAULT_PROVIDER,
  DEFAULT_REDACT_SECRETS,
  DEFAULT_SCHEDULES_EXPIRY_DAYS,
  DEFAULT_SCHEDULES_MAX_AHEAD_DAYS,
  DEFAULT_SCHEDULES_MAX_JOBS,
  DEFAULT_SCHEDULES_MIN_INTERVAL_MINUTES,
  DEFAULT_SCHEDULES_PROMPT_MAX_CHARS,
  DEFAULT_SESSION_HOP_TOOL,
  DEFAULT_SUBAGENTS_ENABLED,
  DEFAULT_SUBAGENTS_TWO_WAY,
  DEFAULT_SUBAGENT_EXECUTION,
  DEFAULT_SUBAGENT_MAX_ITERATIONS,
  DEFAULT_SUBAGENT_MAX_PARALLEL,
  DEFAULT_SUBAGENT_MAX_TOKENS,
  DEFAULT_SUMMARIZE_LARGE_OUTPUT,
  DEFAULT_TABULATE_JSON,
  DEFAULT_TOOL_EXECUTION,
  DEFAULT_TOOL_MAX_PARALLEL,
  DEFAULT_TOOL_OUTPUT_RETENTION_DAYS,
  DEFAULT_WORKLOAD_SHELL_TOOL,
  defaultWritableDirs,
} from "./defaults.ts";
import type { ResolvedConfig } from "./resolve.ts";

/** A path that holds a single value (`model.model`) or children (`model`). */
export type KeyKind = "leaf" | "section";

/**
 * Where the path may be written: `user` = only the top level of
 * `config.jsonc`, `profile` = inside a profile, `both` = the same key in
 * either (every setting but `$schema`/`profiles`).
 */
export type KeyScope = "user" | "profile" | "both";

/**
 * Whether the laptop carries the key into a pod (`CARRIED`'s classes,
 * packages/cli/src/carried-settings.ts): `pinned` (P) the laptop decides,
 * `workspace` (W) the laptop's value is the lowest layer, `published` the laptop's value
 * is not carried itself but decides what a pod may ask for (the pod's own is ignored;
 * outside T6's comparison), `no` not carried —
 * the pod uses its own.
 */
export type KeyCarried = "pinned" | "workspace" | "published" | "no";

/** One key's documentation. */
export interface KeyDoc {
  /** One line: what it is. Required for every node, sections included. */
  readonly summary: string;
  readonly kind: KeyKind;
  /** Where it may be written. */
  readonly scope: KeyScope;
  /** Laptop → pod. Required on every entry, so T6 can compare a total set. */
  readonly carried: KeyCarried;
  /**
   * `boolean`, `string`, `integer`, `number`, `enum`, `array`, `map`, `object` —
   * or a union of them, members joined with `" | "` (`readOnlyTools` is
   * `"enum | array"`). T1 compares it with the schema walker's own type, so it
   * cannot be a second opinion.
   */
  readonly type?: string;
  /** The allowed values, for an `enum` (or the literals of a union with one). */
  readonly values?: readonly string[];
  /** The value, or a map of values (`"values"`), must never be printed. */
  readonly secret?: true | "values";
  /**
   * The built-in default when the key is unset (a thunk reading the same
   * `DEFAULT_*` constants the loader uses). Absent: the key has none — it is
   * optional, or its default is "unset means X" (see `details`).
   */
  readonly default?: () => unknown;
  /**
   * The default as TEXT, for a default that is runtime state and cannot be
   * printed as a value: `tools.writableDirs` resolves to `["/tmp"]` here, but
   * its real default is the system temp dir (`$TMPDIR`) and `/tmp`, computed
   * per machine. Shown instead of `JSON.stringify(default())` wherever a
   * default is rendered (the config guide's table, the `explain` card and list).
   */
  readonly defaultText?: string;
  /**
   * The resolved field this key feeds, so T2 compares `default()` against a
   * real resolution instead of a hand-written value. Present exactly when
   * `default` is (except the four CLI-side defaults), which is what makes T2 a
   * total pin rather than a spot check.
   */
  readonly resolved?: (config: ResolvedConfig) => unknown;
  /** The `ResolvedConfig.sources` key this setting's provenance lands in (T3). */
  readonly sourceKey?: keyof ResolvedConfig["sources"];
  /** The env var that overrides it. */
  readonly env?: string;
  /** How the env var is WRITTEN (`":"-separated; empty = []`), beside its name. */
  readonly envNote?: string;
  /** The env var is inverted: a truthy value turns the setting OFF. */
  readonly envInverts?: true;
  /** A short, VALID value for `env` — what T3 sets to prove the env is read. */
  readonly sample?: string;
  /** The CLI flag that overrides it, as written on a command line. */
  readonly flag?: string;
  /** The long form: behaviour, edge cases, why. */
  readonly details?: string;
  /** A JSONC value fragment, as it would appear in `config.jsonc`. */
  readonly example?: string;
}

const PROVIDER_VALUES = ["openai", "anthropic"] as const;
const EXECUTION_VALUES = ["sequential", "read-only", "parallel"] as const;
const THEME_VALUES = ["auto", "dark", "light"] as const;
const CHART_GLYPH_VALUES = ["braille", "blocks"] as const;
const ENGINE_VALUES = ["kubernetes", "docker", "podman"] as const;

/**
 * Every key of the top-level file, before the `profiles.*` mirror is derived.
 * Order follows the schema, so `explain` reads like `config.jsonc`.
 */
const FILE_KEYS: Readonly<Record<string, KeyDoc>> = {
  $schema: {
    summary: "A JSON-schema pointer for editor completion; accepted and ignored.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    details:
      "Retained so editors can offer hints, and so a config copied from another machine keeps working. tentacle itself never reads it.",
    example: '"./config.schema.json"',
  },
  model: {
    summary: 'The run\'s model: an alias (`"sonnet"`) or the old settings object.',
    kind: "leaf",
    type: "object | string",
    scope: "both",
    carried: "no",
    example: '"sonnet"',
    details:
      "New shape (docs/feat/model-providers.md D1): the alias of a model its `providers` entry defines — the endpoint and the key are written once, there. The old shape (an object with provider/baseURL/model/apiKey/…) is still read, and a file uses one shape or the other, never both: `tentacle config migrate` rewrites an old file and keeps a backup. In a profile, `model` REPLACES the base one (an alias names one model whole). A PROVIDER name works here too (`model: home`): the server is asked which model to use when tentacle starts (`tentacle config docs providers`).",
  },
  "model.provider": {
    summary: "The API flavour: `openai` (chat/completions) or `anthropic` (Messages).",
    kind: "leaf",
    type: "enum",
    values: [...PROVIDER_VALUES],
    scope: "both",
    carried: "no",
    default: () => DEFAULT_PROVIDER,
    resolved: (c) => c.provider,
    sourceKey: "provider",
    env: "TENTACLE_PROVIDER",
    sample: "anthropic",
    details:
      "`openai` targets any `/v1/chat/completions` endpoint (llama.cpp, vLLM, OpenAI, Ollama); `anthropic` targets the native Messages API at `/v1/messages`. The default base URL follows this setting.",
    example: '"anthropic"',
  },
  "model.baseURL": {
    summary: "The endpoint, including its API version.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_BASE_URL,
    // The default follows the provider, so the one value `DEFAULT_BASE_URL`
    // holds is not the whole answer.
    defaultText:
      "`http://localhost:8080/v1` (openai) or `https://api.anthropic.com/v1` (anthropic)",
    resolved: (c) => c.baseURL,
    sourceKey: "baseURL",
    env: "TENTACLE_MODEL_BASE_URL",
    sample: "http://127.0.0.1:8080/v1",
    details:
      "Default depends on the provider: `http://localhost:8080/v1` for openai, `https://api.anthropic.com/v1` for anthropic. An explicit value always wins.",
    example: '"http://localhost:8080/v1"',
  },
  "model.model": {
    summary: "The model id sent to the endpoint (`--model <id>` beats it, for that command).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_MODEL,
    resolved: (c) => c.model,
    sourceKey: "model",
    env: "TENTACLE_MODEL",
    sample: "qwen3-coder-30b",
    flag: "--model",
    details:
      "`--model <id>` (on the commands that start a session) uses that id on the active profile's endpoint for that command only; it beats both this key and `TENTACLE_MODEL`.",
    example: '"qwen3-coder-30b"',
  },
  "model.autoTitle": {
    summary: "The old-shape spelling of the top-level `autoTitle`; still read.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    example: "false",
    details:
      "A new-shape file says `autoTitle` at the top level (it is not about ONE model). An old-shape file keeps this key, and it wins over the top-level one.",
  },
  "model.titleModel": {
    summary: "The old-shape spelling of the top-level `titleModel`; still read.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "A new-shape file says `titleModel` at the top level, naming an alias. An old-shape file keeps this key, and it wins over the top-level one.",
    example: '"qwen3-4b"',
  },
  "model.apiKey": {
    summary: "A literal API key — stored in plaintext (prefer `apiKeyCommand`).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    secret: true,
    env: "TENTACLE_MODEL_API_KEY",
    sample: "s3cret",
    details:
      "Any copy of this file exposes the key. `TENTACLE_MODEL_API_KEY` beats it, and it beats the file's `apiKeyCommand` (precedence: env › apiKey › apiKeyCommand).",
    example: '"sk-…"',
  },
  "model.apiKeyCommand": {
    summary: "A shell command whose stdout is the key; never written to disk.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    secret: true,
    details:
      'Runs at startup (not for `connect`, which loads no model config), and its output is trimmed. Treat it as a secret: a command line can embed one (`curl -H "Authorization: Bearer …"`) where `pass show x` would not.',
    example: '"cat ~/.cache/llama-api-key"',
  },
  "model.contextWindow": {
    summary: "The context window in tokens: the fill meter and the model's context line.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_CONTEXT_WINDOW,
    resolved: (c) => c.contextWindow,
    sourceKey: "contextWindow",
    env: "TENTACLE_CONTEXT_WINDOW",
    sample: "32000",
    details:
      "Used by the TUI's context meter and by `contextAwareness`. It does not truncate anything: it is the budget those two report against.",
    example: "128000",
  },
  "model.maxTokens": {
    summary: "Max output tokens per response (`max_tokens` on the wire).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    // No `default`: unset means "let the provider decide", and that decision
    // differs by provider, so it is text.
    defaultText: "omitted for openai (the server decides); `64000` for anthropic",
    resolved: (c) => c.maxTokens,
    sourceKey: "maxTokens",
    env: "TENTACLE_MAX_TOKENS",
    sample: "4096",
    details:
      "Unset: omitted for openai (the server decides), 64000 for anthropic (its API requires one). Lower it for a model with a smaller cap.",
    example: "64000",
  },
  "model.temperature": {
    summary: "Sampling temperature on the wire, 0–2; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details:
      "Lower is more deterministic. Unset means the server's own default; a session override (Parameters) wins over this value.",
    example: "0.7",
  },
  "model.topP": {
    summary: "Nucleus sampling (`top_p`) on the wire, 0–1; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details:
      "Usually set instead of `temperature`, not with it. Unset means the server's own default; a session override wins over this value.",
    example: "0.95",
  },
  "model.topK": {
    summary: "Top-k sampling (`top_k` on the wire), an integer ≥ 1; unset sends nothing.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details:
      "OpenAI-compatible servers (llama.cpp, vLLM, SGLang); an Anthropic model takes only `topK`. Qwen's recommended anti-loop setting is `topK: 20` with `presencePenalty: 1.5`. Unset means the server's own default; a session override wins over this value.",
    example: "20",
  },
  "model.minP": {
    summary: "Min-p sampling (`min_p` on the wire), 0–1; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details:
      "OpenAI-compatible servers (llama.cpp, vLLM, SGLang); an Anthropic model does not take it. Unset means the server's own default; a session override wins over this value.",
    example: "0.05",
  },
  "model.presencePenalty": {
    summary: "Presence penalty (`presence_penalty` on the wire), −2–2; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details:
      "Positive values discourage repeating a token that already appeared; Qwen's anti-loop advice is `topK: 20` with `presencePenalty: 1.5`. An OpenAI-compatible or OpenAI model takes it, never an Anthropic one. Unset means the server's own default; a session override wins over this value.",
    example: "1.5",
  },
  "model.frequencyPenalty": {
    summary: "Frequency penalty (`frequency_penalty` on the wire), −2–2; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details:
      "Penalises a token in proportion to how often it already appeared. An OpenAI-compatible or OpenAI model takes it, never an Anthropic one. Unset means the server's own default; a session override wins over this value.",
    example: "0.5",
  },
  "model.repetitionPenalty": {
    summary: "Repetition penalty (`repetition_penalty` on the wire), > 0; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details:
      "The llama.cpp/vLLM knob (1 is neutral, above 1 discourages repetition); an OpenAI-compatible server may accept it, an Anthropic model never. Unset means the server's own default; a session override wins over this value.",
    example: "1.1",
  },
  "model.reasoningEffort": {
    summary: "How hard a reasoning model thinks; unset sends nothing.",
    kind: "leaf",
    type: "enum",
    values: ["off", "low", "medium", "high"],
    scope: "both",
    carried: "no",
    details:
      "`off` sends the provider's do-not-reason switches. Unset means the server's own default; a session override wins over this value. A provider that refuses the field is retried once without it, never failed.",
    example: '"low"',
  },
  "model.maxImageBytes": {
    summary: "Raw bytes one image may have on this model's wire (its own limit).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details:
      "Unset: the provider default (anthropic 3.75 MB, an OpenAI-compatible endpoint 5 MB). An image over it is never read or sent: the model sees a placeholder naming the image and the limit, so an over-limit image can never 400 every later turn of the session.",
    example: "3932160",
  },
  "model.imageDetail": {
    summary: "The old-shape spelling of the top-level `imageDetail`; still read.",
    kind: "leaf",
    type: "enum",
    values: ["auto", "low", "high"],
    scope: "both",
    carried: "no",
    details:
      'A new-shape file says `imageDetail` at the top level. An old-shape file keeps this key, and it wins over the top-level one. Default "auto".',
    example: "low",
  },
  "model.imageTokens": {
    summary: "Tokens one image costs the context estimate (prune and the meter).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details:
      "Unset: the provider's estimate (anthropic 1600, an OpenAI-compatible endpoint 3200, rounded up from a measured Qwen ≈3.1k). Raise it if a local model charges more per image.",
    example: "3200",
  },
  "model.images": {
    summary: "Whether this model takes images at all (an attached screenshot reaches it).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    details:
      "Unset: the provider default (anthropic true, an OpenAI-compatible endpoint false). `true` opts a compatible endpoint in; `false` refuses image prompts even on anthropic. A session whose model takes no images advertises no image input, so a client refuses the attach before uploading anything.",
    example: "true",
  },
  "model.input": {
    summary: 'What this model takes in: `["text"]`, or `["text", "image"]` for a vision model.',
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    details:
      "The newer spelling of `images` (owner P7): `text` is mandatory, and one level says it ONE way — `input` beside `images` is refused. Unset: the provider default (anthropic takes images, an OpenAI-compatible endpoint does not).",
    example: '["text", "image"]',
  },
  autoTitle: {
    summary: "Ask a model to name each session after its first exchange.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_AUTO_TITLE,
    resolved: (c) => c.autoTitle,
    sourceKey: "autoTitle",
    details:
      "On by default (docs/feat/auto-title-default.md): one small model call per session, after the first exchange, cancelled when a turn starts. `false`: the title is the first user message (rename it with `/rename`). On `run`/`attach` the LAPTOP's value decides, so a pod's own config never turns it on. An old-shape file says `model.autoTitle` instead.",
    example: "false",
  },
  titleModel: {
    summary: "The alias of the model that writes those titles, e.g. a cheaper one.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Used only when `autoTitle` is on (a startup notice says so otherwise). Unset: `model`. The call rides the title model's own provider and key; on a pod the laptop makes it. An old-shape file says `model.titleModel` (a model id on the main endpoint) instead.",
    example: '"haiku"',
  },
  imageDetail: {
    summary: "The detail image_view sends a PDF's picture at: auto, low or high.",
    kind: "leaf",
    type: "enum",
    values: ["auto", "low", "high"],
    scope: "both",
    carried: "no",
    details:
      'Default "auto": the model chooses per call ("low" ≤ 768 px for a picture\'s overall content, "high" ≤ 1568 px for small text). "low" or "high" forces it and hides the choice. An old-shape file says `model.imageDetail` instead.',
    example: "low",
  },
  models: {
    summary:
      "Named models for sub-agents: each has the keys of `model`; unset keys come from `model`.",
    kind: "section",
    type: "map",
    scope: "both",
    carried: "pinned",
    details:
      "An unset key takes the main model's EFFECTIVE value (after the profile, env and `--model`). The connection group moves as a unit, as in a profile: an entry that sets any of provider/baseURL/apiKey/apiKeyCommand inherits none of them, so the main key is never sent to another endpoint — repeat the key (or its command) if that endpoint needs one, even when it is the same URL. Key commands run at startup, before the TUI; an identical command runs once. A `run --detach`'s background relay has no terminal: it runs only the commands of the published entries, 10 s each, and a failure makes just that entry unavailable to the detached run (see relay.log). `autoTitle` and `titleModel` are accepted in an entry and have no effect there (titles are a `model` setting). In a profile, entries merge by name and a profile's entry replaces the base one whole. On `run`/`attach` a pod can ask only for the entries `subagents.types` and `subagents.selectableModels` use. Their names, context windows and selectable descriptions travel to the pod; keys, URLs and model ids never do: the calls run on the laptop. An entry nothing uses is not available to a pod. A pod's named calls have the same exposure as its main-model calls: no extra limit on the laptop. A pod's own `agents/*.md` `model` never picks an entry (unlike a local run): only this laptop's `subagents.types` and the agent's selectable `model` argument do.",
  },
  "models.*": {
    summary: "One named model, referenced by its name.",
    kind: "section",
    scope: "both",
    carried: "no",
    details:
      "`models.<name>` — a name holds letters, digits, `_` and `-` (at most 64). Used by `subagents.types.<type>.model`, `subagents.selectableModels` and an `agents/*.md` `model` (a `models` name first, else a model id on the main endpoint).",
  },
  "models.*.provider": {
    summary:
      "The API flavour; setting it (or any connection key) inherits no endpoint or key from `model`.",
    kind: "leaf",
    type: "enum",
    values: [...PROVIDER_VALUES],
    scope: "both",
    carried: "no",
    details:
      "Unset with no other connection key: `model`'s provider. Unset beside a `baseURL`/key of its own: `openai`.",
    example: '"anthropic"',
  },
  "models.*.baseURL": {
    summary: "The endpoint; unset with no other connection key: `model`'s.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Setting it inherits no provider and no key from `model`. Unset beside another connection key: the provider's default URL.",
    example: '"http://localhost:8081/v1"',
  },
  "models.*.model": {
    summary: "The model id sent to the endpoint; unset: `model`'s.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    example: '"qwen3-4b"',
  },
  "models.*.autoTitle": {
    summary: "Accepted for the shape of `model`; has no effect inside an entry.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    details: "Session titles are decided by `model.autoTitle` only.",
    example: "false",
  },
  "models.*.titleModel": {
    summary: "Accepted for the shape of `model`; has no effect inside an entry.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details: "The title model is `model.titleModel` only.",
    example: '"qwen3-4b"',
  },
  "models.*.apiKey": {
    summary: "A literal API key for this entry — stored in plaintext (prefer `apiKeyCommand`).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    secret: true,
    details:
      "Any copy of this file exposes the key. `TENTACLE_MODEL_API_KEY` applies to `model` only; an entry with an endpoint of its own never inherits a key.",
    example: '"sk-…"',
  },
  "models.*.apiKeyCommand": {
    summary: "A shell command whose stdout is this entry's key; run at startup.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    secret: true,
    details:
      "Runs once at startup, before the TUI (an identical command runs once for every entry and `model`); its output is trimmed and never written. Not run by a pod daemon. Treat it as a secret: a command line can embed one.",
    example: '"pass show anthropic"',
  },
  "models.*.contextWindow": {
    summary: "This model's context window in tokens; unset: `model`'s.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details: "The window a sub-agent on this model counts its context line against.",
    example: "32768",
  },
  "models.*.maxTokens": {
    summary: "Max output tokens per response; unset: `model`'s.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    example: "8192",
  },
  "models.*.temperature": {
    summary: "Sampling temperature for this model; unset: `model`'s.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    example: "0.7",
  },
  "models.*.topP": {
    summary: "Nucleus sampling (`top_p`) for this model; unset: `model`'s.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    example: "0.95",
  },
  "models.*.topK": {
    summary: "Top-k sampling (`top_k`) for this model; unset: `model`'s.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    example: "20",
  },
  "models.*.minP": {
    summary: "Min-p sampling (`min_p`) for this model; unset: `model`'s.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    example: "0.05",
  },
  "models.*.presencePenalty": {
    summary: "Presence penalty (`presence_penalty`) for this model; unset: `model`'s.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    example: "1.5",
  },
  "models.*.frequencyPenalty": {
    summary: "Frequency penalty (`frequency_penalty`) for this model; unset: `model`'s.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    example: "0.5",
  },
  "models.*.repetitionPenalty": {
    summary: "Repetition penalty (`repetition_penalty`) for this model; unset: `model`'s.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    example: "1.1",
  },
  "models.*.reasoningEffort": {
    summary: "Reasoning effort for this model; unset: `model`'s.",
    kind: "leaf",
    type: "enum",
    values: ["off", "low", "medium", "high"],
    scope: "both",
    carried: "no",
    example: '"low"',
  },
  "models.*.images": {
    summary: "Whether this model takes images at all; unset: `model`'s.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    details:
      "For a `models` entry whose endpoint differs from the main model's: a vision-capable cloud model beside a local text-only one, say. Unset inherits `model.images`.",
    example: "true",
  },
  "models.*.maxImageBytes": {
    summary: "Raw bytes one image may have on this model's wire; unset: `model`'s.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details:
      "For an endpoint whose image limit differs from this model's provider default. An image over it is never read or sent: the model sees a placeholder naming the image, so the session stays usable.",
    example: "3932160",
  },
  "models.*.description": {
    summary: "When to pick this model — shown to the agent when it is selectable.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Listed in the `agent_task` description when the entry is in `subagents.selectableModels`. Sent to the model, and to a pod on `run`/`attach`: never put a secret here. At most 300 characters.",
    example: '"Small and quick: file searches, summaries."',
  },
  "models.*.input": {
    summary: "What this entry takes in; unset: `model`'s.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    details:
      "The newer spelling of `images`, as on `model`: `text` is mandatory, and `input` beside `images` on one level is refused.",
    example: '["text", "image"]',
  },
  providers: {
    summary: "The servers tentacle may use, by name: one URL and one key each, written once.",
    kind: "section",
    type: "map",
    scope: "user",
    carried: "no",
    details:
      "Top-level only: a profile names an alias, never a server (the key — and where it may be sent — belongs to the file, once). `providers.<name>` holds the connection, the key and the models this server offers under short aliases; `model` and `titleModel` then name an alias. On `run`/`attach` the LAPTOP's providers decide: a pod never receives a URL, a key or a server id. Local servers, ports, keys and the one-request-at-a-time queue: `tentacle config docs providers`.",
  },
  "providers.*": {
    summary: "One server and its key, and the models it offers under short aliases.",
    kind: "section",
    scope: "user",
    carried: "no",
    details:
      "`providers.<name>` — a name holds letters, digits, `_` and `-` (at most 64). An alias is unique across ALL providers, and a provider name is itself usable as a model when it defines no `models` (a server that answers with one model). `apiKey` beside `apiKeyCommand` is refused.",
  },
  "providers.*.provider": {
    summary: "The API flavour of this server: `openai` (chat/completions) or `anthropic`.",
    kind: "leaf",
    type: "enum",
    values: [...PROVIDER_VALUES],
    scope: "user",
    carried: "no",
    details:
      "Unset: `openai` — any `/v1/chat/completions` endpoint (llama.cpp, vLLM, OpenAI, Ollama). `anthropic` targets the native Messages API at `/v1/messages`. The default base URL follows this setting.",
    example: '"anthropic"',
  },
  "providers.*.baseURL": {
    summary: "This server's endpoint, including its API version.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    defaultText:
      "`http://localhost:8080/v1` (openai) or `https://api.anthropic.com/v1` (anthropic)",
    details:
      "Default depends on `provider`, exactly as for `model.baseURL`; an explicit value always wins. Every model of this provider sends its key here, and nowhere else.",
    example: '"http://127.0.0.1:11434/v1"',
  },
  "providers.*.apiKey": {
    summary: "A literal key, or `${VAR}` read from the environment when the file loads.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    secret: true,
    details:
      '"${NAME}" is the recommended form (owner P2): the file holds a name, never the secret, and the value is never written back. A missing or empty variable means "no key": one line names it, and no request is sent without a key (a provider nothing uses only makes the picker say `no key`). A literal key is accepted but discouraged — any copy of the file exposes it, so `apiKeyCommand` is the safer literal-free form.',
    example: '"…"',
  },
  "providers.*.apiKeyCommand": {
    summary: "A shell command whose stdout is this server's key; never written to disk.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    secret: true,
    details:
      "The answer for a process with no shell variables — a `serve`/`daemon` started at login, a `run --detach` relay. Runs at startup and its output is trimmed; never run in a pod (the laptop holds the key). Treat it as a secret: a command line can embed one.",
    example: '"cat ~/.cache/llama-api-key"',
  },
  "providers.*.models": {
    summary: "The models this server offers, by short alias.",
    kind: "section",
    type: "map",
    scope: "user",
    carried: "no",
    details:
      "`model`, `titleModel`, `models.*.model`, `subagents.types` and the picker name an alias from here. A provider with no `models` still defines one model: its own name, using the provider's limits and no id of its own.",
  },
  "providers.*.models.*": {
    summary: "One model of this server: its server id, a description and its limits.",
    kind: "section",
    scope: "user",
    carried: "no",
    details:
      '`providers.<server>.models.<alias>` — the alias is what every other key names (`model: "sonnet"`). No connection key here: the provider holds the URL and the key, once, which is the point of the shape. A model never inherits another model\'s limits (a local alias beside a cloud `model` keeps its own small window).',
  },
  "providers.*.models.*.id": {
    summary: "The id this server itself uses for the model (`claude-sonnet-5-5`).",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    details: "Sent on the wire verbatim. Required: an alias with no id names nothing to send.",
    example: '"claude-sonnet-5-5"',
  },
  "providers.*.models.*.description": {
    summary: "When to pick this model — shown to the agent when it is selectable.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    details:
      "At most 300 characters. Sent to the model, and to a pod on `run`/`attach`: never put a secret here.",
    example: '"Small and quick: file searches, summaries."',
  },
  "providers.*.contextWindow": {
    summary: "Context window of this server's models, in tokens; a model may override it.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    details:
      "The fill meter and the model's context line. Unset: tentacle's default. A model of this provider overrides it with its own, and none of them inherits the main `model`'s window.",
    example: "32768",
  },
  "providers.*.maxTokens": {
    summary: "Max output tokens per response for this server's models.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    example: "8192",
  },
  "providers.*.maxImageBytes": {
    summary: "Raw bytes one image may have on this server's wire.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    details: "Unset: the provider default. An image over it is never read or sent.",
    example: "3932160",
  },
  "providers.*.imageTokens": {
    summary: "Tokens one image costs this server's context estimate (prune and the meter).",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    example: "3200",
  },
  "providers.*.images": {
    summary: "Whether this server's models take images at all; a model may override it.",
    kind: "leaf",
    type: "boolean",
    scope: "user",
    carried: "no",
    details: "Unset: the provider default (anthropic true, an OpenAI-compatible endpoint false).",
    example: "true",
  },
  "providers.*.sensorsWarning": {
    summary: "Show the health-data notice when this provider's model is offered the sensors tools.",
    kind: "leaf",
    type: "boolean",
    scope: "user",
    carried: "no",
    details:
      "Default: on for providers named `anthropic` or `openai`, off for every other (a local server, a home `serve`, a cloud endpoint under another name). `true` warns this provider, `false` silences it. Shown once per session and per text; only a notice: the tools themselves are `tools.enabled.sensors`.",
    example: "false",
  },
  "providers.*.input": {
    summary: "What this server's models take in; a model may override it.",
    kind: "leaf",
    type: "array",
    scope: "user",
    carried: "no",
    details:
      "The newer spelling of `images`, as on `model`: `text` is mandatory, never both forms on one level.",
    example: '["text", "image"]',
  },
  "providers.*.models.*.contextWindow": {
    summary: "This model's context window in tokens; unset: its provider's, then the default.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    details: "Per model, because one server may offer a small and a large model.",
    example: "128000",
  },
  "providers.*.models.*.maxTokens": {
    summary: "Max output tokens per response for this model.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    example: "64000",
  },
  "providers.*.models.*.temperature": {
    summary: "Sampling temperature for this model, 0–2; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    example: "0.7",
  },
  "providers.*.models.*.topP": {
    summary: "Nucleus sampling (`top_p`) for this model, 0–1; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    example: "0.95",
  },
  "providers.*.models.*.topK": {
    summary: "Top-k sampling (`top_k`) for this model, an integer ≥ 1; unset sends nothing.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    example: "20",
  },
  "providers.*.models.*.minP": {
    summary: "Min-p sampling (`min_p`) for this model, 0–1; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    example: "0.05",
  },
  "providers.*.models.*.presencePenalty": {
    summary: "Presence penalty (`presence_penalty`) for this model, −2–2; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    example: "1.5",
  },
  "providers.*.models.*.frequencyPenalty": {
    summary: "Frequency penalty (`frequency_penalty`) for this model, −2–2; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    example: "0.5",
  },
  "providers.*.models.*.repetitionPenalty": {
    summary: "Repetition penalty (`repetition_penalty`) for this model, > 0; unset sends nothing.",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    example: "1.1",
  },
  "providers.*.models.*.reasoningEffort": {
    summary: "Reasoning effort for this model; unset sends nothing.",
    kind: "leaf",
    type: "enum",
    values: ["off", "low", "medium", "high"],
    scope: "user",
    carried: "no",
    example: '"low"',
  },
  "providers.*.models.*.maxImageBytes": {
    summary: "Raw bytes one image may have on this model's wire.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    example: "3932160",
  },
  "providers.*.models.*.imageTokens": {
    summary: "Tokens one image costs this model's context estimate.",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    example: "1600",
  },
  "providers.*.models.*.images": {
    summary: "Whether this model takes images at all.",
    kind: "leaf",
    type: "boolean",
    scope: "user",
    carried: "no",
    details: "Unset: its provider's, then the provider default.",
    example: "true",
  },
  "providers.*.models.*.input": {
    summary: "What this model takes in; unset: its provider's.",
    kind: "leaf",
    type: "array",
    scope: "user",
    carried: "no",
    example: '["text", "image"]',
  },
  hooks: {
    summary: "Shell commands run on agent events, with a JSON input on stdin.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    details:
      "Each object is `{ event, name?, matcher?, command, timeout?, onFailure? }`. `tool_call` may allow / ask / deny / rewrite a call (exit 2 = deny, stderr = the reason) and `tool_result` may replace a result; `turn_start`/`turn_end`/`model_request` are notifications (docs/feat/hooks-core.md). A failed hook is ignored unless `onFailure` is `block`; `timeout` defaults to 600 s. A profile's `hooks` REPLACES the base list; project hooks from a repo need a trust decision first.",
    example:
      '[\n    { "event": "tool_call", "matcher": "shell", "command": "~/.config/tentacle/hooks/no-rm.sh" }\n  ]',
  },
  systemPromptFile: {
    summary: "The system prompt file: relative to the config dir, or absolute.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    sourceKey: "systemPrompt",
    env: "TENTACLE_SYSTEM_PROMPT",
    envNote: "inline, not a path",
    sample: "hello",
    // No `default` thunk: the loader reads this file's CONTENT into the prompt
    // (`defaultResponse` is not a resolved setting), so the default is a name.
    defaultText: "`PROMPT.md` in the config dir",
    details:
      "Default `PROMPT.md` in the config dir (scaffolded on first run). `TENTACLE_SYSTEM_PROMPT` is NOT a path: it is the whole prompt, inline, and wins. The repo's `AGENTS.md` and the skills catalog are appended after it, never replacing it. A `PROMPT.md` left exactly as an earlier version wrote it counts as the built-in default.",
    example: '"PROMPT.md"',
  },
  systemPromptEnvironment: {
    summary: "State the working directory and platform at the end of the system prompt.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => true,
    sourceKey: "systemPromptEnvironment",
    resolved: (c) => c.systemPromptEnvironment,
    details:
      "Added to each request, never stored with the session: a `<cwd>` block with the directory the session's tools work in, then a `<platform>` line, then, for the main agent, a `<remote_agents>` block listing the `a2a` agents under `harnesses` it can call (name, your description, host; at most 16; none while `agent_task` is off). In `run`/`attach` the directory and platform are the pod's, the pod's own config decides, and no remote agent is listed. Set `false` to send the prompt without any of it, e.g. when your prompt already states the directory.",
    example: "false",
  },
  loadAgentsMd: {
    summary: "Auto-load a per-repo `AGENTS.md` into the system prompt.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => true,
    sourceKey: "loadAgentsMd",
    env: "TENTACLE_NO_AGENTS_MD",
    envInverts: true,
    sample: "0",
    details:
      "Found by walking up from the workspace to the repo root and appended after the identity prompt as project rules. `TENTACLE_NO_AGENTS_MD` is inverted: a truthy value disables it, so `0` means on.",
    example: "false",
  },
  loadSkills: {
    summary: "Discover Agent Skills and offer the `skill` tool.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => true,
    sourceKey: "loadSkills",
    env: "TENTACLE_NO_SKILLS",
    envInverts: true,
    sample: "0",
    details:
      "Scans `.agents/skills/` up to the repo root, `<configDir>/skills/` and `~/.agents/skills/`, and lists what it finds in the system prompt, plus the skills that ship inside tentacle (off until turned on, see `skills.builtin`). `TENTACLE_NO_SKILLS` is inverted: a truthy value disables it.",
    example: "false",
  },
  skills: {
    summary: "Agent Skills settings.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "skills.builtin": {
    summary: 'Skills shipped inside tentacle to turn on: `{ "tentacle": true }`.',
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
    details:
      "The built-in skills are `tentacle`, `tentacle-a2a` and `tentacle-workflows`; each is off in every new session unless set `true` here. `/skills` switches one for the session only (after a daemon restart it is off again), and `/<name>` loads one once. A skill of your own with the same name replaces the built-in and is not affected by this key. An unknown name is an error. A profile's map merges per name over the base's. In a pod (`run`/`attach`) the pod's own config decides. Nothing with `loadSkills` off.",
    example: '{ "tentacle": true }',
  },
  "skills.builtin.*": {
    summary: "Whether this built-in skill starts on.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    example: "true",
  },
  maxIterations: {
    summary: "Max model/tool iterations per turn (-1 = unlimited).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_MAX_ITERATIONS,
    resolved: (c) => c.maxIterations,
    sourceKey: "maxIterations",
    env: "TENTACLE_MAX_ITERATIONS",
    sample: "32",
    details:
      "A positive integer caps the rounds, -1 (the default) sets no limit: the turn ends when the model ends it or you cancel. Each model call and each round of tool calls counts.",
    example: "24",
  },
  subagents: {
    summary: "The `agent_task` sub-agent tool: whether, how many, how far.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "subagents.enabled": {
    summary: "Whether the `agent_task` sub-agent tool is offered.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_SUBAGENTS_ENABLED,
    resolved: (c) => c.subagentsEnabled,
    sourceKey: "subagentsEnabled",
    env: "TENTACLE_SUBAGENTS",
    sample: "off",
    example: "false",
  },
  "subagents.maxIterations": {
    summary: "Step limit for a sub-agent's own loop.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_SUBAGENT_MAX_ITERATIONS,
    resolved: (c) => c.subagentMaxIterations,
    sourceKey: "subagentMaxIterations",
    env: "TENTACLE_SUBAGENT_MAX_ITERATIONS",
    sample: "10",
    details:
      "A positive integer, or -1 for no limit. More generous than the parent's limit on purpose: a delegated investigation usually needs more tool rounds.",
    example: "50",
  },
  "subagents.maxTokens": {
    summary: "Token budget for a sub-agent's whole life.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_SUBAGENT_MAX_TOKENS,
    resolved: (c) => c.subagentMaxTokens,
    sourceKey: "subagentMaxTokens",
    env: "TENTACLE_SUBAGENT_MAX_TOKENS",
    sample: "500000",
    details:
      "A positive integer, or -1 for no limit. Counts every model call's `promptTokens + completionTokens`, cache reads and writes included, summed across the child's continuation passes. When it is reached the child is asked for one final tool-free report (`max_token_budget`) — checked at a round boundary, so it can overshoot by one round plus that report.",
    example: "2000000",
  },
  "subagents.execution": {
    summary:
      "`agent_task` overlap: `parallel` (default; they share one workspace), `read-only`, `sequential`.",
    kind: "leaf",
    type: "enum",
    values: [...EXECUTION_VALUES],
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_SUBAGENT_EXECUTION,
    resolved: (c) => c.subagentExecution,
    sourceKey: "subagentExecution",
    env: "TENTACLE_SUBAGENT_EXECUTION",
    sample: "sequential",
    details:
      "`parallel` (default): sub-agents share the workspace and run at once. `read-only`: only sub-agents that cannot write overlap. `sequential`: one at a time.",
    example: '"read-only"',
  },
  "subagents.maxParallel": {
    summary: "At most this many sub-agents at once — the only limit; match it to your server.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_SUBAGENT_MAX_PARALLEL,
    resolved: (c) => c.subagentMaxParallel,
    sourceKey: "subagentMaxParallel",
    env: "TENTACLE_SUBAGENT_MAX_PARALLEL",
    sample: "2",
    details:
      "tentacle does not ask the model server how many requests it runs at once: set this to what your server handles (e.g. llama.cpp's `-np`). It is the cap for all sub-agents of one round together, whatever their `models` endpoints; nothing is reserved for the agent.",
    example: "4",
  },
  "subagents.twoWay": {
    summary:
      "Background sub-agents may message the agent (`agent_notify`); a message wakes an idle agent.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "pinned",
    default: () => DEFAULT_SUBAGENTS_TWO_WAY,
    resolved: (c) => c.subagentsTwoWay,
    sourceKey: "subagentsTwoWay",
    env: "TENTACLE_SUBAGENTS_TWO_WAY",
    sample: "on",
    details:
      "Off: a child is never offered `agent_notify`, and the agent's `agent_task`/`agent_control` texts say no reply comes back. On: a child launched with `agent_task{background: true}` may send the agent a short text while it runs, and the agent reads it at its next step — or, if the agent is idle, a continuation turn starts (it follows `autoWake`); the agent's `agent_control` text and its `message` result (and a neutral `agent_task` description) say so, a custom `subagents.agentTaskDescription` does not. Bounded: at most 8 messages per child and 3 wakes per session between two user messages, 8 000 characters each; over the wake budget the text still arrives, it just wakes nothing. The reply, if any, is `agent_control{action:\"message\"}`. A text not yet read is lost if the session ends, like an unflushed background exit.",
    example: "true",
  },
  "subagents.agentTaskDescription": {
    summary:
      "Replaces the `agent_task` description (max 4096 bytes; the sub-agent types are appended).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "pinned",
    resolved: (c) => c.agentTaskDescription,
    sourceKey: "agentTaskDescription",
    details:
      "Trimmed, then capped at 4096 bytes. The list of sub-agent types is always appended. Not together with `agentTaskDescriptionFile`.",
    example: '"Delegate a self-contained investigation; it cannot ask you questions."',
  },
  "subagents.agentTaskDescriptionFile": {
    summary:
      "The same description, read once at start from a file (config dir or absolute; not both).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Relative to the config dir, or absolute. Read at start, so an edit needs a restart. Not together with `agentTaskDescription`.",
    example: '"agent-task.md"',
  },
  "subagents.types": {
    summary: "Per sub-agent type settings, keyed by type name.",
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
    details:
      "`subagents.types.<type>` — `general`, `explore`, or an `agents/*.md` name. A type no built-in or `agents/*.md` defines gets a startup warning. In a profile, types merge by name and a profile's block replaces the base one whole.",
  },
  "subagents.types.*": {
    summary: "One sub-agent type's settings (`general`, `explore`, or an `agents/*.md` name).",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "subagents.types.*.model": {
    summary: "The `models` entry this type runs on (beats the type's `agents/*.md` `model`).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "published",
    details:
      "Must name a `models` entry, or the config is refused. Precedence for a sub-agent's model: the `agent_task` call's `model` (when selectable), this key, the type's `agents/*.md` `model`, then `model`. On `run`/`attach` it applies too: the sub-agent's calls go to this entry, on the laptop. An entry named here is one a pod may ask for. In a pod the pod's own `agents/*.md` `model` is ignored (a local run uses it): there only this key and the call's selectable `model` pick an entry.",
    example: '"fast"',
  },
  "subagents.selectableModels": {
    summary: "`models` entries the agent may pick per `agent_task` call; absent or empty: off.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "published",
    details:
      "Each name must be a `models` entry. When set, `agent_task` takes an optional `model` argument limited to these names, and its description lists them with their `description`; any other name is an error and no sub-agent starts. On `run`/`attach` it applies too, and an entry listed here is one a pod may ask for.",
    example: '["fast", "claude"]',
  },
  harnesses: {
    summary: "Other agent harnesses that can run a sub-agent, keyed by instance name.",
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
    details:
      "Only `claude-code` exists in this version, and it is on by default: when its `command` is on PATH the agent is offered an `agent_task` type `claude` (Claude Code, run headless in its own git worktree holding a snapshot of your tree). Laptop and `daemon` only: a pod (`run`/`attach`) never offers it and ignores this key. No spending cap; each report ends with the run's list-price cost, the 5 h / 7 d plan usage and the `claude --resume` session.",
  },
  "harnesses.*": {
    summary: "One harness instance's settings (`claude-code`, or a remote `a2a` agent).",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "harnesses.*.adapter": {
    summary: "Which adapter the instance runs on; defaults to the instance name.",
    kind: "leaf",
    type: "enum",
    values: ["claude-code", "a2a"],
    scope: "both",
    carried: "no",
    details:
      'Any instance other than `claude-code` must say `"a2a"`: a remote A2A agent, offered as the `agent_task` type `a2a:<name>` (name: lowercase letters, digits and `-`, at most 32). Every task sent to it is asked first through the permission prompt (auto mode answers it; "always" covers that agent for the session); secrets in the text are masked; only the task text leaves, never the session.',
    example: '"a2a"',
  },
  "harnesses.*.card": {
    summary: "An `a2a` agent's card URL (`https:`; `http:` only for localhost).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "The agent card (`/.well-known/agent-card.json`). Its JSON-RPC 1.x interface must be on the card's own origin, the only place the token is ever sent. No user:password in the URL.",
    example: '"https://agents.acme.dev/.well-known/agent-card.json"',
  },
  "harnesses.*.tokenCommand": {
    summary: "A command printing an `a2a` agent's bearer token (never the token itself).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Run the first time the agent is used; its output is held in memory only. There is no field for a literal token. Unset: no token is sent.",
    example: '"op read op://dev/acme/token"',
  },
  "harnesses.*.description": {
    summary:
      "Your description of an `a2a` agent, shown to the model first and listed in the system prompt's environment block.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "At most 500 characters; one line of at most 300 reaches the model (the environment block is the one `systemPromptEnvironment` switches). In `agent_task`'s type list the model also reads the card's own name, description and skills, cut short and marked as remote text.",
    example: '"Reviews Go PRs against our style guide"',
  },
  "harnesses.*.inputFrom": {
    summary: "Who answers an `a2a` agent's questions: `user` (default), `parent` or `both`.",
    kind: "leaf",
    type: "enum",
    values: ["user", "parent", "both"],
    scope: "both",
    carried: "no",
    details:
      "`parent`: the agent that started it, for a background run with `subagents.twoWay` on. `both`: the first answer wins. A reply passes the same send prompt as the task.",
    example: '"both"',
  },
  "harnesses.*.enabled": {
    summary: "Offer this harness's sub-agent type (default on).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    details:
      "Unset means on. Off: the `claude` type is never offered. On: it is offered only when `command` is found on PATH; its version is checked at the first run.",
    example: "false",
  },
  "harnesses.*.command": {
    summary: "The executable to run (unset: `claude`).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    example: '"/opt/homebrew/bin/claude"',
  },
  "harnesses.*.model": {
    summary: "The model when an `agent_task` call names none (unset: `opus`).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Passed to the harness verbatim: for Claude Code an alias (`opus`, `sonnet`, `haiku`, each resolved by Claude Code to the latest) or a full model id. Not a `models` entry. The agent may name another per call with `agent_task`'s `model`.",
    example: '"sonnet"',
  },
  "harnesses.*.idleMinutes": {
    summary:
      "Hang guard: a run with no output for this many minutes is stopped (unset: 15; `a2a`: 30).",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    details: "Paused while the run waits on a question. Not a spending cap.",
    example: "15",
  },
  contextAwareness: {
    summary: "Tell the model how full its context is, once per step of the window.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "contextAwareness.enabled": {
    summary: "Whether the model is told how full its context is.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_AWARENESS,
    resolved: (c) => c.contextAwareness.enabled,
    sourceKey: "contextAwarenessEnabled",
    details:
      "A short line such as `[context: 82k / 128k tokens (64%)]` is appended to the message that crosses each new step. Counted from the provider's reported usage, or estimated when it reports none.",
    example: "false",
  },
  "contextAwareness.stepPercent": {
    summary: "A line per this many percent of the window (1–100).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_STEP_PERCENT,
    resolved: (c) => c.contextAwareness.stepPercent,
    sourceKey: "contextAwarenessStepPercent",
    example: "5",
  },
  context: {
    summary:
      "What the loop does when the context window is nearly full: room-left instructions, then a recovery ladder.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "context.autoCompact": {
    summary:
      "The recovery ladder's compaction step: compact and retry once instead of failing the turn.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_AUTO_COMPACT,
    resolved: (c) => c.context.autoCompact,
    sourceKey: "contextAutoCompact",
    details:
      "When the request no longer fits the window, the loop first prunes (only if `contextPrune.enabled`), then compacts the history and retries the round ONCE; the compaction is a context epoch, saved like a `/compact`. Off: the round is not sent and the turn fails with a notice saying so.",
    example: "false",
  },
  contextReset: {
    summary: "The model may renew its own context with the `context_reset` tool.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "contextReset.enabled": {
    summary: "The model's `context_reset` tool renews its own context, asked like any other tool.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_RESET_ENABLED,
    resolved: (c) => c.contextReset.enabled,
    sourceKey: "contextResetEnabled",
    env: "TENTACLE_CONTEXT_RESET",
    sample: "off",
    details:
      "Asked like any other tool: the history is replaced by the system prompt (re-read from disk) and a restart prompt the model writes.",
    example: "false",
  },
  "contextReset.maxPerMessage": {
    summary: "Resets allowed per user message (-1 = unlimited).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_RESET_MAX_PER_MESSAGE,
    resolved: (c) => c.contextReset.maxPerMessage,
    sourceKey: "contextResetMaxPerMessage",
    env: "TENTACLE_CONTEXT_RESET_MAX",
    sample: "2",
    example: "-1",
  },
  contextPrune: {
    summary:
      "Smart compaction: prune what later rounds superseded from the model's copy, before any summarising compaction.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "contextPrune.enabled": {
    summary: "Whether the model's copy of the history is pruned in batches.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_PRUNE_ENABLED,
    resolved: (c) => c.contextPrune.enabled,
    sourceKey: "contextPruneEnabled",
    details:
      "Old file reads a later read or edit superseded, write/edit payloads already on disk (except the last two on a file still being worked on), long shell output, spill previews and duplicates are replaced by a short `⟪pruned by tentacle: …⟫` stub saying how to get them back. Conversation text and the last `keepRecentRounds` rounds are never touched; the stored history and the session log never change. The window is `model.contextWindow`.",
    example: "true",
  },
  "contextPrune.pruneAtPercent": {
    summary: "A batch starts once the request reaches this percent of the window (1–100).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_PRUNE_AT_PERCENT,
    resolved: (c) => c.contextPrune.pruneAtPercent,
    sourceKey: "contextPruneAtPercent",
    example: "70",
  },
  "contextPrune.minGainPercent": {
    summary: "…and only if it saves at least this percent of the window (1–100).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_PRUNE_MIN_GAIN_PERCENT,
    resolved: (c) => c.contextPrune.minGainPercent,
    sourceKey: "contextPruneMinGainPercent",
    details:
      "A batch re-sends the request from the first pruned message uncached once; few large batches pay that back, many small ones would not.",
    example: "20",
  },
  "contextPrune.keepRecentRounds": {
    summary: "The last this-many assistant rounds are never pruned.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_PRUNE_KEEP_RECENT_ROUNDS,
    resolved: (c) => c.contextPrune.keepRecentRounds,
    sourceKey: "contextPruneKeepRecentRounds",
    example: "10",
  },
  "contextPrune.pruneOutputChars": {
    summary: "A shell output longer than this keeps only its head and tail once pruned.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_CONTEXT_PRUNE_OUTPUT_CHARS,
    resolved: (c) => c.contextPrune.pruneOutputChars,
    sourceKey: "contextPruneOutputChars",
    example: "4000",
  },
  sessionHop: {
    summary: "The agent may PROPOSE moving this session to another target.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "sessionHop.tool": {
    summary:
      "Offer the agent `move_session` (OFF by default): it may propose moving this session to another target.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_SESSION_HOP_TOOL,
    resolved: (c) => c.sessionHop.tool,
    sourceKey: "sessionHopTool",
    env: "TENTACLE_SESSION_HOP_TOOL",
    sample: "on",
    details:
      "OFF unless you turn it on: with it off the only way to move is a `/move` you type. It only PROPOSES — the tool has no daemon-side effect, and nothing moves until the laptop's own prompt is answered (asked when the turn ends, never remembered). With `autoAccept` on, a model-proposed move is answered like any other tool, logged allow-once — EXCEPT a move toward local proposed from a pod or container, which always asks. Offered only where a hop exists — the local worker and a pod daemon — and never to a sub-agent.",
    example: "true",
  },
  workloadShell: {
    summary: "The agent may open a stateful `sh` on another workload (`workload_shell`).",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "workloadShell.tool": {
    summary:
      "Offer the agent `workload_shell`: a stateful, non-interactive `sh` on a pod or container.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_WORKLOAD_SHELL_TOOL,
    resolved: (c) => c.workloadShell.tool,
    sourceKey: "workloadShellTool",
    env: "TENTACLE_WORKLOAD_SHELL_TOOL",
    sample: "on",
    details:
      "It dials with YOUR kubeconfig / docker endpoint and runs commands on another workload, so it is OFF unless you turn it on. You are still asked before the first command on each target (and with `always` for the rest of the session). Offered only where tentacle runs on your own host — the local worker and `daemon` — never to a pod daemon, which already has its own shell inside its workload.",
    example: "true",
  },
  previews: {
    summary: "Container previews: the agent shows a container's web port to your paired devices.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "previews.enabled": {
    summary: "Offer the agent `container_preview` on `daemon`.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_PREVIEWS_ENABLED,
    resolved: (c) => c.previews.enabled,
    sourceKey: "previewsEnabled",
    details:
      "A running Docker or Podman container on the `daemon` host whose web port is published on loopback (`-p 127.0.0.1:<host>:<port>`) can be opened by your paired devices, over their own encrypted link: no public URL. You approve every one (never «always», never auto-accept); the prompt shows what the engine reports. Host-network, privileged and engine-socket containers and remote engines are refused. Only `daemon` offers it — never the local worker, never a pod daemon. OFF until you turn it on.",
    example: "true",
  },
  "previews.links": {
    summary: "Offer the agent `container_share`: a container port on the internet.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_PREVIEWS_LINKS,
    resolved: (c) => c.previews.links,
    sourceKey: "previewsLinks",
    details:
      "Needs `previews.enabled`. A container's web port on the `daemon` host can be put at `https://<id>.<apps.domain>/` through a tunnel `daemon` dials out (no port opens on your side). You approve every one and choose who may open it: whoever has a secret link (default), or anyone with the address (public). Never «always», never auto-accept. Stricter than a device preview: host namespaces, powerful added capabilities, devices and unconfined containers are refused. TLS ends at the apps host. It lasts while the session is open. Only `daemon` offers it. OFF until you turn it on.",
    example: "true",
  },
  apps: {
    summary: "Session apps: the agent publishes a presented page as a public web page.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  desktop: {
    summary: "Your desktop, read only: the agent lists windows, screenshots one, reads its tree.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "desktop.neverCapture": {
    summary: "Apps the agent never lists or screenshots; ADDS to the password-manager defaults.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    // The full list is 13 names (too long for one printed line): the table says
    // "the password-manager defaults", the details name them.
    default: () => [...DEFAULT_NEVER_CAPTURE],
    defaultText: "the password-manager defaults (see details)",
    resolved: (c) => c.desktop.neverCapture,
    sourceKey: "desktopNeverCapture",
    details:
      "The read-only desktop tools (`desktop_windows`, `desktop_shot`, `desktop_tree`, docs/feat/desktop-control.md) never list or capture these apps, case-insensitively. A starting list of password managers and credential prompts is ALWAYS in force: your entries are added to it and can never remove one, and `[]` keeps them. Read by THIS host (the local worker, `daemon`); never carried to a pod.",
    example: '["Signal", "Messages"]',
  },
  "desktop.liveVideo": {
    summary: "EXPERIMENTAL: live video of the leased window on a paired phone.",
    kind: "leaf",
    type: "boolean | object",
    scope: "both",
    carried: "no",
    default: () => false,
    resolved: (c) => c.desktop.liveVideo,
    sourceKey: "desktopLiveVideo",
    details:
      "While the agent holds a control lease on a window, a paired phone may watch that window live (docs/feat/live-lv1c.md). The stream lives only inside the lease, on its window: it stops when the lease ends and pauses while the window is hidden. Needs the desktop helper's media sidecar (a local `bun run desktop:build` with Go). Read by `daemon` only; never carried to a pod. OFF until you turn it on. `true` leaves the phone's every-2-s playback report OFF: the daemon still logs one summary of each stream when it ends (duration, frames, bytes and why). `{ \"diagnostics\": true }` adds the periodic report — a verbose line every 2 s — for chasing a blank or stuttering picture.",
    example: '{"diagnostics": true}',
  },
  "desktop.liveVideo.diagnostics": {
    summary: "The phone's every-2-s playback report, inside live video (OFF by default).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    resolved: (c) => c.desktop.liveVideoDiagnostics,
    sourceKey: "desktopLiveVideoDiagnostics",
    details:
      "Only meaningful inside `desktop.liveVideo` (owner 2026-12-17). OFF: the daemon still logs ONE summary of each live stream when it ends — its duration, frames decoded/dropped, bytes received and why it ended — and nothing every 2 s. ON: the Mac announces the switch at each start and the phone adds a playback line every 2 s, for chasing a blank or stuttering picture. Read by `daemon` only; never carried to a pod.",
    example: "true",
  },
  "desktop.phoneView": {
    summary:
      "Let a paired phone watch a Mac window live without the model (view only, OFF by default).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    resolved: (c) => c.desktop.phoneView,
    sourceKey: "desktopPhoneView",
    details:
      "Only meaningful with `desktop.liveVideo` (docs/feat/desktop-live-view-manual.md). ON: every phone paired with this daemon may list this Mac's windows by name and open a VIEW-ONLY live view of one, with no model turn — it can never type, click or act. `neverCapture` windows are never listed nor streamed. The Mac always shows who watches (the menu-bar capsule and menu), and ⌃⌥⎋ closes it; a view lasts 30 min (+30 per tap, at most 4 h ahead) and ends when the phone disconnects. Read by `daemon` only; never carried to a pod.",
    example: "true",
  },
  "desktop.autoAllowApps": {
    summary: "With auto-accept on, ask about no app at all: fully autonomous (OFF by default).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    resolved: (c) => c.desktop.autoAllowApps,
    sourceKey: "desktopAutoAllowApps",
    details:
      "A SECURITY switch (docs/feat/desktop-whole-pc.md). OFF: with auto-accept on, tentacle asks one question per app (`Allow for this session`). ON: with auto-accept on, ordinary apps, the whole screen and reading the clipboard are not asked about at all, in turns YOU started (here or from your paired phone), never in a wake, a schedule, a sub-agent, an external caller's or a browser guest's turn. Still asked every time: terminals and editors, password fields, the risky actions after a web read. Still asked once per app: a site installed as an app. Still refused: password managers, `neverCapture`, windows nobody can name. Touching the keyboard or the trackpad still pauses it; ⌃⌥⎋ or Stop ends it, and that session then asks again until auto-accept is switched off and on. The terminal says `no app questions` while it applies. Read at start, and ONLY from your own config file: a config inside the project, or one a folder's `.env` chose, is ignored for this key, with a notice. No variable sets it; never carried to a pod.",
    example: "true",
  },
  "apps.enabled": {
    summary: "Offer the agent `app_publish` / `app_unpublish`.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_APPS_ENABLED,
    resolved: (c) => c.apps.enabled,
    sourceKey: "appsEnabled",
    details:
      "An HTML page the agent already showed you (`present`) can be published at `https://<id>.<apps.domain>/`: anyone with the link can open it while the session is open. You approve every publish and every update (never «always», never auto-accept). Offered only where tentacle runs on your own host — the local worker and `daemon` — never to a pod daemon. OFF until you turn it on.",
    example: "true",
  },
  "apps.domain": {
    summary: "The apps host's domain.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_APPS_DOMAIN,
    resolved: (c) => c.apps.domain,
    sourceKey: "appsDomain",
    details:
      "A bare hostname. Requests are signed for it: change it only with no live apps (the old host's apps could no longer be renewed).",
    example: '"apps.example.so"',
  },
  schedules: {
    summary: "This host's limits on the agent's scheduled wakes (`schedule_create`).",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "schedules.maxJobs": {
    summary: "Live scheduled wakes per session (1–100).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_SCHEDULES_MAX_JOBS,
    resolved: (c) => c.schedules.maxJobs,
    sourceKey: "schedulesMaxJobs",
    example: "5",
  },
  "schedules.minIntervalMinutes": {
    summary: "The shortest recurring interval, in minutes (1–1440).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_SCHEDULES_MIN_INTERVAL_MINUTES,
    resolved: (c) => c.schedules.minIntervalMinutes,
    sourceKey: "schedulesMinIntervalMinutes",
    example: "15",
  },
  "schedules.expiryDays": {
    summary: "A recurring wake's life, and its longest interval, in days (1–30).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_SCHEDULES_EXPIRY_DAYS,
    resolved: (c) => c.schedules.expiryDays,
    sourceKey: "schedulesExpiryDays",
    example: "3",
  },
  "schedules.maxAheadDays": {
    summary: "How far ahead a one-shot wake may point, in days (1–30).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_SCHEDULES_MAX_AHEAD_DAYS,
    resolved: (c) => c.schedules.maxAheadDays,
    sourceKey: "schedulesMaxAheadDays",
    example: "2",
  },
  "schedules.promptMaxChars": {
    summary: "The longest prompt a scheduled wake may carry (1–20000).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_SCHEDULES_PROMPT_MAX_CHARS,
    resolved: (c) => c.schedules.promptMaxChars,
    sourceKey: "schedulesPromptMaxChars",
    example: "500",
  },
  autoWake: {
    summary: "Start a continuation turn when a background job exits while idle.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_AUTO_WAKE,
    resolved: (c) => c.autoWake,
    sourceKey: "autoWake",
    env: "TENTACLE_AUTO_WAKE",
    sample: "off",
    details:
      "Read by the LAPTOP (the TUI, and a detached run's relay), never carried: a pod has no view of your background jobs.",
    example: "false",
  },
  engine: {
    summary:
      "Default engine of `run`/`attach`: kubernetes, docker or podman; `--engine` wins, unknown refused.",
    kind: "leaf",
    type: "enum",
    values: [...ENGINE_VALUES],
    scope: "both",
    carried: "no",
    default: () => "kubernetes",
    env: "TENTACLE_ENGINE",
    sample: "docker",
    flag: "--engine",
    details:
      "Not resolved into the config: the CLI layers `--engine` › `TENTACLE_ENGINE` › profile › this file › kubernetes, and refuses an unknown value instead of falling through.",
    example: '"docker"',
  },
  network: {
    summary:
      "Network of `run`'s container: a name, or `none` for air-gapped runs; `--network` wins.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    env: "TENTACLE_NETWORK",
    sample: "none",
    flag: "--network",
    details:
      "Not resolved into the config: the CLI layers `--network` › `TENTACLE_NETWORK` › profile › this file › the engine's own default (no `NetworkMode` at all). The SHAPE is checked here (a name, `none`, `bridge`, `host`, `container:<id>`); whether the network EXISTS is the engine's. Refused on `--engine kubernetes` (a pod's network is the cluster's); `run` only — `attach` never creates.",
    example: '"none"',
  },
  rm: {
    summary: "Whether `run` removes its pod/container when the run ends.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    flag: "--rm",
    details:
      "Off by default: the workload is KEPT and the re-attach command printed. `--rm` (or `--rm=true`) deletes it at the end, `--rm=false` overrides a configured `true`.",
    example: "true",
  },
  detach: {
    summary: "`run --detach`: what the relay holding the run may do.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "detach.keepAwake": {
    summary: "Hold a macOS sleep assertion while a turn of a detached run runs.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => true,
    details: "macOS only (caffeinate-like). Closing the lid still sleeps the machine. Unset: on.",
    example: "false",
  },
  tui: {
    summary: "The TUI's own display settings.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "tui.theme": {
    summary:
      "The palette: `auto` probes the terminal, `dark`/`light` force one; never carried to a pod.",
    kind: "leaf",
    type: "enum",
    values: [...THEME_VALUES],
    scope: "both",
    carried: "no",
    default: () => "auto",
    details:
      "`auto` reads the terminal's background before the first frame and picks a light or dark palette; the others skip that query (useful on a slow link, or when the guess is wrong). A display setting of this laptop — never carried to a pod.",
    example: '"dark"',
  },
  "tui.chartGlyphs": {
    summary:
      "A chart's plot glyphs: `braille` (2×4 dots per cell) or `blocks` for a font with no braille.",
    kind: "leaf",
    type: "enum",
    values: [...CHART_GLYPH_VALUES],
    scope: "both",
    carried: "no",
    default: () => "braille",
    details:
      "A terminal cannot report that its font lacks the braille patterns, so a chart would draw as boxes; `blocks` uses the quadrant blocks instead (2×2 dots per cell, less detail but present in most fonts). A display setting of this laptop — never carried to a pod.",
    example: '"blocks"',
  },
  "tui.tokenRate": {
    summary:
      "Tokens per second: `live` in the spinner row, `summary` under the last reply, `both`, or `off`.",
    kind: "leaf",
    type: "enum",
    values: [...TOKEN_RATE_VALUES],
    scope: "both",
    carried: "no",
    default: () => DEFAULT_TOKEN_RATE,
    details:
      "On by default (`both`). Measured in the TUI from the stream it already receives; nothing is sent or stored. While a reply streams the figure is an estimate (`~`, characters ÷ 4 over the last 3 s) and is replaced by the real one (the provider's token count ÷ generation time) when the round ends. Time before the first token and tool runs are not counted; reasoning tokens are. Over `connect` or a pod the batching of the stream is inside the figure. The main conversation only (a sub-agent's rate is not shown). `off` paints and computes nothing. A display setting of this laptop — never carried to a pod.",
    example: '"both"',
  },
  beta: {
    summary: "Opt-in display features still being tried; off unless set.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "beta.compactShell": {
    summary:
      "No effect on the TUI any more: a `shell` row has one shape (the phone still honours it).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    details:
      "Retired in the TUI (docs/fix/tui-shell-row-collapsed): every `shell` row now shows its command — with `exit=N` when N is not 0 — and its output only with ctrl+o, so this key changes nothing there. The phone's own switch (`apps/mobile`) still reads it. The key stays accepted so a config that sets it keeps loading. A display setting of this laptop — never carried to a pod. An older tentacle rejects a config file that has a `beta` section.",
    example: "true",
  },
  sessions: {
    summary: "The laptop's session logs: what they keep of a history that was replaced.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "sessions.keepSuperseded": {
    summary: "Keep the history a compaction or a `context_reset` replaced in the session file.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    details:
      "Unset: off — a compaction or a `context_reset` rewrites `<uid>.jsonl`, so the history it replaced is not kept (`--resume` shows the current context either way). On, the replaced segments stay in the file. A LAPTOP-ONLY setting: never carried to a pod.",
    example: "true",
  },
  browser: {
    summary: "The browser plugin (the Chrome extension's `browser_*` tools): its own settings.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "browser.neverCaptureOrigins": {
    summary:
      "Sites (hosts) the browser tools never read, photograph or drive; ADDS to the vault list.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    default: () => [],
    defaultText: "none of yours (the password-vault sites are always in, see details)",
    resolved: (c) => c.browser.neverCaptureOrigins,
    sourceKey: "browserNeverCaptureOrigins",
    details:
      "The browser plugin only (docs/feat/browser-asks-simplify.md R2-4): the SITES (`host`, `*.host`, each with an optional `:port`) the `browser_*` tools never read, photograph or drive. A list of password-manager vaults is ALWAYS in force (Google, Bitwarden, 1Password, Proton Pass, LastPass, Dashlane, Keeper): your entries are added to it and can never remove one, and `[]` keeps it. The desktop tools know no sites: a vault open in a browser window is an ordinary window for them; keep a password manager's app out with `desktop.neverCapture`. An entry that is not a site (`https://x/vault`, `*.com`, `*`) is a config error naming it. `desktop.neverCaptureOrigins` is deprecated and ignored: move your entries here. Settable per profile; read by THIS host (the local worker, `daemon`) at start; never carried to a pod.",
    example: '["bank.example", "*.notes.example"]',
  },
  voice: {
    summary: "Voice dictation in the local TUI on the Mac: speak instead of typing.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "voice.enabled": {
    summary:
      "Whether the terminal's voice features (Ctrl+R dictation; conversation mode later) are on. Off by default.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    details:
      'Off by default: set `voice: { "enabled": true }` to turn it on, and the key (Ctrl+R unless rebound) dictates. While off the key shows a one-line notice and the helper is never spawned (no mic is opened). A local input device of this Mac — never carried to a pod.',
    example: "true",
  },
  "voice.key": {
    summary: "The key that starts and finishes a dictation.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    default: () => "ctrl+r",
    details:
      "`ctrl+<letter>`, and it must be free in the TUI. Ctrl+R starts a dictation; while it is running the same key (or Enter) finishes it and Esc throws it away. Enter never sends.",
    example: '"ctrl+r"',
  },
  "voice.language": {
    summary: "The spoken language.",
    kind: "leaf",
    type: "enum",
    values: ["auto", "it", "en"],
    scope: "both",
    carried: "no",
    default: () => "auto",
    details:
      "For dictation and for the conversation mode. Apple's recogniser works in one language at a time and detects nothing: `auto` is the Mac's own language (English when that is neither Italian nor English), `it`/`en` force one. Set it when you speak another language than the Mac's.",
    example: '"it"',
  },
  "voice.engine": {
    summary: "Which on-device recogniser transcribes the dictation.",
    kind: "leaf",
    type: "enum",
    values: ["apple", "parakeet"],
    scope: "both",
    carried: "no",
    default: () => "apple",
    details:
      "`apple` is macOS's built-in on-device recogniser: nothing to download, and on the V0 set it measured WER 0.082 / 79 ms p50. A language other than the Mac's own installs a small Apple asset on first use (8 s measured). `parakeet` needs a one-time `tentacle voice setup` (≈ 0.6 GB) and measured WER 0.027 / 50 ms. Speech never leaves the Mac either way.",
    example: '"parakeet"',
  },
  "voice.autoStop": {
    summary: "Finish the dictation on a pause instead of on the key.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => false,
    details:
      "Off by default: you end the dictation with the key, so a pause after a comma can never cut it off. On, a pause of `voice.autoStopSilenceMs` ends it. Either way a hard stop at `voice.maxSeconds` ends a forgotten dictation and its text IS inserted.",
    example: "true",
  },
  "voice.autoStopSilenceMs": {
    summary: "The pause that ends a dictation when `voice.autoStop` is on.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => 500,
    details:
      "Milliseconds, minimum 300 (a shorter floor sits inside the measured comma pauses, 96–224 ms on the V0 set, and truncates dictated text). 500 ms leaves margin over the longest comma pause measured.",
    example: "800",
  },
  "voice.maxSeconds": {
    summary: "The hard cap on one dictation.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => 300,
    details:
      "Seconds, minimum 10. Reached, the dictation finishes and its text is inserted with a notice — never dropped. 5 minutes of 16 kHz mono audio is about 19 MB.",
    example: "120",
  },
  "voice.input": {
    summary: "Which microphone the dictation captures from.",
    kind: "leaf",
    type: "enum",
    values: ["default", "builtin"],
    scope: "both",
    carried: "no",
    default: () => "default",
    details:
      "`default` follows the macOS input setting; `builtin` forces the built-in mic. With an AirPods mic the call profile (HFP) is negotiated, so other audio drops to call quality while dictating — `builtin` avoids that.",
    example: '"builtin"',
  },
  "voice.voiceProcessing": {
    summary:
      "Apple's voice processing (echo cancellation, noise suppression, gain) on the capture.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => true,
    details:
      "On by default: it suppresses steady background noise (≈ 74 dB of AEC measured in V0). Off exists for measurement; it is not a quality improvement for normal use.",
    example: "false",
  },
  "voice.modelsDir": {
    summary: "Where the Parakeet models live.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Default `<configDir>/voice/models`. `tentacle voice setup` downloads there; the helper loads from there and nowhere else (it never downloads at run time).",
    example: '"~/models/voice"',
  },
  "voice.helperPath": {
    summary: "The voice helper binary, when it is not next to `tentacle`.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "Searched first. Otherwise the TUI looks next to the running `tentacle` binary, then in `<configDir>/voice/bin/`. Not found: a notice naming the build command, never a silent no-op.",
    example: '"/usr/local/bin/tentacle-voice"',
  },
  "voice.reasoningOff": {
    summary: "Conversation mode: spoken turns run with the model's reasoning off.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => true,
    details:
      "On by default: a turn you speak (or steer by voice) carries `voice: { reasoning: off }`, so the model answers without a thinking phase and the reply starts sooner. Off keeps the model's own reasoning. Per turn, never a session setting.",
    example: "false",
  },
  "voice.conversationKey": {
    summary: "A direct toggle key for the conversation mode.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "`ctrl+<letter>`. Ctrl+R twice (within 400 ms) and `/voice` always work; this key is for terminals that coalesce two quick presses into one. Absent: no extra key.",
    example: '"ctrl+g"',
  },
  "voice.tts": {
    summary: "Conversation mode: how replies are spoken.",
    kind: "leaf",
    type: "enum",
    values: ["system", "off"],
    scope: "both",
    carried: "no",
    default: () => "system",
    details:
      "`system` speaks with the macOS voice. `off` keeps the hands-free input (speech is still sent by itself) and never speaks.",
    example: '"off"',
  },
  "voice.ttsVoice": {
    summary: "The system voice that speaks replies.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    details:
      "An AVSpeechSynthesisVoice identifier, e.g. `com.apple.voice.compact.it-IT.Alice`. Used when its language matches the reply's; otherwise (or when it is not installed, with one notice) the language's default voice speaks.",
    example: '"com.apple.voice.compact.it-IT.Alice"',
  },
  "voice.ttsRate": {
    summary: "The speaking rate, as a multiplier of the system default.",
    kind: "leaf",
    type: "number",
    scope: "both",
    carried: "no",
    default: () => 1,
    details: "0.5 to 2.0. 1.0 is the system default rate.",
    example: "1.2",
  },
  "voice.bargeIn": {
    summary: "Conversation mode: talking over the reply stops it and steers.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => true,
    details:
      "Needs a headset route (full duplex): on the Mac's speakers the mic is closed while it speaks, so Esc stops speech there. A barge-in stops the speech and steers the running turn; it never cancels it. Off: the mic is gated while speaking.",
    example: "false",
  },
  "voice.bargeInThreshold": {
    summary: "The level (dBFS) that counts as talking over the reply.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details:
      "−70 to −20; higher is less sensitive. Absent: the helper's own floor for the audio route (−48 / −55 dBFS).",
    example: "-45",
  },
  "voice.earcon": {
    summary: "A short tone when the conversation mode has heard you.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    default: () => true,
    details: "Played when your sentence ends, so you know it was taken. Off: silent.",
    example: "false",
  },
  "voice.conversationIdleMinutes": {
    summary: "Minutes of silence before the conversation mode turns itself off.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => 10,
    details: "1 to 120. The mic is released and a notice says why.",
    example: "30",
  },
  "voice.conversationSilenceMs": {
    summary: "The silence that ends your turn in the conversation mode.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => 1500,
    details:
      "Milliseconds, 300 to 10000. Silence is the only end-of-turn signal on the Mac: a pause longer than this, even in the middle of a sentence, sends what you said so far, and the rest follows as a second message. Lower is quicker to answer, higher lets you stop and think. The default keeps pauses of 1.2 s whole.",
    example: "2000",
  },
  relay: {
    summary: "The mobile relay a daemon with paired devices dials out to.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "relay.enabled": {
    summary: "Whether `daemon` dials the mobile relay at all.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    // `daemon` applies the default (`relayChoice`), not `resolveConfig`, which
    // passes the section through untouched (T2b's shape, as `engine`/`rm`).
    defaultText: "`true`",
    details:
      "On, a daemon with at least one paired device (or an open pairing window) dials OUT to the relay, so a phone reaches this computer from anywhere with no open port; a user who never pairs never contacts it. `daemon --relay <url>` turns it on and names the relay, `daemon --no-relay` turns it off, both beating this key. A LAPTOP-ONLY setting: never carried to a pod (a pod daemon has no device route and never dials).",
    example: "false",
  },
  "relay.url": {
    summary: "Which relay `daemon` dials.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    defaultText: "`wss://relay.tentacle.so`",
    details:
      "`wss://`, or `ws://` to a loopback host only (dev and tests) — the daemon's relay secret travels on the socket, so anything else refuses to start with the reason. The hosted relay is the default: a self-hosted one (`apps/relay`) is named here or with `daemon --relay <url>`.",
    example: '"wss://relay.example"',
  },
  push: {
    summary: "Push notifications for the paired phones, through the mobile relay.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "push.enabled": {
    summary: "Whether this daemon pushes notifications to its paired phones.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    // `daemon` applies the default, as it does the relay's (`relayChoice`).
    defaultText: "`true`",
    details:
      "On, a daemon with paired phones notifies them through the mobile relay: a permission request nobody answers within `push.graceSeconds` (Time Sensitive), and a turn that ends while no client is attached. The content is sealed end-to-end to each phone, so Apple and the relay carry an opaque blob. Off, no registration is accepted and `device/push_register` answers `off`. It needs the relay: `--no-relay` / `relay.enabled: false` mean no push either (`relay-off`). A LAPTOP-ONLY setting: never carried to a pod.",
    example: "false",
  },
  "push.graceSeconds": {
    summary: "How long an unanswered permission request waits before a phone is pushed.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    defaultText: "`30`",
    details:
      "0 pushes at once; the maximum is 3600 (one hour). At the desk you answer and the phone stays silent: the timer is cancelled the moment the ask settles. Expressed as whole seconds; `daemon --push-grace <seconds>` beats this key. Read by the pure rules module, so it is table-tested (`docs/feat/mobile-push.md` Design 1).",
    example: "60",
  },
  liveActivity: {
    summary: "Whether this daemon shows a live activity for a running turn on a paired phone.",
    kind: "section",
    type: "object",
    scope: "both",
    carried: "no",
    details:
      'A lock-screen / Dynamic Island banner for a turn your phone is NOT currently showing: the project, the current tool and a running timer, an approval waiting with Approve / Deny, and "done" for a few minutes after. The content is sealed end-to-end to each phone, so Apple and the relay carry only opaque bytes. LAPTOP-ONLY, and it needs the relay. Absent, both keys take their defaults.',
    example: '{ "startAfterSeconds": 30 }',
  },
  "liveActivity.enabled": {
    summary: "Whether a daemon starts a live activity at all.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    defaultText: "`true`",
    details:
      "Off, `device/live_activity_register` answers `off` and no activity is ever started — the person's own switch on the phone is a second, independent control (Settings on the device). It needs the relay: `--no-relay` / `relay.enabled: false` answer `relay-off`, and a relay deployed without Live Activity support answers `relay-no-la`. A LAPTOP-ONLY setting: never carried to a pod.",
    example: "false",
  },
  "liveActivity.startAfterSeconds": {
    summary: "How long a turn must run before a phone that is not watching it gets an activity.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    defaultText: "`20`",
    details:
      "0 starts one at once; the maximum is 3600 (one hour). The threshold is what keeps short Q&A from lighting a phone at your desk; a permission request starts one immediately whatever this says, because an approval waiting is the one thing worth a lock-screen light. A device already attached to the session is never started for. Read by the pure rules module, so it is table-tested (`docs/feat/mobile-live-activity.md` Design 3).",
    example: "30",
  },
  mount: {
    summary: "What a docker/podman run hides from the container's workspace mount.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "mount.hide": {
    summary: "The paths to hide — this list REPLACES the default one.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    details:
      "Directories or files, `~/…` or absolute (on Windows also `~\\…`, `C:\\…`, `C:/…` or a UNC `\\\\server\\share`; a config path is per host, never carried to a container or pod). The default list is `~/.ssh`, `~/.aws`, `~/.kube`, `~/.config/gcloud`, `~/.docker/config.json`, `~/.netrc`. Tentacle's config dir and the `apiKeyCommand` key file are always hidden whatever this says.",
    example: '["~/.ssh", "~/.aws"]',
  },
  "mount.hideExtra": {
    summary: "Extra paths to hide, ADDED to the default list.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    details: "Same path rules as `mount.hide`; use this to keep the defaults and hide more.",
    example: '["~/.pgpass"]',
  },
  mcpServers: {
    summary: "MCP servers to connect to, keyed by name; their tools join the agent.",
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
    details:
      'A server with `command` is spawned over stdio; one with `type: "http"` is reached at its `url`. Omitted, `type` is inferred: `http` for a `url` without a `command`, else `stdio`. Its tools are named `mcp__<name>__<tool>`.',
  },
  "mcpServers.*": {
    summary: "One MCP server: a stdio command, or an HTTP endpoint.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "mcpServers.*.type": {
    summary: "How the server is reached: `stdio` (spawned) or `http` (Streamable HTTP).",
    kind: "leaf",
    type: "enum",
    values: ["stdio", "http"],
    scope: "both",
    carried: "no",
    details:
      "Optional and inferred when omitted: `http` for an object with `url` and no `command`, else `stdio` — so an existing config keeps working.",
    example: '"http"',
  },
  "mcpServers.*.command": {
    summary: "The executable to spawn (a stdio server).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    example: '"npx"',
  },
  "mcpServers.*.args": {
    summary: "Arguments passed to `command`.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    secret: "values",
    details: "Never printed by `tentacle config`: a token is often passed as an argument.",
    example: '["-y", "@modelcontextprotocol/server-filesystem", "."]',
  },
  "mcpServers.*.env": {
    summary: "Extra environment variables for the server process.",
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
  },
  "mcpServers.*.env.*": {
    summary: "One variable of the server's environment.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    secret: true,
    details: "A server's env often carries a token. Never printed.",
    example: '"***"',
  },
  "mcpServers.*.cwd": {
    summary: "Working directory for the server process.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    example: '"."',
  },
  "mcpServers.*.readOnlyTools": {
    summary:
      "Which of its tools count as reads: `hint` (default: those it marks `readOnlyHint`), `none`, or a list.",
    kind: "leaf",
    type: "enum | array",
    values: ["hint", "none"],
    scope: "both",
    carried: "no",
    details:
      '`"hint"` (default) trusts the server\'s own `readOnlyHint`; `"none"` treats every tool of this server as a write; or give an array of the server\'s bare tool names that are reads, e.g. `["read_file", "list_dir"]`.',
    example: '"none"',
  },
  "mcpServers.*.startupTimeoutMs": {
    summary: "Time budget in ms for each startup step of this server (default 10000).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    details:
      "Applies to each startup step (`initialize`, then `tools/list`), not to the total. Raise it for a slow server, e.g. an `npx`-installed one on a cold cache. Other servers connect in parallel and are not delayed.",
    example: "30000",
  },
  "mcpServers.*.url": {
    summary: "The server's MCP endpoint (an http server).",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    example: '"https://mcp.example.com/mcp"',
  },
  "mcpServers.*.headers": {
    summary: "Extra request headers sent to `url`, e.g. `Authorization`.",
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
  },
  "mcpServers.*.headers.*": {
    summary: "One header sent with the server's requests.",
    kind: "leaf",
    type: "string",
    scope: "both",
    carried: "no",
    secret: true,
    details: "A bearer token usually lives here. Never printed.",
    example: '"Bearer <token>"',
  },
  packages: {
    summary: 'Installed packages to switch off: `{ "<name>": false }`.',
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
    details:
      "Every installed package (`<configDir>/packages/<name>`) is on unless its name is mapped to `false`. A profile's `packages` REPLACES the base map.",
  },
  "packages.*": {
    summary: "Whether this installed package is enabled.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    example: "false",
  },
  tools: {
    summary: "Tool-output handling: spilling, retention, redaction, overlap.",
    kind: "section",
    scope: "both",
    carried: "no",
  },
  "tools.maxInlineOutputChars": {
    summary: "Max characters of a tool result kept inline before it is spilled.",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_MAX_INLINE_OUTPUT_CHARS,
    resolved: (c) => c.maxInlineOutputChars,
    sourceKey: "maxInlineOutputChars",
    env: "TENTACLE_MAX_OUTPUT_CHARS",
    sample: "4000",
    details:
      "A larger result is written to a file in the cache dir (`$XDG_CACHE_HOME` or `~/.cache`, then `tentacle/tool-output/`) and the model is told to read it selectively. `0` disables spilling entirely.",
    example: "8000",
  },
  "tools.outputRetentionDays": {
    summary: "Days a spilled tool output is kept (swept when the daemon starts).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "no",
    default: () => DEFAULT_TOOL_OUTPUT_RETENTION_DAYS,
    resolved: (c) => c.toolOutputRetentionDays,
    sourceKey: "toolOutputRetentionDays",
    env: "TENTACLE_TOOL_OUTPUT_RETENTION_DAYS",
    sample: "7",
    details: "`0` or negative: never swept. A spilled file is also deleted with its session.",
    example: "7",
  },
  "tools.redactSecrets": {
    summary: "Mask keys, tokens and credentials in tool output.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_REDACT_SECRETS,
    resolved: (c) => c.redactSecrets,
    sourceKey: "redactSecrets",
    env: "TENTACLE_REDACT_SECRETS",
    sample: "on",
    details:
      "Off by default: masking runs a pattern pass over every tool result, so it is opt-in. Turn it on when tool output may quote a credential.",
    example: "true",
  },
  "tools.dedupOutput": {
    summary: "Collapse runs of identical consecutive output lines.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_DEDUP_OUTPUT,
    resolved: (c) => c.dedupOutput,
    sourceKey: "dedupOutput",
    env: "TENTACLE_DEDUP_OUTPUT",
    sample: "off",
    example: "false",
  },
  "tools.tabulateJson": {
    summary: "Render a JSON array-of-objects result as a compact table.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_TABULATE_JSON,
    resolved: (c) => c.tabulateJson,
    sourceKey: "tabulateJson",
    env: "TENTACLE_TABULATE_JSON",
    sample: "on",
    example: "true",
  },
  "tools.summarizeLargeOutput": {
    summary: "Replace large output with a model-written summary (full text still spilled).",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_SUMMARIZE_LARGE_OUTPUT,
    resolved: (c) => c.summarizeLargeOutput,
    sourceKey: "summarizeLargeOutput",
    env: "TENTACLE_SUMMARIZE_OUTPUT",
    sample: "on",
    details: "The full output is still spilled to a file. Costs one model call per large result.",
    example: "true",
  },
  "tools.execution": {
    summary:
      "Tool calls in a round: `read-only` (default; reads together, writes and `shell` alone), `sequential`, `parallel`.",
    kind: "leaf",
    type: "enum",
    values: [...EXECUTION_VALUES],
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_TOOL_EXECUTION,
    resolved: (c) => c.toolExecution.mode,
    sourceKey: "toolExecution",
    env: "TENTACLE_TOOL_EXECUTION",
    sample: "parallel",
    details:
      "`read-only` (default): reads (`fs_read`, read-only MCP tools) run together, every write and shell call alone. `sequential`: one at a time. `parallel`: any calls on different resources together.",
    example: '"parallel"',
  },
  "tools.maxParallel": {
    summary: "At most this many calls of a round at once (`1` = sequential).",
    kind: "leaf",
    type: "integer",
    scope: "both",
    carried: "workspace",
    default: () => DEFAULT_TOOL_MAX_PARALLEL,
    resolved: (c) => c.toolExecution.maxParallel,
    sourceKey: "toolMaxParallel",
    env: "TENTACLE_TOOL_MAX_PARALLEL",
    sample: "4",
    example: "16",
  },
  "tools.writableDirs": {
    summary: "Where `fs_write`/`fs_edit`/`fs_multi_edit` may write besides the project.",
    kind: "leaf",
    type: "array",
    scope: "both",
    carried: "no",
    default: () => defaultWritableDirs({}),
    // Runtime state (`TMPDIR` is per machine), so the default is stated as
    // text: `defaultWritableDirs({})` above is only what an empty env gives.
    defaultText: "the system temp dir (`$TMPDIR`) and `/tmp`",
    resolved: (c) => c.writableDirs,
    sourceKey: "writableDirs",
    env: "TENTACLE_WRITABLE_DIRS",
    envNote: "`:`-separated; empty = `[]`",
    sample: "~/scratch",
    details:
      "Absolute or `~/…` dirs (on Windows also `~\\…`, `C:\\…`, `C:/…` or a UNC `\\\\server\\share`: a case, separator or trailing-slash variant names the same dir, and a UNC dir is matched by its own spelling; the env var is `:`-separated, so such a path goes in the config file), matched by real path (a symlink out of one stays refused; a dangling or looping symlink, or a FIFO, is refused everywhere). Files are replaced atomically (a `0600` temp file, then the target's permission bits, then rename), so a planted hard link is never written through; like an editor's atomic save this breaks hard links and does not keep owner, group, ACLs or extended attributes. A file you could not write in place (read-only, or another user's) is still refused with `EACCES`. In a directory you cannot create files in, an existing writable file is written in place (no symlink followed, refused if hard-linked); a new file there is refused. Limit, on hosts shared with other users only: another user who controls a directory on the path (e.g. one they made in `/tmp`) can race a swap and make the content land in a new hidden file elsewhere; an existing file there is never written in place. The default is the system temp dir (`$TMPDIR`) and `/tmp`; a list REPLACES it, `[]` means the project only, and `/` and relative entries are ignored (and logged). Matched on the daemon's host, so NOT carried to a pod: there the pod's own temp dirs apply. Each write still asks unless auto-accept is on. The `shell` tool is not confined.",
    example: '["/tmp", "~/scratch"]',
  },
  "tools.enabled": {
    summary: 'Built-in tools to switch off, by group or by name: `{ "visuals": false }`.',
    kind: "section",
    type: "map",
    scope: "both",
    carried: "no",
    details:
      "Groups: `subagents` (agent_task, agent_control, agent_notify, …), `shell` (shell, shell_output, shell_kill), `schedule` (schedule_create, schedule_control), `visuals` (chart, diagram, present), `context_reset`, `move_session`, `workload_shell`, `sensors` (sensor_status, sensor_read: the paired phone's health data, off by default, `serve` only), `desktop` (the `desktop_*` tools: off by default, so `tentacle desktop setup` offers to write `desktop: true` here; the key goes at the top level, or under the active profile only when that profile's own map already names `desktop`) and `browser` (the `browser_*` tools: off by default, needs the Chrome extension linked); or a single tool name (`fs_multi_edit`, `search`, …). A single tool's entry beats its group's. `skill` is always on (switch single skills with `/skills`). `true` only un-hides: it never turns on a feature that is off (`subagents.enabled`, `contextReset.enabled`, `sessionHop.tool`, `workloadShell.tool`). An unknown name is an error. A profile's map merges per key over the base's. Seeds every session created under this config (in a pod, unioned with the pod's own: off wins); `/tools` switches them for the session.",
    example: '{ "visuals": false, "subagents": false }',
  },
  "tools.enabled.*": {
    summary: "Whether this built-in tool or group is offered to the model.",
    kind: "leaf",
    type: "boolean",
    scope: "both",
    carried: "no",
    example: "false",
  },
};

/** The two nodes that exist only in the top-level file. */
const CONTAINER_KEYS: Readonly<Record<string, KeyDoc>> = {
  profiles: {
    summary: "Named profiles: the same settings, merged over the file when selected.",
    kind: "section",
    type: "map",
    scope: "user",
    carried: "no",
    details:
      "Applied with `--profile <name>` on the command that starts the session, or `TENTACLE_PROFILE` (`--profile` wins). A profile holds every setting the file does except `$schema` and `profiles`. Merge rules: `model` per key, but provider/baseURL/apiKey/apiKeyCommand move as one unit; `subagents`, `tools`, `contextAwareness`, `contextReset`, `contextPrune` merge per key; every other setting replaces the base one; `mcpServers` merge by name, where `null` REMOVES a base server for that profile; `models` and `subagents.types` merge by name, a profile's entry replacing the base one whole.",
  },
  "profiles.*": {
    summary: "One named profile's settings.",
    kind: "section",
    scope: "user",
    carried: "no",
    details:
      "`profiles.<name>` — any name works. A `null` MCP server removes the base one for this profile.",
  },
  decision: {
    summary: "The decision guard's endpoint: unset = no guard, auto-accept keeps two states.",
    kind: "section",
    type: "object",
    scope: "user",
    carried: "no",
    details:
      "docs/feat/decision-guard.md. With `decision.url` set, Shift+Tab gains a third state, `auto-accept guarded`: every ask auto-accept would answer by itself is first put to this decision model, which may only let it through or hand it to you as the ordinary ask. It never approves anything that asks today. Down, slow or unsure = you are asked. Top-level only, user scope, never carried to a pod, a pod image or the ACP editor, and NO environment variable sets it: it counts only in your own config file (a config inside the project, or one a folder's `.env` chose, is ignored with a notice, and then no guard runs).",
  },
  "decision.url": {
    summary: "The decision model's choice endpoint (a Jev-shaped `POST`).",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    details:
      "The full URL of a choice call (`{model, state, questions}` → `answers.<id>.probabilities`). Plain `http:` works, with a key, to any host, as for your model providers; off a network you trust, use `https:` or an SSH tunnel (the key and every question cross the network readable, and someone who can alter that traffic can silently turn `guarded` into plain `on`). Redirects are never followed. A `serve` daemon guards its own sessions with the `decision.*` of ITS config. The audit records only `sha256(url)` (12 hex chars). Top-level only, user scope, never carried to a pod, a pod image or the ACP editor, and NO environment variable sets it: it counts only in your own config file (a config inside the project, or one a folder's `.env` chose, is ignored with a notice, and then no guard runs).",
    example: '"https://decide.example/v1/systemone"',
  },
  "decision.apiKey": {
    summary: "A literal key for the decision endpoint (prefer `apiKeyCommand`).",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    secret: true,
    details:
      "Beside `decision.apiKeyCommand` both are refused (no guard). No `${NAME}` substitution.",
    example: '"sk-…"',
  },
  "decision.apiKeyCommand": {
    summary: "A shell command whose trimmed stdout is the decision endpoint's key.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    details:
      "Run at start, never logged or written. A failure or an empty key leaves the guard unavailable (you are asked).",
    example: '"cat ~/.config/tentacle/keys/decide.key"',
  },
  "decision.model": {
    summary: "The model name sent to the decision endpoint.",
    kind: "leaf",
    type: "string",
    scope: "user",
    carried: "no",
    details:
      'Set it: with it unset tentacle sends `"default"`, and many endpoints answer 404 (model not found), so the guard cannot run and you are asked every time (a notice says so once).',
    example: '"guard-1"',
  },
  "decision.timeoutMs": {
    summary: "How long one guard check may take before you are asked instead (default 2000).",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    defaultText: "2000",
    details:
      "A queued check (see `guard.maxConcurrent`) counts its wait. A timeout is a block: the ordinary ask.",
    example: "2000",
  },
  guard: {
    summary: "The decision guard's thresholds.",
    kind: "section",
    type: "object",
    scope: "user",
    carried: "no",
    details:
      "Top-level only, user scope, never carried to a pod, a pod image or the ACP editor, and NO environment variable sets it: it counts only in your own config file (a config inside the project, or one a folder's `.env` chose, is ignored with a notice, and then no guard runs).",
  },
  "guard.allowAt": {
    summary: "p(allow) at or above which the guard lets an action through (0.8–1, default 0.9).",
    kind: "leaf",
    type: "number",
    scope: "user",
    carried: "no",
    defaultText: "0.9",
    details:
      "Below 0.8 or above 1 the key is refused and no guard runs (fail-closed, never plain auto-accept).",
    example: "0.9",
  },
  "guard.maxConcurrent": {
    summary: "At most this many guard checks at once (default 4).",
    kind: "leaf",
    type: "integer",
    scope: "user",
    carried: "no",
    defaultText: "4",
    example: "4",
  },
};

/** Where a slimmer, profile-only difference from the base entry is stated. */
const PROFILE_DETAILS: Readonly<Record<string, string>> = {
  "mcpServers.*":
    "In a profile, an entry set to `null` REMOVES that base server for the profile; otherwise servers merge by name and a replaced server is replaced whole.",
};

/**
 * Every key of the file plus the `profiles.*` mirror, derived so the two can
 * never describe the same setting differently. T1b pins that the mirror is
 * faithful to the base tree.
 */
export const KEY_DOCS: Readonly<Record<string, KeyDoc>> = derive();

function derive(): Readonly<Record<string, KeyDoc>> {
  const out: Record<string, KeyDoc> = {};
  for (const [path, doc] of Object.entries(FILE_KEYS)) {
    out[path] = doc;
  }
  for (const [path, doc] of Object.entries(CONTAINER_KEYS)) {
    out[path] = doc;
  }
  for (const [path, doc] of Object.entries(FILE_KEYS)) {
    // `$schema` is the one top-level-only key: a profile has no business there.
    if (doc.scope === "user") {
      continue;
    }
    const mirrored = `profiles.*.${path}`;
    const extra = PROFILE_DETAILS[path];
    out[mirrored] = {
      ...doc,
      scope: "profile",
      ...(extra !== undefined ? { details: extra } : {}),
    };
  }
  return out;
}

/** The registry's entry for a canonical path (`mcpServers.*.command`). */
export function keyDoc(path: string): KeyDoc | undefined {
  return KEY_DOCS[path];
}

/** Paths whose leaf really is a value (`--all`, the config guide's table). */
export function leafPaths(): readonly string[] {
  return Object.keys(KEY_DOCS)
    .filter((path) => KEY_DOCS[path]?.kind === "leaf")
    .sort();
}

/** The keys the laptop carries into a pod (T6's total set; `published` keys are not carried themselves). */
export function carriedDocPaths(): readonly string[] {
  return Object.keys(KEY_DOCS)
    .filter((path) => KEY_DOCS[path]?.carried !== "no" && KEY_DOCS[path]?.carried !== "published")
    .sort();
}

const SEGMENT = (path: string): string[] => path.split(".");

/**
 * The DIRECT sub-keys of a node, as `explain <section>` lists them. A map's
 * free segment is transparent: `mcpServers`'s children are
 * `mcpServers.*.<field>`, and `profiles`'s are the profile settings — never a
 * bare `*`, which is not a path anyone can write.
 */
export function directChildren(path: string): readonly string[] {
  const prefix = path === "" ? "" : `${path}.`;
  const depth = path === "" ? 1 : SEGMENT(path).length + 1;
  const children: string[] = [];
  for (const candidate of Object.keys(KEY_DOCS)) {
    const parts = SEGMENT(candidate);
    if (parts.length !== depth || !candidate.startsWith(prefix)) {
      continue;
    }
    if (parts[parts.length - 1] === "*") {
      // A map's single child: list the fields of what it holds instead.
      children.push(...directChildren(candidate));
      continue;
    }
    children.push(candidate);
  }
  return [...new Set(children)];
}

/**
 * The top-level keys, as `explain` with no argument lists them: the settings
 * first, in the file's own order, then `$schema` — a pointer for editors, kept
 * because a user who meets it in their file should be able to ask about it
 * (review O2), but last so the list reads as the settings it is.
 */
export function topLevelKeys(): readonly string[] {
  const keys = directChildren("").filter((path) => !path.startsWith("profiles.*."));
  return [
    ...keys.filter((path) => path !== "$schema"),
    ...keys.filter((path) => path === "$schema"),
  ];
}

/**
 * A default rendered short, for a one-line list or the config guide's table: its
 * `defaultText` when the real default is runtime state, else the value.
 */
export function renderDefault(doc: KeyDoc): string | undefined {
  if (doc.defaultText !== undefined) {
    return doc.defaultText;
  }
  if (doc.default === undefined) {
    return undefined;
  }
  const value = doc.default();
  if (value === undefined) {
    return undefined;
  }
  return JSON.stringify(value);
}

/** The cell-safe form of text inside a Markdown table row. */
const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/**
 * The config table of docs/guide/configuration.md, generated from the registry (docs/feat/config-
 * explain.md task 3). Leaves only — a section is a grouping, not a setting —
 * and the `profiles.*` mirror is left out: it documents the same keys.
 */
export function renderConfigKeysTable(): string {
  const rows = leafPaths()
    .filter((path) => !path.startsWith("profiles.*."))
    .map((path) => {
      const doc = KEY_DOCS[path];
      if (doc === undefined) {
        return "";
      }
      const env =
        doc.env === undefined
          ? "—"
          : `\`${doc.env}\`${doc.envInverts ? " (inverted)" : ""}${
              doc.envNote !== undefined ? ` (${cell(doc.envNote)})` : ""
            }`;
      const fallback = renderDefault(doc) ?? "—";
      return `| \`${path}\` | ${env} | ${cell(fallback)} | ${cell(doc.summary)} |`;
    });
  return [
    "| Config key (`config.jsonc`) | Env override | Default | Meaning |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}
