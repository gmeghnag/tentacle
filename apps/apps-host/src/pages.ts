/**
 * What the host serves besides an app's own bytes (pure): the fixed templates of
 * its pages, their headers, the headers every app gets, and who reaches a live
 * app's tunnel. An app is served as it is: no notice page stands before it
 * (docs/fix/apps-down-on-exit.md S5).
 */
import { createHash } from "node:crypto";
import { isAppId } from "@tentacle/protocol";
import type { View } from "./host-core.ts";
import type { HeaderReader } from "./signed-request.ts";

export interface Page {
  readonly body: string;
  readonly headers: Record<string, string>;
}

export interface PagesConfig {
  readonly domain: string;
  readonly abuseEmail: string;
  readonly termsUrl: string;
}

export type NoticeKind = Exclude<View["kind"], "app" | "live">;

// ── live apps (docs/feat/session-apps-container-ports.md OD7, OD10) ─────────

export type LiveGate = "app" | "forbidden";

/**
 * Who reaches a live app's tunnel: a request this very origin started
 * (`Sec-Fetch-Site: same-origin`), a top-level navigation to it, a `GET` /
 * `HEAD` from a client that sends no Fetch Metadata — or a WebSocket handshake
 * with none whose `Origin` is the app's own (browsers always send `Origin`
 * there, not all send Fetch Metadata). Another origin's subresource or write is
 * refused: fails closed.
 */
export function liveVisitorGate(
  headers: HeaderReader,
  request: { readonly method: string; readonly upgrade: boolean; readonly origin: string },
): LiveGate {
  const site = headers.get("sec-fetch-site");
  if (site === "same-origin") {
    return "app";
  }
  if (request.upgrade) {
    return site === null && headers.get("origin") === request.origin ? "app" : "forbidden";
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return "forbidden";
  }
  const navigation =
    headers.get("sec-fetch-mode") === "navigate" && headers.get("sec-fetch-dest") === "document";
  return site === null || navigation ? "app" : "forbidden";
}

/** Dropped from a request or a response that crosses the tunnel. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const hopByHop = (name: string): boolean => HOP_BY_HOP.has(name) || name.startsWith("proxy-");

/**
 * A visitor's headers as the publisher gets them: without hop-by-hop headers,
 * the visitor's address and the WebSocket handshake's own.
 */
export function liveRequestHeaders(headers: Iterable<[string, string]>): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (
      !hopByHop(lower) &&
      lower !== "host" &&
      lower !== "forwarded" &&
      !lower.startsWith("x-forwarded-") &&
      lower !== "x-real-ip" &&
      !lower.startsWith("sec-websocket-")
    ) {
      out.push([lower, value]);
    }
  }
  return out;
}

/** Forced on every response of a live app (OD10). */
const LIVE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": ["camera", "microphone", "geolocation", "payment", "usb"]
    .map((feature) => `${feature}=()`)
    .join(", "),
} as const;

/** A cookie that would reach beyond this app's own host. */
const hasDomain = (cookie: string): boolean => /;\s*domain\s*=/i.test(cookie);

/**
 * The publisher's response headers as the visitor gets them. The service's own
 * (its CSP included) pass; hop-by-hop ones, cookies with a `Domain` and the
 * forced three do not. `head`: a `HEAD` answer keeps its `Content-Length`.
 */
export function liveResponseHeaders(
  headers: readonly (readonly [string, string])[],
  head: boolean,
): [string, string][] {
  const forced = new Set(Object.keys(LIVE_HEADERS).map((name) => name.toLowerCase()));
  const out: [string, string][] = [];
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (
      hopByHop(lower) ||
      forced.has(lower) ||
      (lower === "content-length" && !head) ||
      (lower === "set-cookie" && hasDomain(value)) ||
      lower.startsWith("sec-websocket-")
    ) {
      continue;
    }
    out.push([name, value]);
  }
  return [...out, ...Object.entries(LIVE_HEADERS)];
}

export const REPORT_REASONS = ["phishing", "malware", "illegal", "other"] as const;
export const REPORT_DETAILS_MAX = 2000;
export const REPORT_CONTACT_MAX = 200;

/** Network off; the page can only tighten this with a `<meta>`. */
const APP_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "sandbox allow-scripts allow-modals allow-same-origin",
].join("; ");

const PERMISSIONS_POLICY = [
  "camera",
  "microphone",
  "geolocation",
  "payment",
  "usb",
  "serial",
  "hid",
  "bluetooth",
  "display-capture",
  "publickey-credentials-get",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

/** On every response the host makes. */
export const COMMON_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
} as const;

export function appResponseHeaders(): Record<string, string> {
  return {
    ...COMMON_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": APP_CSP,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
  };
}

/**
 * The mascot (`apps/mobile/src/mascot-scenes.ts` `MASCOT_BITMAP`, cyan palette),
 * drawn as one inline SVG of merged runs: no image request, nothing to hash.
 */
const MASCOT_ROWS = [
  "..KKKKK..",
  ".KSFFFSK.",
  "KSFFFFFSK",
  "KFEFFFEFK",
  "KFEFFFEFK",
  "KBBFSFBBK",
  ".KFFFFFK.",
  "KSSKSKSSK",
  ".KK.K.KK.",
];
const MASCOT_CYAN: Record<string, string> = {
  K: "#0E8AA8",
  E: "#083A47",
  F: "#5FE0F2",
  S: "#3FCFE6",
  B: "#B7F3FB",
};

function mascotSvg(): string {
  const rects: string[] = [];
  MASCOT_ROWS.forEach((row, y) => {
    for (const match of row.matchAll(/([KEFSB])\1*/g)) {
      const tone = match[1] ?? "K";
      rects.push(
        `<rect x="${match.index}" y="${y}" width="${match[0].length}" height="1" fill="${MASCOT_CYAN[tone]}"/>`,
      );
    }
  });
  return `<svg class="logo" viewBox="0 0 9 9" width="26" height="26" shape-rendering="crispEdges" aria-hidden="true" focusable="false">${rects.join("")}</svg>`;
}

const MASCOT = mascotSvg();

const STYLE = `
:root {
  color-scheme: light dark;
  --bg: #f6f4f9;
  --fg: #231a30;
  --muted: #62586f;
  --line: #d9d2e3;
  --field: #ffffff;
  --accent: #5b2a86;
  --on-accent: #ffffff;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, system-ui, Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #17131d;
    --fg: #ece7f3;
    --muted: #a99fb8;
    --line: #3a3248;
    --field: #1f1928;
    --accent: #c9a6f2;
    --on-accent: #1d1030;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--bg);
  color: var(--fg);
  font: 16px/1.6 var(--sans);
  -webkit-font-smoothing: antialiased;
  padding: max(2rem, env(safe-area-inset-top)) max(1.5rem, env(safe-area-inset-right)) max(2rem, env(safe-area-inset-bottom)) max(1.5rem, env(safe-area-inset-left));
  display: flex;
  justify-content: center;
}
main { width: 100%; max-width: 26rem; margin-top: clamp(1rem, 9vh, 6rem); }
.brand { display: flex; align-items: center; gap: .6rem; margin: 0 0 2.5rem; font-size: .9375rem; font-weight: 600; letter-spacing: .01em; color: var(--muted); }
.logo { display: block; flex: none; }
h1 { margin: 0 0 1rem; font-size: 1.75rem; line-height: 1.2; font-weight: 650; letter-spacing: -.02em; }
p { margin: 0 0 1rem; color: var(--muted); }
p.lead { color: var(--fg); font-size: 1.0625rem; }
p strong { color: var(--fg); font-weight: 650; }
a { color: var(--accent); text-underline-offset: .2em; }
a:hover { text-decoration-thickness: 2px; }
code, .mono { font-family: var(--mono); font-size: .875em; }
button { font: inherit; font-weight: 600; letter-spacing: .005em; min-height: 2.75rem; padding: .6rem 1.5rem; border: 0; border-radius: .6rem; background: var(--accent); color: var(--on-accent); cursor: pointer; width: 100%; -webkit-appearance: none; appearance: none; }
button:hover { filter: brightness(1.08); }
button:active { filter: brightness(.94); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
.actions { margin: 1.75rem 0 1rem; }
.quiet { display: inline-flex; align-items: center; min-height: 2.75rem; font-size: .9375rem; }
.foot { margin-top: 1.5rem; padding-top: 1.25rem; border-top: 1px solid var(--line); font-size: .875rem; color: var(--muted); }
.foot p { font-size: inherit; margin: 0 0 .25rem; }
label { display: block; margin: 0 0 1.25rem; font-size: .875rem; font-weight: 600; color: var(--fg); }
label small { font-weight: 400; color: var(--muted); }
input, select, textarea { display: block; width: 100%; margin-top: .4rem; min-height: 2.75rem; padding: .6rem .75rem; font: inherit; font-size: 1rem; font-weight: 400; color: var(--fg); background: var(--field); border: 1px solid var(--line); border-radius: .6rem; }
input[name="app"] { font-family: var(--mono); font-size: .9375rem; }
textarea { resize: vertical; line-height: 1.5; }
input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 3px solid var(--accent); outline-offset: 0; border-color: var(--accent); }
@media (min-width: 700px) {
}
@media (min-width: 640px) {
  main { margin-top: 12vh; }
  h1 { font-size: 2rem; }
  button { width: auto; min-width: 11rem; }
}
`;

const sha256Source = (text: string): string =>
  `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

const STYLE_SOURCE = sha256Source(STYLE);

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, content: string, options: { form?: boolean } = {}): Page {
  const csp = [
    "default-src 'none'",
    `style-src ${STYLE_SOURCE}`,
    `form-action ${options.form === true ? "'self'" : "'none'"}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · tentacle apps</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="brand">${MASCOT}<span>tentacle apps</span></p>
<h1>${title}</h1>
${content}
</main>
</body>
</html>
`;
  return {
    body,
    headers: {
      ...COMMON_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
    },
  };
}

const NOTICES: Record<NoticeKind, [title: string, text: string]> = {
  unknown: ["No such app", "There is no app at this address."],
  taken_down: ["Removed", "This app was removed by the operator."],
  deleted: ["Unpublished", "This app was unpublished by whoever published it."],
  offline: ["Offline", "The tentacle session that published this app is not running."],
  over_limit: [
    "Over its daily limit",
    "This app is over its daily limit. It comes back tomorrow (UTC).",
  ],
  maintenance: ["Temporarily unavailable", "Apps are temporarily unavailable."],
};

export function createPages(config: PagesConfig) {
  const email = escapeHtml(config.abuseEmail);
  const terms = escapeHtml(config.termsUrl);
  const mail = `<a href="mailto:${email}">${email}</a>`;
  /** The id, only when it is one. */
  const safeId = (id: string | undefined): string | undefined =>
    id !== undefined && isAppId(id) ? id : undefined;

  return {
    notice(kind: NoticeKind): Page {
      const [title, text] = NOTICES[kind];
      return page(
        title,
        `<p class="lead">${text}</p>\n<div class="foot"><p>Abuse reports: ${mail}</p></div>`,
      );
    },
    info(): Page {
      return page(
        "tentacle apps",
        `<p class="lead">This service hosts single-page apps published by tentacle users, each at its own address, for as long as the session that published it runs. tentacle does not review them.</p>
<div class="foot"><p>Report abuse: ${mail}</p>
<p><a class="quiet" href="${terms}">Terms</a></p></div>`,
      );
    },
    report(id: string | undefined): Page {
      const app = safeId(id) ?? "";
      const options = REPORT_REASONS.map(
        (reason) => `<option value="${reason}">${reason}</option>`,
      ).join("");
      return page(
        "Report an app",
        `<form method="post" action="/v1/report">
<label>App id <input name="app" required maxlength="16" value="${app}" autocapitalize="none" autocomplete="off" spellcheck="false"></label>
<label>Reason <select name="reason">${options}</select></label>
<label>Details <textarea name="details" rows="5" maxlength="${REPORT_DETAILS_MAX}"></textarea></label>
<label>Contact <small>(optional)</small> <input name="contact" maxlength="${REPORT_CONTACT_MAX}"></label>
<div class="actions"><button type="submit">Send report</button></div>
</form>
<div class="foot"><p>The report, your address and the time are kept for up to 30 days. You can also write to ${mail}.</p></div>`,
        { form: true },
      );
    },
    thanks(): Page {
      return page("Report received", `<p class="lead">Thank you. A person will look at it.</p>`);
    },
    reportRefused(): Page {
      return page(
        "Report not saved",
        `<p class="lead">We could not take your report now. Write to ${mail}.</p>`,
      );
    },
  };
}

export type Pages = ReturnType<typeof createPages>;
