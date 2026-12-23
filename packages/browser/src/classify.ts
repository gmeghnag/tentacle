// Consequential-action classifier (docs/feat/browser-inspect.md §5, rewritten by
// docs/feat/browser-asks-simplify.md D2/D4). Pure: the extension reports FACTS,
// this decides. Every act asks (the session's auto-accept or the browser's own
// per-site rule answer it); the HARD set always reaches a person: typing into a
// secret field (K2, by class) and a payment click (K3).
import type { ElementFacts } from "./link-schema.ts";

/**
 * K3 (D4): payment controls, whole words / phrases, case-insensitive. Out on
 * purpose: bare «order» / «ordina» («Order history», «Ordina per prezzo»),
 * every subscribe form, «confirm» / «conferma» alone.
 */
const PAYMENT = [
  "pay",
  "pay now",
  "buy",
  "buy now",
  "purchase",
  "checkout",
  "check out",
  "place order",
  "complete order",
  "confirm order",
  "submit order",
  "transfer",
  "send money",
  "paga",
  "paga ora",
  "acquista",
  "compra",
  "conferma ordine",
  "procedi all'acquisto",
  "trasferisci",
  "payer",
  "acheter",
  "commander et payer",
  "bezahlen",
  "kaufen",
  "jetzt kaufen",
  "zahlungspflichtig bestellen",
  "pagar",
  "comprar",
  "finalizar compra",
];

function lexiconRe(words: string[]): RegExp {
  const alt = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?![\\p{L}\\p{N}])`, "iu");
}
const PAYMENT_RE = lexiconRe(PAYMENT);

// Registrable-domain (eTLD+1) without a PSL dependency: the common two-label
// public suffixes; everything else is the last two labels.
const TWO_LABEL_SUFFIX = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.br",
  "com.ar",
  "com.mx",
  "co.in",
  "co.za",
  "com.cn",
  "com.tr",
  "com.sg",
  "com.hk",
  "co.kr",
  "com.tw",
  "co.il",
]);

export function registrableDomain(hostOrUrl: string): string {
  let host = hostOrUrl;
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname;
    } catch {
      return "";
    }
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return host;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const last2 = labels.slice(-2).join(".");
  return TWO_LABEL_SUFFIX.has(last2) ? labels.slice(-3).join(".") : last2;
}

/**
 * Hosts shared by unrelated owners (D2a): a site under one of these keys on its
 * FULL host, so allowing alice.github.io never allows bob.github.io. The
 * browser's own list (separate scopes: never the desktop's).
 */
const SHARED_HOSTING = [
  "github.io",
  "gitlab.io",
  "pages.dev",
  "vercel.app",
  "netlify.app",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "blogspot.com",
  "azurewebsites.net",
  "s3.amazonaws.com",
  "cloudfront.net",
  "workers.dev",
  "glitch.me",
  "onrender.com",
  "fly.dev",
];

/**
 * The per-site rule's key (D2): the registrable domain (two-label heuristic,
 * `registrableDomain`), the full host under a shared-hosting suffix, an IP or a
 * one-label name itself. `""` = no site (unparseable, `file:`, `chrome:`,
 * `data:`, …): such an act is never allowed for a session, it asks every time.
 * Residual (stated, R1-0): an unlisted two-label public suffix collapses its
 * sites (`foo.co.it` → `co.it`).
 */
export function siteKey(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return "";
  for (const suffix of SHARED_HOSTING) {
    if (host.endsWith(`.${suffix}`)) return host;
  }
  return registrableDomain(host);
}

/** What one browser tool call does (a READ never comes here). */
export type ActionInput = {
  kind: "click" | "type" | "open" | "scroll" | "show" | "net";
  facts?: ElementFacts;
  /** `browser_type{submit:true}` */
  submit?: boolean;
  /** `browser_open` URL (or a reopen's). */
  targetUrl?: string;
  /** The tab's current URL: the probe's `page` fact, else the tool's last known one. */
  page?: string;
};

export type ActionVerdict = {
  /** An act asks (the site rule / auto-accept may answer it); a scroll or a show does not. */
  act: boolean;
  /** Only a person answers it (K2 `secret`, K3 `payment`); display words via `browserHard`. */
  hard?: "secret" | "payment";
  /** The K2 class (set with `hard: "secret"`): its own per-form key, never mixed. */
  secret?: "login" | "card";
  /** The sites the act touches (deduped, in order): the tab's, a link's, a submit's, an open's. */
  sites: string[];
  /** One of them is no site (`siteKey` = ""): asked every time, never allowed for a session. */
  unsited: boolean;
  /** The hard reason, for the ask's detail. */
  reasons: string[];
};

/**
 * K2's class (R4-1): from the field's OWN facts, first match wins —
 * any `autocomplete` token starting `cc-` → `card`; a token `one-time-code` →
 * `login`; `type=password` → `login`; else not a secret field. A CVC that is
 * `type=password autocomplete=cc-csc` is a card, so a login yes never covers it.
 */
export function secretClassOf(f: ElementFacts | undefined): "card" | "login" | null {
  if (!f) return null;
  const tokens = (f.autocomplete ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t !== "");
  if (tokens.some((t) => t.startsWith("cc-"))) return "card";
  if (tokens.includes("one-time-code")) return "login";
  if ((f.type ?? "").toLowerCase() === "password") return "login";
  return null;
}

export function classifyAction(a: ActionInput): ActionVerdict {
  // A scroll moves only the page's own viewport; a show only changes what the
  // person looks at: neither asks (K8 dropped, D2).
  if (a.kind === "scroll" || a.kind === "show") {
    return { act: false, sites: [], unsited: false, reasons: [] };
  }
  const f = a.facts;
  const reasons: string[] = [];
  let hard: "secret" | "payment" | undefined;
  const secret = a.kind === "type" ? secretClassOf(f) : null;
  if (secret !== null) {
    hard = "secret";
    reasons.push(secret === "card" ? "typing into a card field" : "typing into a password field");
  }
  if (a.kind === "click" && PAYMENT_RE.test(f?.name ?? "")) {
    hard ??= "payment";
    reasons.push(`a payment control (“${(f?.name ?? "").trim().slice(0, 80)}”)`);
  }
  // The sites the act touches: the tab's, then where it navigates — the URL
  // opened, a link's href, or — when it submits — its form's action (the
  // classic exfiltration post, §4 layer 4).
  const submits = (a.kind === "click" && f?.submits === true) || (a.kind === "type" && a.submit);
  const urls =
    a.kind === "open"
      ? [a.targetUrl ?? ""]
      : [a.page ?? "", f?.href, submits ? f?.formAction : undefined].filter(
          (u): u is string => u !== undefined && u !== "",
        );
  if (a.kind !== "open" && (a.page ?? "") === "") urls.unshift("");
  const keys = urls.map(siteKey);
  const sites = [...new Set(keys.filter((k) => k !== ""))];
  return {
    act: true,
    ...(hard !== undefined ? { hard } : {}),
    ...(secret !== null ? { secret } : {}),
    sites,
    unsited: keys.includes(""),
    reasons,
  };
}
