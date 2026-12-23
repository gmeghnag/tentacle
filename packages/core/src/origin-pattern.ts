/**
 * Origin patterns (browser-asks-simplify R3-3): `host`, `*.host`, each with an
 * optional `:port`. PURE parsing — no site list, no state, no decision. Config
 * validates the browser plugin's `browser.neverCaptureOrigins` with it, and the
 * browser's lists (its built-in vault list and the person's entries) are parsed
 * by it and only MATCHED in `@tentacle/browser` — one parser, so an entry is
 * never read two ways (R4-3). The desktop knows no sites (R2-3).
 */

/** One parsed entry: a host, whether subdomains match, and an optional port. */
export interface OriginPattern {
  /** Normalised (lower case, IDN as punycode, no trailing dot). */
  readonly host: string;
  /** `*.host`: subdomains match, the bare host does not. */
  readonly subdomains: boolean;
  /** Absent: any port. */
  readonly port?: number;
}

/**
 * A host part, normalised through `URL` (lower case, IDN → punycode, a trailing
 * dot dropped). `null` for anything that is not a plain host name.
 */
function normaliseHost(host: string): string | null {
  if (host === "" || host.includes("*") || host.includes("/") || host.includes("@")) return null;
  try {
    const url = new URL(`https://${host}/`);
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.port !== "") {
      return null;
    }
    const name = url.hostname.replace(/\.$/, "");
    return name === "" ? null : name;
  } catch {
    return null;
  }
}

/**
 * `parseOriginPattern` (OD1/OD3): `host`, `*.host`, an optional `:port` and an
 * optional `http(s)://` prefix. Anything else — a path, a bare `*`, `*.com`
 * (one label), garbage — is `null`, which the config turns into an error.
 */
export function parseOriginPattern(text: string): OriginPattern | null {
  let rest = text.trim();
  if (rest === "") return null;
  const scheme = /^(https?):\/\//i.exec(rest);
  if (scheme !== null) rest = rest.slice(scheme[0].length);
  if (rest.includes("/") || rest.includes("?") || rest.includes("#")) return null;
  let port: number | undefined;
  const colon = rest.lastIndexOf(":");
  if (colon >= 0) {
    const digits = rest.slice(colon + 1);
    if (!/^\d+$/.test(digits)) return null;
    const n = Number(digits);
    if (!Number.isInteger(n) || n < 1 || n > 65_535) return null;
    port = n;
    rest = rest.slice(0, colon);
  }
  let subdomains = false;
  if (rest.startsWith("*.")) {
    subdomains = true;
    rest = rest.slice(2);
  }
  if (rest.includes("*")) return null;
  const host = normaliseHost(rest);
  if (host === null) return null;
  // `*.com`: a wildcard over a public suffix matches everything, which is not a
  // list entry but a mistake.
  if (subdomains && !host.includes(".")) return null;
  return { host, subdomains, ...(port !== undefined ? { port } : {}) };
}

/** Parse a whole list, dropping entries that do not parse (the config refuses those). */
export function originPatternsOf(texts: readonly string[]): OriginPattern[] {
  const out: OriginPattern[] = [];
  for (const text of texts) {
    const parsed = parseOriginPattern(text);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

/** What one entry means: its spelling does not matter, its target does. */
function patternKey(text: string): string {
  const parsed = parseOriginPattern(text);
  if (parsed === null) return `invalid:${text.trim().toLowerCase()}`;
  return `${parsed.subdomains ? "*." : ""}${parsed.host}${parsed.port === undefined ? "" : `:${parsed.port}`}`;
}

/**
 * The entries of `texts` that `known` does not already say, de-duplicated by
 * what they mean. The browser hello carries the person's entries minus the
 * browser's built-in list (the hub adds that itself), so 500 own entries still
 * fit the hello's cap (never-capture-origins review round 2 #2).
 */
export function addedOriginEntries(
  texts: readonly string[],
  known: readonly string[] = [],
): string[] {
  const defaults = new Set(known.map(patternKey));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of texts) {
    const entry = raw.trim();
    if (entry === "") continue;
    const key = patternKey(entry);
    if (defaults.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}
