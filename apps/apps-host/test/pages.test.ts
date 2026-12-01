import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as module from "../src/pages.ts";
import { type Page, appResponseHeaders, createPages } from "../src/pages.ts";

const ID = "abcdefghijklmnop";
const CONFIG = {
  domain: "apps.example.so",
  abuseEmail: `abuse+"<x>&'@example.so`,
  termsUrl: "https://example.so/terms?a=1&b=2",
};
const ESCAPED_EMAIL = "abuse+&quot;&lt;x&gt;&amp;&#39;@example.so";

const pages = createPages(CONFIG);
const all: [string, Page][] = [
  ["unknown", pages.notice("unknown")],
  ["taken_down", pages.notice("taken_down")],
  ["deleted", pages.notice("deleted")],
  ["offline", pages.notice("offline")],
  ["over_limit", pages.notice("over_limit")],
  ["maintenance", pages.notice("maintenance")],
  ["info", pages.info()],
  ["report", pages.report(ID)],
  ["report-empty", pages.report(undefined)],
  ["thanks", pages.thanks()],
  ["report-refused", pages.reportRefused()],
];

const hashOf = (text: string): string =>
  `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

/** The inline blocks of one tag, exactly as the browser hashes them. */
function inline(body: string, tag: "style" | "script"): string[] {
  return [...body.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map(
    (m) => m[1] ?? "",
  );
}

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split(";").map((part) => {
      const [name, ...rest] = part.trim().split(/\s+/);
      return [name ?? "", rest.join(" ")];
    }),
  );
}

describe("no interstitial (docs/fix/apps-down-on-exit.md S5)", () => {
  test("the host has no warning page, no framed copy and no visitor gate for one", () => {
    expect(Object.keys(pages)).not.toContain("warning");
    expect(Object.keys(pages)).not.toContain("liveWarning");
    for (const gone of [
      "visitorView",
      "FRAME_PATH",
      "isFrameRequest",
      "framedAppResponseHeaders",
    ]) {
      expect(Object.keys(module)).not.toContain(gone);
    }
  });
});

describe("app response headers", () => {
  test("exactly this set", () => {
    expect(appResponseHeaders()).toEqual({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; sandbox allow-scripts allow-modals allow-same-origin",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Permissions-Policy":
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), display-capture=(), publickey-credentials-get=()",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "no-store",
    });
  });

  test("each directive that closes a way out", () => {
    const csp = directives(appResponseHeaders()["Content-Security-Policy"] ?? "");
    for (const name of [
      "default-src",
      "connect-src",
      "form-action",
      "frame-src",
      "child-src",
      "worker-src",
      "manifest-src",
      "object-src",
      "base-uri",
      "frame-ancestors",
    ]) {
      expect([name, csp.get(name)]).toEqual([name, "'none'"]);
    }
    expect(csp.get("sandbox")).toBe("allow-scripts allow-modals allow-same-origin");
  });
});

describe("host pages", () => {
  test("every page is uncached, unindexed, cookie-free and default-src 'none'", () => {
    for (const [name, page] of all) {
      expect([name, page.headers["Cache-Control"]]).toEqual([name, "no-store"]);
      expect(page.headers["X-Robots-Tag"]).toBe("noindex, nofollow");
      expect(page.headers["Content-Type"]).toBe("text/html; charset=utf-8");
      expect(page.headers["X-Content-Type-Options"]).toBe("nosniff");
      expect(page.headers["Referrer-Policy"]).toBe("no-referrer");
      expect(Object.keys(page.headers).map((k) => k.toLowerCase())).not.toContain("set-cookie");
      const csp = directives(page.headers["Content-Security-Policy"] ?? "");
      expect(csp.get("default-src")).toBe("'none'");
      expect(csp.get("base-uri")).toBe("'none'");
      expect(csp.get("frame-ancestors")).toBe("'none'");
      expect(page.body).not.toMatch(/set-cookie|document\.cookie/i);
    }
  });

  test("each CSP hash is the hash of the page's own inline style and script", () => {
    for (const [name, page] of all) {
      const csp = directives(page.headers["Content-Security-Policy"] ?? "");
      const styles = inline(page.body, "style");
      const scripts = inline(page.body, "script");
      expect(styles).toHaveLength(1);
      expect([name, csp.get("style-src")]).toEqual([name, styles.map(hashOf).join(" ")]);
      expect([name, csp.get("script-src")]).toEqual([
        name,
        scripts.length === 0 ? undefined : scripts.map(hashOf).join(" "),
      ]);
      expect([name, scripts.length]).toEqual([name, 0]);
      // No inline attribute the CSP would silently block.
      expect(page.body).not.toMatch(/\s(style|onclick|onload|onerror)=/);
    }
  });

  test("form-action 'self' only on the report form", () => {
    for (const [name, page] of all) {
      const csp = directives(page.headers["Content-Security-Policy"] ?? "");
      const isForm = name === "report" || name === "report-empty";
      expect([name, csp.get("form-action")]).toEqual([name, isForm ? "'self'" : "'none'"]);
      expect(page.body.includes("<form")).toBe(isForm);
    }
  });

  test("no external resource and no URL but the configured ones", () => {
    const allowed = [
      "https://apps.example.so/report?app=abcdefghijklmnop",
      "https://example.so/terms?a=1&amp;b=2",
    ];
    for (const [name, page] of all) {
      for (const url of page.body.match(/\b(?:https?:)?\/\/[^\s"'<>]+/g) ?? []) {
        expect(allowed).toContain(url);
      }
      expect(page.body).not.toMatch(/<(img|link|object|embed)\b|<script\s+src|@import|url\(/);
      expect(page.body).not.toContain("<iframe");
      expect(directives(page.headers["Content-Security-Policy"] ?? "").has("frame-src")).toBe(
        false,
      );
    }
  });

  test("every page carries the brand row with the inline mascot, light and dark themes, no network", () => {
    for (const [name, page] of all) {
      expect([name, page.body.includes('<svg class="logo"')]).toEqual([name, true]);
      expect(page.body).toContain("tentacle apps</span>");
      expect(page.body).toContain("prefers-color-scheme: dark");
      expect(page.body).toContain("#5b2a86");
      expect(page.body).toContain("#c9a6f2");
    }
  });

  test("an id that is no id is never interpolated", () => {
    for (const bad of ['"><script>alert(1)</script>', "ABC", ""]) {
      for (const page of [pages.report(bad)]) {
        expect(page.body).not.toContain("alert(1)");
        expect(page.body).not.toContain('value="ABC"');
        expect(page.body).not.toContain("app=ABC");
      }
    }
    expect(pages.report(ID).body).toContain(`value="${ID}"`);
  });

  test("the report form carries the fields the API takes, with their limits", () => {
    const { body } = pages.report(ID);
    expect(body).toContain('method="post" action="/v1/report"');
    for (const value of ["phishing", "malware", "illegal", "other"]) {
      expect(body).toContain(`value="${value}"`);
    }
    expect(body).toMatch(/name="details"[^>]*maxlength="2000"/);
    expect(body).toMatch(/name="contact"[^>]*maxlength="200"/);
    expect(body).toMatch(/name="app"/);
  });

  test("the info page names the abuse address and the terms", () => {
    const { body } = pages.info();
    expect(body).toContain(ESCAPED_EMAIL);
    expect(body).toContain('href="https://example.so/terms?a=1&amp;b=2"');
    expect(pages.reportRefused().body).toContain(ESCAPED_EMAIL);
  });
});
