/**
 * H1 build hardening (docs/feat/web-app-chat.md §10), pure: given Vite's
 * `dist/index.html` and the bytes of every `dist/` file, add Subresource
 * Integrity to every `<script src>`, `<link rel="stylesheet">` and
 * `<link rel="modulepreload">`, inject the CSP `<meta>` right after the
 * charset, and FAIL on any inline `<script>`, `<style>` or `style=` — they
 * would need `'unsafe-inline'`. A reference to a file that is not in `dist/`
 * (or to another origin) fails too: nothing ships unhashed.
 *
 * `buildDigest` is the reproducible-build fingerprint: sha256 over the sorted
 * `(relative path, sha256(file))` list, printed and checked by `web:build --verify`.
 */
import { createHash } from "node:crypto";
import { scene3dPageInfo } from "@tentacle/core";
import { WEB_MAILBOX_RELAY_URL } from "@tentacle/protocol";
import { DIAGRAM_DRIVER } from "../../mobile/src/diagram-renderer-page.ts";

/** The CSP sources that admit the scene3d page's ONE inline script and ONE inline style. */
export interface Scene3dCspHashes {
  /** `'sha256-…'` of the page's bundle (its header's sha, as base64). */
  readonly script: string;
  /** `'sha256-…'` of the page's CSS. */
  readonly style: string;
}

/**
 * The scene3d viewer page's two hash sources (docs/feat/web-scene3d-view.md OD2):
 * the page runs in a sandboxed `srcdoc` frame, which INHERITS this page's CSP, so
 * its one inline `<script>` and one inline `<style>` are admitted by their exact
 * sha256 — never `'unsafe-inline'`. Fails on zero or several of either, and when
 * the script's hash is not the one its header names (a hand-edited page).
 */
export function scene3dCspHashes(page: string): Scene3dCspHashes {
  const js = onlyElement(page, "script");
  const css = onlyElement(page, "style");
  const sha = scene3dPageInfo(page)?.sha;
  if (sha === undefined) fail("the scene3d page has no header");
  const digest = createHash("sha256").update(js, "utf8").digest();
  if (digest.toString("hex") !== sha) {
    fail("the scene3d page's script is not the bundle its header names (regenerate the page)");
  }
  const styleDigest = createHash("sha256").update(css, "utf8").digest("base64");
  return {
    script: `'sha256-${digest.toString("base64")}'`,
    style: `'sha256-${styleDigest}'`,
  };
}

/** The diagram renderer page's script sources: the mermaid bundle and the driver; it has no `<style>`. */
export interface DiagramCspHashes {
  /** `'sha256-…'` of each of the page's two inline `<script>` bodies, in page order. */
  readonly scripts: readonly [string, string];
}

/**
 * The diagram renderer page's hash sources (docs/feat/web-inline-visuals.md OD3):
 * like the scene3d page it runs in a sandboxed `srcdoc` frame that inherits this
 * page's CSP, so each inline script is admitted by its exact sha256. The page is
 * `rendererPage`'s: the mermaid bundle, then THE driver (`DIAGRAM_DRIVER`, which
 * must be byte-equal, so a hand-edited driver fails here); no `<style>`.
 */
export function diagramCspHashes(page: string): DiagramCspHashes {
  const opens = page.match(/<script\b/gi) ?? [];
  const closes = page.match(/<\/script\b/gi) ?? [];
  if (opens.length !== 2 || closes.length !== 2) {
    fail(`the diagram page has ${opens.length} <script> elements, not two`);
  }
  if (/<style\b/i.test(page)) fail("the diagram page has a <style> element");
  const bodies = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "");
  const [lib, driver] = bodies;
  if (lib === undefined || driver === undefined || bodies.length !== 2) {
    fail("the diagram page's scripts are not bare elements");
  }
  if (driver !== DIAGRAM_DRIVER) {
    fail("the diagram page's driver is not DIAGRAM_DRIVER (regenerate the page)");
  }
  const of = (body: string) =>
    `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;
  return { scripts: [of(lib), of(driver)] };
}

/** The text of the page's ONE bare `<tag>…</tag>` element (fails on 0 or ≥2 of the tag). */
function onlyElement(page: string, tag: "script" | "style"): string {
  const opens = page.match(new RegExp(`<${tag}\\b`, "gi")) ?? [];
  const closes = page.match(new RegExp(`</${tag}\\b`, "gi")) ?? [];
  if (opens.length !== 1 || closes.length !== 1) {
    fail(`the scene3d page has ${opens.length} <${tag}> elements, not one`);
  }
  const start = page.indexOf(`<${tag}>`);
  const end = page.indexOf(`</${tag}>`);
  if (start < 0 || end < start) fail(`the scene3d page's <${tag}> is not a bare element`);
  return page.slice(start + tag.length + 2, end);
}

/**
 * The page's policy: everything from itself, sockets only to the official relay.
 * `'wasm-unsafe-eval'` lets the page compile the PQ fallback module
 * (docs/feat/web-pq-wasm.md Design 5) and the scene3d frame's Rapier: WebAssembly
 * only, never JS `eval`. The scene3d page's two exact hashes (`scene3dCspHashes`).
 * The Caddy header repeats this (`deploy/Caddyfile.web`), pinned equal by a test.
 */
export function webCsp(hashes: Scene3dCspHashes, diagram: DiagramCspHashes): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' ${hashes.script} ${diagram.scripts.join(" ")}`,
    `style-src 'self' ${hashes.style}`,
    "img-src 'self' data:",
    // A presented video/audio plays from a data: URI of the page's own
    // sha-verified bytes (docs/feat/session-video.md SV3; no object URL, OD12) — never a remote URL.
    "media-src data:",
    `connect-src ${WEB_MAILBOX_RELAY_URL}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export function sriOf(bytes: Uint8Array): string {
  return `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
}

function fail(message: string): never {
  throw new Error(`web build hardening: ${message}`);
}

function fileFor(url: string, files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  if (!url.startsWith("/") || url.startsWith("//")) {
    fail(`${url} is not a same-origin path`);
  }
  const bytes = files.get(url.slice(1));
  if (bytes === undefined) {
    fail(`${url} is referenced but not in dist/`);
  }
  return bytes;
}

/** The tag with its `crossorigin` / `integrity` replaced by ours, after `attr="url"`. */
function withSri(
  tag: string,
  attr: "src" | "href",
  files: ReadonlyMap<string, Uint8Array>,
): string {
  const match = tag.match(new RegExp(`\\s${attr}="([^"]*)"`));
  if (match === null || match[1] === undefined) {
    fail(`a tag without ${attr}: ${tag}`);
  }
  const url = match[1];
  const sri = sriOf(fileFor(url, files));
  const cleaned = tag
    .replace(/\scrossorigin(="[^"]*")?(?=[\s>/])/g, "")
    .replace(/\sintegrity="[^"]*"/g, "");
  return cleaned.replace(
    `${attr}="${url}"`,
    `${attr}="${url}" integrity="${sri}" crossorigin="anonymous"`,
  );
}

export function harden(input: {
  readonly html: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** `webCsp(...)`. */
  readonly csp: string;
}): string {
  const { html, files, csp } = input;
  if (/<style[\s>]/i.test(html)) fail("an inline <style> element");
  if (/\sstyle\s*=/i.test(html)) fail("an inline style= attribute");
  if (/http-equiv="Content-Security-Policy"/i.test(html)) fail("a CSP meta is already present");
  let out = html.replace(/<script\b[^>]*>/gi, (tag) => {
    if (!/\ssrc="/.test(tag)) fail(`an inline <script>: ${tag}`);
    return withSri(tag, "src", files);
  });
  out = out.replace(/<link\b[^>]*>/gi, (tag) => {
    const rel = tag.match(/\srel="([^"]*)"/)?.[1];
    return rel === "stylesheet" || rel === "modulepreload" ? withSri(tag, "href", files) : tag;
  });
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  const charset = out.match(/<meta charset="[^"]*"\s*\/?>/i);
  if (charset === null || charset.index === undefined)
    fail("no <meta charset> to put the CSP after");
  const at = charset.index + charset[0].length;
  return `${out.slice(0, at)}\n    ${meta}${out.slice(at)}`;
}

export function buildDigest(files: ReadonlyMap<string, Uint8Array>): string {
  const lines = [...files]
    .map(([path, bytes]) => `${path}\0${createHash("sha256").update(bytes).digest("hex")}`)
    .sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}
