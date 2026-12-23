/**
 * The browser plugin's never-read sites (feat/never-capture-origins, moved here by
 * browser-asks-simplify R3-3): the built-in password-vault list and the matchers
 * the hub and the browser tools refuse a page with. NO parser here (R4-3): every
 * list, this one included, is parsed by `@tentacle/core`'s `originPatternsOf` (the
 * one config validates with) and handed in as {@link NeverOriginPattern}s. Like
 * the rest of this package it imports no `@tentacle/*`. The desktop knows no
 * sites: nothing here is read by it.
 */

/** One parsed entry, by shape (core's `OriginPattern` is assignable to it). */
export interface NeverOriginPattern {
  /** Normalised (lower case, IDN as punycode, no trailing dot). */
  readonly host: string;
  /** `*.host`: subdomains match, the bare host does not. */
  readonly subdomains: boolean;
  /** Absent: any port. */
  readonly port?: number;
}

/**
 * The defaults (OD2): password-manager vaults, always in force. The person's
 * own entries (`browser.neverCaptureOrigins`) are ADDED to these and can never
 * remove one.
 */
export const BROWSER_NEVER_ORIGINS_DEFAULTS: readonly string[] = [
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

/** The URL's effective port (the scheme's default when it names none). */
function effectivePort(url: InstanceType<typeof URL>): number {
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

function hostMatches(url: InstanceType<typeof URL>, pattern: NeverOriginPattern): boolean {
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
export function neverOrigin(url: string, patterns: readonly NeverOriginPattern[]): boolean {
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
export function neverTrafficUrl(url: string, patterns: readonly NeverOriginPattern[]): boolean {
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
  "this site is never read, captured or controlled (password manager; browser.neverCaptureOrigins)";
