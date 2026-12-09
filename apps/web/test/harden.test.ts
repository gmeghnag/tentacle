/**
 * docs/feat/web-app-chat.md §10 (H1): the built `index.html` gets SRI on every
 * script / stylesheet / modulepreload and the CSP meta; any inline script or
 * style fails the build; the build digest is stable and byte-sensitive.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CSP, buildDigest, harden, sriOf } from "../build/harden.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const js = enc("console.log(1)");
const css = enc("body{color:black}");
const vendor = enc("export const v=1");
const files = new Map<string, Uint8Array>([
  ["assets/index-abc.js", js],
  ["assets/index-abc.css", css],
  ["assets/vendor-def.js", vendor],
  ["index.html", enc("<html></html>")],
]);
const sha384 = (b: Uint8Array) => `sha384-${createHash("sha384").update(b).digest("base64")}`;

const fixture = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>tentacle</title>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-def.js">
    <link rel="stylesheet" crossorigin href="/assets/index-abc.css">
  </head>
  <body><div id="root"></div></body>
</html>`;

describe("harden", () => {
  test("the policy is the plan's, with the official relay as the only connect-src", () => {
    expect(CSP).toBe(
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src wss://relay.tentacle.so; base-uri 'none'; form-action 'none'",
    );
  });

  test("'wasm-unsafe-eval' only in script-src (WebAssembly compile), never JS eval", () => {
    const directives = CSP.split("; ");
    expect(directives.filter((d) => d.includes("'wasm-unsafe-eval'"))).toEqual([
      "script-src 'self' 'wasm-unsafe-eval'",
    ]);
    expect(CSP.includes("'unsafe-eval'")).toBe(false);
    expect(CSP.includes("'unsafe-inline'")).toBe(false);
  });

  test("the Caddy header IS the CSP + frame-ancestors (the two can no longer drift)", () => {
    const caddy = readFileSync(join(import.meta.dir, "../deploy/Caddyfile.web"), "utf8");
    const headers = [...caddy.matchAll(/Content-Security-Policy\s+"([^"]*)"/g)].map((m) => m[1]);
    expect(headers).toEqual([`${CSP}; frame-ancestors 'none'`]);
  });

  test("integrity on every script / modulepreload / stylesheet, with the right sha384", () => {
    const out = harden({ html: fixture, files });
    expect(sriOf(js)).toBe(sha384(js));
    expect(out).toContain(
      `src="/assets/index-abc.js" integrity="${sha384(js)}" crossorigin="anonymous"`,
    );
    expect(out).toContain(
      `href="/assets/vendor-def.js" integrity="${sha384(vendor)}" crossorigin="anonymous"`,
    );
    expect(out).toContain(
      `href="/assets/index-abc.css" integrity="${sha384(css)}" crossorigin="anonymous"`,
    );
    expect(out.match(/crossorigin/g)?.length).toBe(3);
  });

  test("the CSP meta comes right after the charset (before any script)", () => {
    const out = harden({ html: fixture, files });
    const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
    expect(out).toContain(meta);
    expect(out.indexOf(meta)).toBeLessThan(out.indexOf("<script"));
    expect(out.indexOf(meta)).toBeGreaterThan(out.indexOf("charset"));
  });

  test("an inline script, a <style> or a style= attribute fails the build", () => {
    const bad = [
      fixture.replace("</head>", "<script>alert(1)</script></head>"),
      fixture.replace("</head>", "<style>body{}</style></head>"),
      fixture.replace('<div id="root">', '<div id="root" style="color:red">'),
    ];
    for (const html of bad) {
      expect(() => harden({ html, files })).toThrow();
    }
  });

  test("a reference to a file that is not in dist fails (never shipped unhashed)", () => {
    const html = fixture.replace("/assets/index-abc.js", "/assets/missing.js");
    expect(() => harden({ html, files })).toThrow();
    const remote = fixture.replace("/assets/index-abc.js", "https://cdn.example.com/x.js");
    expect(() => harden({ html: remote, files })).toThrow();
  });

  test("the digest is stable for the same files and changes when one byte does", () => {
    const a = buildDigest(files);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    const reordered = new Map([...files].reverse());
    expect(buildDigest(reordered)).toBe(a);
    const changed = new Map(files);
    changed.set("assets/index-abc.js", enc("console.log(2)"));
    expect(buildDigest(changed)).not.toBe(a);
    const renamed = new Map(files);
    renamed.delete("assets/index-abc.js");
    renamed.set("assets/index-abd.js", js);
    expect(buildDigest(renamed)).not.toBe(a);
  });
});
