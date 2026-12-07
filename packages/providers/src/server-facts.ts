/**
 * The facts a model server publishes about its own models — ONE parser set, two
 * users: the start-up window probe (`openai-provider.ts`) and the model list
 * (`list-models.ts`, docs/feat/model-providers-s2.md D1).
 *
 *  - `windowFromModelsRow`: `<baseURL>/models` row → `max_model_len`
 *    (vLLM/llama.cpp), else Strata's `meta.n_ctx`. `meta.n_ctx_train` is the
 *    TRAINED size, never the window, and is never read.
 *  - `propsFacts`: llama.cpp `<root>/props` → `default_generation_settings.n_ctx`
 *    (the per-slot window), else top-level `n_ctx`; `modalities.vision`.
 *  - `psRows` / `psRow` / `psWindow`: Ollama `<root>/api/ps` → what is LOADED,
 *    and that model's `context_length` (its runtime window).
 *  - `showVision`: Ollama `POST <root>/api/show` → `capabilities` holds `vision`.
 *
 * An absent fact is `undefined` ("not known") and is never turned into `false`;
 * a server may of course say `false` itself.
 */

/** An object, or undefined for anything else (arrays included). */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A positive integer, else undefined. */
export function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** One `<baseURL>/models` row's window: `max_model_len`, else `meta.n_ctx`. */
export function windowFromModelsRow(row: unknown): number | undefined {
  const entry = asRecord(row);
  if (entry === undefined) {
    return undefined;
  }
  const meta = asRecord(entry.meta);
  return (
    positiveInt(entry.max_model_len) ?? (meta === undefined ? undefined : positiveInt(meta.n_ctx))
  );
}

export interface ServerFacts {
  /** The context window the server reports for the model it serves. */
  readonly window?: number;
  /** Whether the server says it can take images; `false` is a real answer. */
  readonly images?: boolean;
}

/** llama.cpp `GET <root>/props`: the per-slot window and, when it says so, vision. */
export function propsFacts(body: unknown): ServerFacts {
  const props = asRecord(body);
  if (props === undefined) {
    return {};
  }
  const settings = asRecord(props.default_generation_settings);
  const window =
    (settings === undefined ? undefined : positiveInt(settings.n_ctx)) ?? positiveInt(props.n_ctx);
  const vision = asRecord(props.modalities)?.vision;
  return {
    ...(window === undefined ? {} : { window }),
    ...(typeof vision === "boolean" ? { images: vision } : {}),
  };
}

/** Ollama `GET <root>/api/ps` rows, or undefined when this was not that answer. */
export function psRows(body: unknown): Record<string, unknown>[] | undefined {
  const models = asRecord(body)?.models;
  if (!Array.isArray(models)) {
    return undefined;
  }
  const rows: Record<string, unknown>[] = [];
  for (const entry of models) {
    const row = asRecord(entry);
    if (row !== undefined) {
      rows.push(row);
    }
  }
  return rows;
}

/** The loaded rows that match one of these model names (Ollama tags `:latest`). */
export function psRow(
  rows: readonly Record<string, unknown>[],
  names: Iterable<string>,
): Record<string, unknown> | undefined {
  const wanted = new Set(names);
  for (const row of rows) {
    const name = typeof row.name === "string" ? row.name : row.model;
    if (typeof name === "string" && wanted.has(name)) {
      return row;
    }
  }
  return undefined;
}

/** The runtime window of a model Ollama has loaded. */
export function psWindow(
  rows: readonly Record<string, unknown>[],
  names: Iterable<string>,
): number | undefined {
  const row = psRow(rows, names);
  return row === undefined ? undefined : positiveInt(row.context_length);
}

/** Ollama `POST <root>/api/show`: `capabilities` says whether it takes images. */
export function showVision(body: unknown): boolean | undefined {
  const capabilities = asRecord(body)?.capabilities;
  if (!Array.isArray(capabilities)) {
    return undefined;
  }
  const known = capabilities.filter((entry): entry is string => typeof entry === "string");
  return known.length === 0 ? undefined : known.includes("vision");
}
