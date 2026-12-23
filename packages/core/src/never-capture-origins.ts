/**
 * The never-capture ORIGINS list (feat/never-capture-origins T1): the sites the
 * browser tools never read or photograph. PURE — no I/O, no clock. The desktop
 * knows no sites (browser-asks-simplify R2-3): it has only its APP never-list,
 * `desktop.neverCapture`. This module moves to the browser in S8.
 */

/**
 * The defaults (OD2): password-manager vaults, always in force. The person's
 * own entries are ADDED to these and can never remove one.
 */
export const DEFAULT_NEVER_CAPTURE_ORIGINS: readonly string[] = [
  "passwords.google.com",
  "vault.bitwarden.com",
  "vault.bitwarden.eu",
  "*.1password.com",
  "*.1password.eu",
  "*.1password.ca",
  "pass.proton.me",
  "lastpass.com",
  "*.lastpass.com",
  "app.dashlane.com",
  "keepersecurity.com",
  "*.keepersecurity.com",
  "keepersecurity.eu",
  "*.keepersecurity.eu",
  "keepersecurity.com.au",
  "*.keepersecurity.com.au",
  "keepersecurity.ca",
  "*.keepersecurity.ca",
  "keepersecurity.jp",
  "*.keepersecurity.jp",
];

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
 * The person's OWN entries in a resolved list (`DEFAULT_NEVER_CAPTURE_ORIGINS`
 * ∪ theirs): everything the defaults do not already say, de-duplicated. The
 * browser hello carries these alone — the hub adds the defaults itself — so a
 * full config of 500 own entries still fits the hello's cap (review round 2 #2).
 */
export function addedOriginEntries(texts: readonly string[]): string[] {
  const defaults = new Set(DEFAULT_NEVER_CAPTURE_ORIGINS.map(patternKey));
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

/** The URL's effective port (the scheme's default when it names none). */
function effectivePort(url: InstanceType<typeof URL>): number {
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

function hostMatches(url: InstanceType<typeof URL>, pattern: OriginPattern): boolean {
  const name = url.hostname.replace(/\.$/, "").toLowerCase();
  if (pattern.subdomains) return name.endsWith(`.${pattern.host}`);
  return name === pattern.host;
}

/**
 * `new URL`, or `null`. Typed off the GLOBAL `URL` (the DOM lib and the one
 * the runtime returns are two different types in this graph).
 */
function tryUrl(text: string): InstanceType<typeof URL> | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/**
 * Is this URL on the never-capture list? Only http(s) can be (the browser tools
 * reach nothing else). A pattern with no port matches any port, and both
 * schemes.
 */
export function neverOrigin(url: string, patterns: readonly OriginPattern[]): boolean {
  const parsed = tryUrl(url);
  if (parsed === null) return false;
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return patterns.some(
    (pattern) =>
      hostMatches(parsed, pattern) &&
      (pattern.port === undefined || effectivePort(parsed) === pattern.port),
  );
}

/**
 * D6's traffic match: what a network event names. A WebSocket is the same site
 * (`wss://vault…`), so ws/wss are matched as http/https; anything else is not
 * on the list.
 */
export function neverTrafficUrl(url: string, patterns: readonly OriginPattern[]): boolean {
  const text = url.trim();
  const lower = text.toLowerCase();
  // A WebSocket URL names the same site: matched as the http(s) page it belongs to.
  if (lower.startsWith("wss://")) return neverOrigin(`https://${text.slice(6)}`, patterns);
  if (lower.startsWith("ws://")) return neverOrigin(`http://${text.slice(5)}`, patterns);
  return neverOrigin(text, patterns);
}

/**
 * What the hub remembers of a traffic URL (review round 3): just its origin
 * (scheme, host, port), which is all `neverTrafficUrl` reads — so a page that
 * chooses huge URLs cannot grow the hub. Other schemes never match, so they
 * keep nothing (`""`).
 */
export function trafficOriginOf(url: string): string {
  const parsed = tryUrl(url.trim());
  if (parsed === null) return "";
  const { protocol } = parsed;
  if (protocol !== "https:" && protocol !== "http:" && protocol !== "wss:" && protocol !== "ws:") {
    return "";
  }
  return `${protocol}//${parsed.host}`;
}

/**
 * What every refusal says (browser hub and browser tools). It must NOT match
 * `CLOSED_TAB` in the browser tools: a refusal that read as "the tab closed"
 * would reopen it.
 */
export const NEVER_PAGE_MESSAGE =
  "this site is never read, captured or controlled (password manager; desktop.neverCaptureOrigins)";
