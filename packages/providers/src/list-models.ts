/**
 * Ask a model server which models it has (`GET <baseURL>/models`): the start-up
 * question behind `"model": "home"` (docs/feat/model-providers-s3b.md S3-A),
 * and the daemon's own list behind the `/model` picker
 * (docs/feat/model-providers-s2.md D1).
 *
 *  - Bounded: 2 s, 1 MiB, at most 500 ids of 256 characters, control characters
 *    removed. A redirect is never followed, so a key cannot follow one.
 *  - The answer is `ok` or `unreachable`, never an error text, a URL or a key.
 *    A server that lists nothing is `ok` with no ids.
 *  - Several ids on a LOCAL OpenAI-type server: ask `<root>/api/ps` too (Ollama
 *    lists what is loaded) and take the first loaded id that is in the list.
 *  - Per-id FACTS come from the same body (`max_model_len`, `meta.n_ctx`) and,
 *    on a local OpenAI-type server only, from llama.cpp `<root>/props` and
 *    Ollama `/api/show` `capabilities` (at most 20 ids, 4 at a time, one shared
 *    2 s bound). An absent fact is `undefined`, never `false`.
 *  - No key is sent to `/api/ps`, `/props` or `/api/show` (they are never the
 *    `models` call the key belongs to).
 */
import { isLocalURL } from "@tentacle/core";
import { ANTHROPIC_DEFAULT_VERSION } from "./anthropic-provider.ts";
import {
  asRecord,
  propsFacts,
  psRows,
  psWindow,
  showVision,
  windowFromModelsRow,
} from "./server-facts.ts";

/** What a server says about one model, when it says anything. */
export interface ModelFact {
  /** The context window the server reports for this id. */
  readonly contextWindow?: number;
  /** Whether it can take images; `false` is a real answer. */
  readonly images?: boolean;
}

export type ModelList =
  | {
      readonly kind: "ok";
      readonly ids: readonly string[];
      /** The id to use: the loaded one on a local server, else the first. */
      readonly id?: string;
      /** Per-id facts, only for the ids the server said something about. */
      readonly facts?: Readonly<Record<string, ModelFact>>;
    }
  | { readonly kind: "unreachable" };

export interface ListModelsOptions {
  readonly kind: "openai" | "anthropic";
  readonly baseURL: string;
  readonly apiKey?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal | undefined;
}

const TIMEOUT_MS = 2000;
const MAX_BYTES = 1024 * 1024;
const MAX_IDS = 500;
const MAX_ID_CHARS = 256;
/** How many ids are asked of Ollama's `/api/show`, and how many at a time. */
const MAX_SHOW_IDS = 20;
const SHOW_BATCH = 4;

/** The body of a response as JSON, or undefined: not 2xx, a redirect, too big, not JSON. */
async function readJson(
  url: string,
  headers: Record<string, string>,
  options: ListModelsOptions,
  init?: { readonly method?: string; readonly body?: string },
): Promise<unknown> {
  // The time limit covers the whole read, and the caller's signal ends it too.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = (): void => controller.abort();
  if (options.signal?.aborted === true) {
    controller.abort();
  }
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const request: RequestInit = { headers, redirect: "manual", signal: controller.signal };
    if (init?.method !== undefined) {
      request.method = init.method;
    }
    if (init?.body !== undefined) {
      request.body = init.body;
    }
    const response = await (options.fetch ?? fetch)(url, request);
    if (!response.ok || response.status >= 300 || response.body === null) {
      return undefined;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Control characters out, cut at 256: an id is shown on screen and sent back to the server. */
function cleanId(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
  const text = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, MAX_ID_CHARS);
  return text === "" ? undefined : text;
}

/** One listed model: its cleaned id and the row it came from. */
interface ListedRow {
  readonly id: string;
  readonly row: unknown;
}

/** The rows of a `{ data: [{ id }] }` answer (the shape both OpenAI and Anthropic servers use). */
function rowsOf(body: unknown): ListedRow[] | undefined {
  const data = asRecord(body)?.data;
  // An Ollama with no model answers `"data": null`: the server is up, it lists nothing.
  if (data === null && asRecord(body)?.object === "list") {
    return [];
  }
  if (!Array.isArray(data)) {
    return undefined;
  }
  const rows: ListedRow[] = [];
  for (const entry of data) {
    const id = cleanId(asRecord(entry)?.id);
    if (id !== undefined && !rows.some((listed) => listed.id === id)) {
      rows.push({ id, row: entry });
    }
    if (rows.length >= MAX_IDS) {
      break;
    }
  }
  return rows;
}

/** The server root: `baseURL` minus its `/v1`, for `/api/*` and `/props`. */
function rootOf(baseURL: string): string {
  return baseURL.replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** The first model Ollama reports loaded (`/api/ps`) that the list also names. */
function loadedPick(
  rows: readonly Record<string, unknown>[],
  ids: readonly string[],
): string | undefined {
  for (const row of rows) {
    for (const candidate of [row.model, row.name]) {
      const id = cleanId(candidate);
      if (id !== undefined && ids.includes(id)) {
        return id;
      }
    }
  }
  return undefined;
}

/**
 * Ollama's `POST <root>/api/show` capabilities for at most 20 ids, 4 at a time,
 * inside ONE 2 s bound shared by every call. No key is sent.
 */
async function showCapabilities(
  options: ListModelsOptions,
  ids: readonly string[],
  root: string,
): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>();
  const targets = ids.slice(0, MAX_SHOW_IDS);
  if (targets.length === 0) {
    return found;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = (): void => controller.abort();
  if (options.signal?.aborted === true) {
    controller.abort();
  }
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const scoped: ListModelsOptions = { ...options, signal: controller.signal };
  const headers = { "content-type": "application/json" };
  try {
    for (let start = 0; start < targets.length; start += SHOW_BATCH) {
      const batch = targets.slice(start, start + SHOW_BATCH);
      const bodies = await Promise.all(
        batch.map((id) =>
          readJson(`${root}/api/show`, headers, scoped, {
            method: "POST",
            body: JSON.stringify({ model: id }),
          }),
        ),
      );
      for (const [index, id] of batch.entries()) {
        const vision = showVision(bodies[index]);
        if (vision !== undefined) {
          found.set(id, vision);
        }
      }
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
  return found;
}

/**
 * A LOCAL OpenAI-type server's extra facts: Ollama `/api/ps` (what is loaded,
 * and that model's runtime window) and llama.cpp `/props` (window, vision), then
 * Ollama `/api/show` for the ids still without a vision answer.
 */
async function localFacts(
  options: ListModelsOptions,
  rows: readonly ListedRow[],
  root: string,
  base: Record<string, ModelFact>,
): Promise<{ loaded?: string; facts: Record<string, ModelFact> }> {
  const ids = rows.map((listed) => listed.id);
  const facts: Record<string, ModelFact> = { ...base };
  const ps = psRows(await readJson(`${root}/api/ps`, {}, options));
  const props = propsFacts(await readJson(`${root}/props`, {}, options));
  const shown =
    ps === undefined ? new Map<string, boolean>() : await showCapabilities(options, ids, root);
  for (const id of ids) {
    const names = id.includes(":") ? [id] : [id, `${id}:latest`];
    const loaded = ps === undefined ? undefined : psWindow(ps, names);
    const window = props.window ?? loaded ?? facts[id]?.contextWindow;
    const images = props.images ?? shown.get(id);
    if (window !== undefined || images !== undefined) {
      facts[id] = {
        ...(window === undefined ? {} : { contextWindow: window }),
        ...(images === undefined ? {} : { images }),
      };
    }
  }
  const loadedId = ps !== undefined && ids.length > 1 ? loadedPick(ps, ids) : undefined;
  return {
    ...(loadedId === undefined ? {} : { loaded: loadedId }),
    facts,
  };
}

export async function listModels(options: ListModelsOptions): Promise<ModelList> {
  const headers: Record<string, string> =
    options.kind === "anthropic"
      ? {
          "anthropic-version": ANTHROPIC_DEFAULT_VERSION,
          ...(options.apiKey !== undefined ? { "x-api-key": options.apiKey } : {}),
        }
      : options.apiKey !== undefined
        ? { authorization: `Bearer ${options.apiKey}` }
        : {};
  const body = await readJson(`${options.baseURL.replace(/\/+$/, "")}/models`, headers, options);
  const rows = rowsOf(body);
  if (rows === undefined) {
    return { kind: "unreachable" };
  }
  const ids = rows.map((listed) => listed.id);
  const rowFacts: Record<string, ModelFact> = {};
  for (const listed of rows) {
    const window = windowFromModelsRow(listed.row);
    if (window !== undefined) {
      rowFacts[listed.id] = { contextWindow: window };
    }
  }
  const local =
    options.kind === "openai" && ids.length > 0 && isLocalURL(options.baseURL)
      ? await localFacts(options, rows, rootOf(options.baseURL), rowFacts)
      : undefined;
  const facts = local?.facts ?? rowFacts;
  const withFacts =
    Object.keys(facts).length > 0 ? { facts: facts as Record<string, ModelFact> } : {};
  const loaded = local?.loaded ?? (ids.length > 0 ? ids[0] : undefined);
  return {
    kind: "ok",
    ids,
    ...(loaded === undefined ? {} : { id: loaded }),
    ...withFacts,
  };
}
