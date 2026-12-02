/**
 * Ask a model server which models it has (`GET <baseURL>/models`): the start-up
 * question behind `"model": "home"` (docs/feat/model-providers-s3b.md S3-A).
 *
 *  - Bounded: 2 s, 1 MiB, at most 500 ids of 256 characters, control characters
 *    removed. A redirect is never followed, so a key cannot follow one.
 *  - The answer is `ok` or `unreachable`, never an error text, a URL or a key.
 *    A server that lists nothing is `ok` with no ids.
 *  - Several ids on a LOCAL OpenAI-type server: ask `<root>/api/ps` too (Ollama
 *    lists what is loaded) and take the first loaded id that is in the list.
 *    The key is never sent there.
 */
import { isLocalURL } from "@tentacle/core";
import { ANTHROPIC_DEFAULT_VERSION } from "./anthropic-provider.ts";

export type ModelList =
  | {
      readonly kind: "ok";
      readonly ids: readonly string[];
      /** The id to use: the loaded one on a local server, else the first. */
      readonly id?: string;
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

/** The body of a response as JSON, or undefined: not 2xx, a redirect, too big, not JSON. */
async function readJson(
  url: string,
  headers: Record<string, string>,
  options: ListModelsOptions,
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
    const response = await (options.fetch ?? fetch)(url, {
      headers,
      redirect: "manual",
      signal: controller.signal,
    });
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

/** The ids of a `{ data: [{ id }] }` answer (the shape both OpenAI and Anthropic servers use). */
function idsOf(body: unknown): string[] | undefined {
  const data = (body as { data?: unknown } | null)?.data;
  // An Ollama with no model answers `"data": null`: the server is up, it lists nothing.
  if (data === null && (body as { object?: unknown }).object === "list") {
    return [];
  }
  if (!Array.isArray(data)) {
    return undefined;
  }
  const ids: string[] = [];
  for (const entry of data) {
    const id = cleanId((entry as { id?: unknown } | null)?.id);
    if (id !== undefined && !ids.includes(id)) {
      ids.push(id);
    }
    if (ids.length >= MAX_IDS) {
      break;
    }
  }
  return ids;
}

/** The first model Ollama reports loaded (`/api/ps`) that the list also names. */
async function loadedId(
  options: ListModelsOptions,
  ids: readonly string[],
): Promise<string | undefined> {
  const root = options.baseURL.replace(/\/+$/, "").replace(/\/v1$/, "");
  const body = await readJson(`${root}/api/ps`, {}, options);
  const models = (body as { models?: unknown } | null | undefined)?.models;
  if (!Array.isArray(models)) {
    return undefined;
  }
  for (const entry of models) {
    const item = entry as { name?: unknown; model?: unknown } | null;
    for (const candidate of [item?.model, item?.name]) {
      const id = cleanId(candidate);
      if (id !== undefined && ids.includes(id)) {
        return id;
      }
    }
  }
  return undefined;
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
  const ids = idsOf(body);
  if (ids === undefined) {
    return { kind: "unreachable" };
  }
  if (ids.length > 1 && options.kind === "openai" && isLocalURL(options.baseURL)) {
    const loaded = await loadedId(options, ids);
    if (loaded !== undefined) {
      return { kind: "ok", ids, id: loaded };
    }
  }
  return ids.length > 0 ? { kind: "ok", ids, id: ids[0] as string } : { kind: "ok", ids };
}
