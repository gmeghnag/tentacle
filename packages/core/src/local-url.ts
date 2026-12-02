/**
 * Whether a server is on this machine or its private network, read from the URL
 * as written (model-providers D9: no DNS lookup). Shared by `config` (which
 * re-exports it) and `providers` (the local request queue).
 */
export function isLocalURL(baseURL: string): boolean {
  const host = urlHost(baseURL);
  if (host === undefined) {
    return false;
  }
  if (host === "localhost" || host === "::1" || /^f[cd][0-9a-f]{2}:/i.test(host)) {
    return true;
  }
  const parts = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (parts === null) {
    return false;
  }
  const [a, b] = [Number(parts[1]), Number(parts[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function urlHost(baseURL: string): string | undefined {
  try {
    return new URL(baseURL).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return undefined;
  }
}

/**
 * The queue key of a local server: `host:port`. `localhost`, `127/8` and `::1`
 * on one port are the SAME server (S3-OD5), so they share one key. `undefined`
 * for a non-local address (no queue).
 */
export function localServerKey(baseURL: string): string | undefined {
  if (!isLocalURL(baseURL)) {
    return undefined;
  }
  try {
    const url = new URL(baseURL);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const loopback = host === "localhost" || host === "::1" || /^127\./.test(host);
    const port = url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
    return `${loopback ? "loopback" : host.toLowerCase()}:${port}`;
  } catch {
    return undefined;
  }
}
