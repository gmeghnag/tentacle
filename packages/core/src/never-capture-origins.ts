/**
 * The never-capture ORIGINS list (feat/never-capture-origins T1): the sites no
 * tool reads or photographs, by browser and by desktop. PURE — no I/O, no clock.
 *
 * `desktop.neverCapture` matches APP names; a vault open in a browser tab is
 * the app "Google Chrome", so this list names the PAGE. Two questions:
 * `neverOrigin` (is this URL on the list) and `neverPage` (on the list, or an
 * internal browser page that must not be looked at either).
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

/** Internal browser pages: a tab there is not a web page, and may be a vault. */
const INTERNAL_SCHEMES = [
  "chrome:",
  "edge:",
  "brave:",
  "vivaldi:",
  "opera:",
  "arc:",
  "about:",
  "chrome-extension:",
  "moz-extension:",
  "safari-web-extension:",
];

/**
 * The internal pages an exception is made for (OD5): a new tab and a blank one,
 * as each browser names them. Without them every look at a fresh browser window
 * would fail for no protection.
 */
const NEW_TAB_PAGES = new Set([
  "newtab",
  "new-tab-page",
  "new-tab-page-third-party",
  "startpage",
  "vivaldi-webui/startpage",
  "home",
  "blank",
]);

function isInternalPage(url: string): boolean {
  const lower = url.trim().toLowerCase();
  const scheme = INTERNAL_SCHEMES.find((s) => lower.startsWith(s));
  if (scheme === undefined) return false;
  // `about:blank#blocked` is a blank page: the part after `#` or `?` names none.
  const path = lower.slice(scheme.length).replace(/[?#].*$/, "");
  return !NEW_TAB_PAGES.has(path.replace(/^\/+/, "").replace(/\/+$/, ""));
}

/**
 * Why a browser window is not looked at. `never`: a listed site. `internal`: the
 * browser's own page, or an extension's. `no-address`: a page in it gives none.
 * The desktop toolset adds `unknown`: the helper could not answer.
 */
export type PageVerdict = "never" | "internal" | "no-address" | "unknown";

/**
 * What a browser window is answered when nobody can name the page it shows.
 * `undefined` = look at it as at any other window.
 *
 * PROVISIONAL (owner, 2026-12-18): «se non sa che sito è non deve guardare, ma
 * annotiamo, mi riservo in futuro la possibilità di cambiare il comportamento».
 * This value is the ONE place that decides it, for every look on both systems.
 * The cost: a browser that is covered on
 * Windows, or that never gives its address, cannot be looked at
 * (docs/feat/never-capture-origins.md, «No address, no look»).
 */
export const UNNAMED_PAGE: "no-address" | undefined = "no-address";

/** May a page at this address be looked at? `undefined` = yes. */
export function pageVerdict(
  address: string,
  patterns: readonly OriginPattern[],
): "never" | "internal" | "no-address" | undefined {
  const url = address.trim();
  const parsed = tryUrl(url);
  // Nothing, or a value that is no address: not a page anyone can name.
  if (parsed === null) return UNNAMED_PAGE;
  const lower = url.toLowerCase();
  if (INTERNAL_SCHEMES.some((scheme) => lower.startsWith(scheme))) {
    return isInternalPage(url) ? "internal" : undefined;
  }
  if (neverOrigin(url, patterns)) return "never";
  // A wrapper that shows the page it names keeps that page's URL: `view-source:`
  // and a `blob:` made by an origin. Its inner URL decides (refusing more).
  const wrapper = /^(view-source|blob):(.*)$/i.exec(url);
  if (wrapper !== null) return pageVerdict(wrapper[2] ?? "", patterns);
  // Edge's reading view shows the page its `url` names.
  if (lower.startsWith("read:")) {
    return pageVerdict(parsed.searchParams.get("url") ?? "", patterns);
  }
  // OD5's list is the internal schemes, not every non-http(s) page: a local
  // file or a `data:` page is looked at as before (Review round 1, finding 5).
  return undefined;
}

/**
 * May a window showing these pages be looked at? A browser can show more than
 * one (a split view, a side panel) and EVERY one counts, `""` for a page with no
 * address. An inspector shows its page's content but not its address: beside that
 * page it adds nothing to check, alone it is a page nobody can name.
 */
export function pagesVerdict(
  addresses: readonly string[],
  patterns: readonly OriginPattern[],
): ReturnType<typeof pageVerdict> {
  const pages = addresses.filter((address) => !/^\s*devtools:/i.test(address));
  const verdicts = (pages.length === 0 ? [""] : pages).map((page) => pageVerdict(page, patterns));
  return (["never", "internal", "no-address"] as const).find((v) => verdicts.includes(v));
}

/** What a look at a browser's own page answers (never «password manager»: it is none). */
export const INTERNAL_PAGE_MESSAGE =
  "the browser's own pages and extension pages are never read, captured or controlled, nor is a window with one open beside its page (a side panel, the developer tools)";

/** Typing such an address into a browser would open it (`neverTypedAddress`). */
export const TYPED_ADDRESS_MESSAGE =
  "that address is a password manager, a site in desktop.neverCaptureOrigins or a browser's own page: never read, captured or controlled";

/**
 * The answer about a window whose page nobody can name. `behind`: bringing it to the
 * front may help, and was not asked for yet. `dead-end`: it is in front, or the model has
 * already asked for that in this turn, so it is told to stop. `panel`: the browser's own
 * panel, whose window is not known or does not say; the browser tools do not reach it.
 */
export function noAddressMessage(at: {
  readonly where: "behind" | "dead-end" | "panel";
  readonly browserTools: boolean;
}): string {
  if (at.where === "panel") {
    return "that is a browser's own panel, and which page it belongs to is not known, so it cannot be looked at or used — do not try again; ask the user to deal with it";
  }
  const tools = at.browserTools ? "use the browser tools (browser_*), or ask" : "";
  if (at.where === "dead-end") {
    // The class, not a product: a browser that never tells its address is refused.
    return `tentacle cannot tell which site this browser window shows, so it is not looked at — do not try again, nor bring it to the front again; ${tools || "ask"} the user what it shows, or use another browser`;
  }
  const way = tools
    ? `${tools} the user to bring it to the front`
    : "bring it to the front (or ask the user to), then try again";
  return `that browser window does not say which page it shows, so it was not looked at — ${way}`;
}

/**
 * Would typing this text navigate a browser to an internal page or a listed
 * site (OD6 item 6)? The address may come with or without a scheme.
 */
export function neverTypedAddress(text: string, patterns: readonly OriginPattern[]): boolean {
  const value = text.trim();
  if (value === "") return false;
  let parsed: InstanceType<typeof URL> | null = null;
  try {
    parsed = new URL(value);
  } catch {
    parsed = null;
  }
  if (parsed !== null) {
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return neverOrigin(value, patterns);
    }
    return isInternalPage(value);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return true; // an unknown scheme: no guess
  try {
    const assumed = new URL(`https://${value}`);
    return neverOrigin(assumed.href, patterns);
  } catch {
    return false;
  }
}

/**
 * What every refusal says (browser hub and desktop tools). It must NOT match
 * `CLOSED_TAB` in the browser tools: a refusal that read as "the tab closed"
 * would reopen it.
 */
export const NEVER_PAGE_MESSAGE =
  "this site is never read, captured or controlled (password manager; desktop.neverCaptureOrigins)";

/**
 * The desktop refusal for a window whose CURRENT page is a listed site
 * (fix/never-list-refusal-message). The bare `NEVER_PAGE_MESSAGE` read as "the
 * app is blocked in the config": a model told the person to take Safari off
 * the list. This says it is the window's page, that the app is not blocked,
 * and that the person is to change page — and offers no way around it. It
 * never names the site. Model-facing (the model speaks the person's language).
 */
export const NEVER_WINDOW_MESSAGE =
  "this window currently shows a protected site (a password manager), which is never read, captured or controlled. The app itself is not blocked: ask the person to switch this window to another page, then try again. Do not open another window or tab to get around this.";
