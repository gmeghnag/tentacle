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
import { WEB_MAILBOX_RELAY_URL } from "@tentacle/protocol";

/**
 * The page's policy: everything from itself, sockets only to the official relay.
 * `'wasm-unsafe-eval'` lets the page compile the PQ fallback module
 * (docs/feat/web-pq-wasm.md Design 5): WebAssembly only, never JS `eval`. The
 * Caddy header repeats this (`deploy/Caddyfile.web`), pinned equal by a test.
 */
export const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  `connect-src ${WEB_MAILBOX_RELAY_URL}`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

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
}): string {
  const { html, files } = input;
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
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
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
