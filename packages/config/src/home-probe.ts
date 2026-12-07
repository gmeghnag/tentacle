/**
 * The first-run file and the check for a model server on this computer
 * (docs/feat/model-providers-s3b.md S3-C). Pure but for the one `fetch` it is
 * given.
 *
 * The check carries NO key by its type: it takes ports and a `fetch`, nothing
 * else — no key, no header, no provider — so it cannot send one. It does not
 * call `listModels`. No redirect, a time limit and a size limit.
 */

/** The model servers people run, in the order a first start asks them. */
export const HOME_PORTS: readonly number[] = [11434, 8080, 1234, 8000, 30000];

/** Where the address of an untouched old first-run file points. */
export const OLD_BUILT_IN_URL = "http://localhost:8080/v1";

const PROBE_TIMEOUT_MS = 300;
const PROBE_MAX_BYTES = 64 * 1024;

/** `TENTACLE_HOME_PORTS` (a comma list; not documented): the ports to ask, else the default list. */
export function parseHomePorts(raw: string | undefined): readonly number[] {
  const ports = (raw ?? "")
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((port) => Number.isInteger(port) && port > 0 && port < 65536);
  return ports.length > 0 ? ports : HOME_PORTS;
}

/** A valid list is JSON with a `data` array, or `object: "list"` (some servers send `data: null`). */
function isModelList(body: unknown): boolean {
  if (typeof body !== "object" || body === null) {
    return false;
  }
  const { data, object } = body as { data?: unknown; object?: unknown };
  return Array.isArray(data) || object === "list";
}

async function answers(port: number, fetchFn: typeof fetch): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetchFn(`http://127.0.0.1:${port}/v1/models`, {
      redirect: "manual",
      signal: controller.signal,
    });
    if (!response.ok || response.status >= 300 || response.body === null) {
      return false;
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
      if (size > PROBE_MAX_BYTES) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
    return isModelList(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask every port together; the ports with a valid list, IN THE ORDER GIVEN (not
 * the fastest: the result must be predictable). The first one wins a first run.
 */
export async function probeHomePorts(
  ports: readonly number[] = HOME_PORTS,
  fetchFn: typeof fetch = fetch,
): Promise<readonly number[]> {
  const found = await Promise.all(ports.map((port) => answers(port, fetchFn)));
  return ports.filter((_, index) => found[index] === true);
}

/** The first-run file: one comment line, `home` on `port`, and `model` by what is set up. */
export function firstRunConfig(input: {
  readonly port: number;
  /** `ANTHROPIC_API_KEY` is set and not empty: the main model is `sonnet`, else `home`. */
  readonly anthropicKey: boolean;
}): string {
  return `// tentacle config — every key: tentacle config docs
{
  "providers": {
    "anthropic": {
      "provider": "anthropic",
      "apiKey": "\${ANTHROPIC_API_KEY}",
      "models": {
        "sonnet": { "id": "claude-sonnet-5-5", "input": ["text", "image"] },
        "haiku": { "id": "claude-haiku-5-5", "input": ["text", "image"] }
      }
    },
    "openai": { "baseURL": "https://api.openai.com/v1", "apiKey": "\${OPENAI_API_KEY}" },
    "home": { "baseURL": "http://127.0.0.1:${input.port}/v1" }
  },
  "model": "${input.anthropicKey ? "sonnet" : "home"}",
  "profiles": { "local": { "model": "home" } }
}
`;
}
