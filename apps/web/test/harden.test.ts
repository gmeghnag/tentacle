/**
 * docs/feat/web-app-chat.md §10 (H1): the built `index.html` gets SRI on every
 * script / stylesheet / modulepreload and the CSP meta; any inline script or
 * style fails the build; the build digest is stable and byte-sensitive.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SCENE3D_RENDERER_PATH, scene3dPageInfo } from "@tentacle/core";
import { RENDERER_PAGE_PATH } from "../../mobile/src/diagram-renderer-page.ts";
import {
  buildDigest,
  diagramCspHashes,
  harden,
  scene3dCspHashes,
  sriOf,
  webCsp,
} from "../build/harden.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const page = readFileSync(join(ROOT, SCENE3D_RENDERER_PATH), "utf8");
const hashes = scene3dCspHashes(page);
const diagramPage = readFileSync(join(ROOT, RENDERER_PAGE_PATH), "utf8");
const dHashes = diagramCspHashes(diagramPage);
const CSP = webCsp(hashes, dHashes);
const DSCRIPTS = dHashes.scripts.join(" ");
const b64sha = (s: string) => createHash("sha256").update(s, "utf8").digest("base64");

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

describe("the scene3d page's CSP hashes (docs/feat/web-scene3d-view.md OD2)", () => {
  const js = page.slice(page.indexOf("<script>") + 8, page.lastIndexOf("</script>"));
  const pageCss = page.slice(page.indexOf("<style>") + 7, page.indexOf("</style>"));

  test("the script hash IS the page header's sha256, as base64; the style hash is its CSS's", () => {
    const sha = scene3dPageInfo(page)?.sha ?? "missing";
    expect(hashes.script).toBe(`'sha256-${Buffer.from(sha, "hex").toString("base64")}'`);
    expect(hashes.script).toBe(`'sha256-${b64sha(js)}'`);
    expect(hashes.style).toBe(`'sha256-${b64sha(pageCss)}'`);
  });

  test("a page whose script was altered under an unchanged header fails", () => {
    const edited = page.replace("<script>", "<script>void 0;");
    expect(() => scene3dCspHashes(edited)).toThrow(/header/);
  });

  test("two scripts, no script, two styles or no style fails; so does a page with no header", () => {
    const bad = [
      page.replace("</body>", "<script>1</script></body>"),
      page.replace(/<script>[\s\S]*<\/script>/, ""),
      page.replace("</head>", "<style>a{}</style></head>"),
      page.replace(/<style>[\s\S]*?<\/style>/, ""),
      page.slice(page.indexOf("<html>")),
    ];
    for (const p of bad) expect(() => scene3dCspHashes(p)).toThrow();
  });
});

describe("the diagram page's CSP hashes (docs/feat/web-inline-visuals.md OD3)", () => {
  const bodies = [...diagramPage.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "");

  test("one exact hash per inline script (mermaid, driver), no style hash", () => {
    expect(bodies.length).toBe(2);
    expect(dHashes.scripts).toEqual([
      `'sha256-${b64sha(bodies[0] ?? "")}'`,
      `'sha256-${b64sha(bodies[1] ?? "")}'`,
    ]);
  });

  test("a hand-edited driver, a third script or a style element fails", () => {
    expect(() =>
      diagramCspHashes(diagramPage.replace("(function () {", "(function () { void 0;")),
    ).toThrow(/driver/);
    expect(() =>
      diagramCspHashes(diagramPage.replace("</body>", "<script>1</script></body>")),
    ).toThrow(/not two/);
    expect(() =>
      diagramCspHashes(diagramPage.replace("</head>", "<style>a{}</style></head>")),
    ).toThrow(/style/);
  });
});

describe("harden", () => {
  test("the policy is the plan's, with the official relay as the only connect-src", () => {
    expect(CSP).toBe(
      `default-src 'none'; script-src 'self' 'wasm-unsafe-eval' ${hashes.script} ${DSCRIPTS}; style-src 'self' ${hashes.style}; img-src 'self' data:; media-src blob:; connect-src wss://relay.tentacle.so; base-uri 'none'; form-action 'none'`,
    );
  });

  test("media plays ONLY from the page's own blob: URLs (session-video SV3): no remote media", () => {
    const media = CSP.split("; ").filter((d) => d.startsWith("media-src"));
    expect(media).toEqual(["media-src blob:"]);
  });

  test("'wasm-unsafe-eval' only in script-src (WebAssembly compile), never JS eval or unsafe-inline", () => {
    const directives = CSP.split("; ");
    expect(directives.filter((d) => d.includes("'wasm-unsafe-eval'"))).toEqual([
      `script-src 'self' 'wasm-unsafe-eval' ${hashes.script} ${DSCRIPTS}`,
    ]);
    expect(CSP.includes("'unsafe-eval'")).toBe(false);
    expect(CSP.includes("'unsafe-inline'")).toBe(false);
  });

  test("the Caddy header IS the CSP + frame-ancestors (the two can no longer drift)", () => {
    const caddy = readFileSync(join(import.meta.dir, "../deploy/Caddyfile.web"), "utf8");
    const headers = [...caddy.matchAll(/Content-Security-Policy\s+"([^"]*)"/g)].map((m) => m[1]);
    const expected = `${CSP}; frame-ancestors 'none'`;
    // The page was regenerated: paste this line into deploy/Caddyfile.web.
    if (headers[0] !== expected) console.error(`Content-Security-Policy "${expected}"`);
    expect(headers).toEqual([expected]);
  });

  test("integrity on every script / modulepreload / stylesheet, with the right sha384", () => {
    const out = harden({ html: fixture, files, csp: CSP });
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
    const out = harden({ html: fixture, files, csp: CSP });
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
      expect(() => harden({ html, files, csp: CSP })).toThrow();
    }
  });

  test("a reference to a file that is not in dist fails (never shipped unhashed)", () => {
    const html = fixture.replace("/assets/index-abc.js", "/assets/missing.js");
    expect(() => harden({ html, files, csp: CSP })).toThrow();
    const remote = fixture.replace("/assets/index-abc.js", "https://cdn.example.com/x.js");
    expect(() => harden({ html: remote, files, csp: CSP })).toThrow();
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
