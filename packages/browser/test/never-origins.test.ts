/**
 * The browser plugin's never-read sites (browser-asks-simplify R3-3 / R4-3): the
 * built-in vault list and the matchers live in `@tentacle/browser`; there is NO
 * parser here. Every list is parsed by core's `originPatternsOf` (the one parser
 * config validates with), so an entry can never be read two ways.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { originPatternsOf, parseOriginPattern } from "../../core/src/origin-pattern.ts";
import {
  BROWSER_NEVER_ORIGINS_DEFAULTS,
  NEVER_PAGE_MESSAGE,
  neverOrigin,
  neverTrafficUrl,
  trafficOriginOf,
} from "../src/index.ts";

const defaults = originPatternsOf(BROWSER_NEVER_ORIGINS_DEFAULTS);

describe("the built-in list goes through core's parser", () => {
  test("every default parses, none is dropped", () => {
    // Mutation: a default the parser refuses → silently unprotected → red.
    expect(defaults.length).toBe(BROWSER_NEVER_ORIGINS_DEFAULTS.length);
    expect(neverOrigin("https://vault.bitwarden.com/#/vault", defaults)).toBe(true);
    expect(neverOrigin("https://my.1password.com/", defaults)).toBe(true);
  });

  test("every entry config accepts is matched for its own host", () => {
    // Mutation: a matcher that reads `port`/`subdomains` differently → red.
    for (const entry of [
      "bank.example",
      "*.corp.example",
      "shop.example:8443",
      "https://Ab.Example.",
    ]) {
      const parsed = parseOriginPattern(entry);
      expect(parsed).not.toBeNull();
      if (parsed === null) continue;
      const host = parsed.subdomains ? `www.${parsed.host}` : parsed.host;
      const port = parsed.port !== undefined ? `:${parsed.port}` : "";
      expect(neverOrigin(`https://${host}${port}/x`, [parsed])).toBe(true);
    }
  });

  test("the package has no parser and depends on no @tentacle package", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
    expect(Object.keys(pkg.dependencies ?? {}).filter((d) => d.startsWith("@tentacle/"))).toEqual(
      [],
    );
    const src = readFileSync(join(import.meta.dir, "..", "src", "never-origins.ts"), "utf8");
    expect(src).not.toMatch(/function\s+parse/);
    expect(src).not.toMatch(/from\s+"@tentacle\//);
  });
});

test("the refusal names the browser's key, never a desktop one", () => {
  // Mutation: keep «desktop.neverCaptureOrigins» in the words → red.
  expect(NEVER_PAGE_MESSAGE).toBe(
    "this site is never read, captured or controlled (password manager; browser.neverCaptureOrigins)",
  );
});

describe("neverOrigin", () => {
  test("an exact host matches, a subdomain of it does not", () => {
    expect(neverOrigin("https://vault.bitwarden.com/#/vault", defaults)).toBe(true);
    expect(neverOrigin("https://sub.vault.bitwarden.com/", defaults)).toBe(false);
  });

  test("a wildcard matches subdomains only, never the bare host", () => {
    expect(neverOrigin("https://my.1password.com/", defaults)).toBe(true);
    expect(neverOrigin("https://a.b.1password.com/", defaults)).toBe(true);
    expect(neverOrigin("https://1password.com/", defaults)).toBe(false);
    expect(neverOrigin("https://start.1password.com/", defaults)).toBe(true);
  });

  test("lookalikes never match", () => {
    for (const url of [
      "https://vault.bitwarden.com.evil.test/",
      "https://evilbitwarden.com/",
      "https://vault.bitwarden.co/",
      "https://evil.test/?next=https://vault.bitwarden.com/",
    ]) {
      expect(neverOrigin(url, defaults)).toBe(false);
    }
  });

  test("userinfo names the real host, not the user", () => {
    expect(neverOrigin("https://vault.bitwarden.com@evil.test/", defaults)).toBe(false);
    expect(neverOrigin("https://evil.test@vault.bitwarden.com/", defaults)).toBe(true);
  });

  test("http and https both count; a port matches only when pinned", () => {
    expect(neverOrigin("http://vault.bitwarden.com/", defaults)).toBe(true);
    expect(neverOrigin("https://vault.bitwarden.com:8443/", defaults)).toBe(true);
    const pinned = [parseOriginPattern("vault.example:8443")].filter((p) => p !== null);
    expect(neverOrigin("https://vault.example:8443/", pinned)).toBe(true);
    expect(neverOrigin("https://vault.example/", pinned)).toBe(false);
    expect(neverOrigin("https://vault.example:443/", pinned)).toBe(false);
  });

  test("a non-http(s) URL and a non-URL are never an origin match", () => {
    expect(neverOrigin("chrome://settings", defaults)).toBe(false);
    expect(neverOrigin("not a url", defaults)).toBe(false);
  });
});

describe("neverTrafficUrl (review round 1, finding 2)", () => {
  test("a vault WebSocket is the same site: ws/wss match the list", () => {
    expect(neverTrafficUrl("wss://vault.bitwarden.com/socket", defaults)).toBe(true);
    expect(neverTrafficUrl("ws://vault.bitwarden.com/socket", defaults)).toBe(true);
    expect(neverTrafficUrl("wss://example.test/socket", defaults)).toBe(false);
    expect(neverTrafficUrl("https://vault.bitwarden.com/", defaults)).toBe(true);
    expect(neverTrafficUrl("chrome-extension://abc/vault.html", defaults)).toBe(false);
  });
});

test("the message never matches the browser tools' CLOSED_TAB wording", () => {
  expect(NEVER_PAGE_MESSAGE).not.toMatch(/not one of this session's tabs|the user closed this tab/);
});

// Review round 3: the hub remembers only what the match needs.
describe("trafficOriginOf", () => {
  test("http(s) and ws(s) URLs keep only scheme, host and port", () => {
    expect(trafficOriginOf("https://Vault.Example:8443/a/b?c=1#d")).toBe(
      "https://vault.example:8443",
    );
    expect(trafficOriginOf("wss://vault.example/socket")).toBe("wss://vault.example");
  });

  test("a huge URL is not retained, and other schemes keep nothing", () => {
    const big = `https://vault.example/${"x".repeat(900_000)}`;
    expect(trafficOriginOf(big).length).toBeLessThan(40);
    expect(trafficOriginOf(`data:text/plain;base64,${"A".repeat(900_000)}`)).toBe("");
    expect(trafficOriginOf("blob:https://vault.example/uuid")).toBe("");
    expect(trafficOriginOf("not a url")).toBe("");
  });

  test("the origin matches exactly what the full URL matched", () => {
    const own = parseOriginPattern("vault.example");
    const patterns = own === null ? defaults : [...defaults, own];
    for (const url of [
      "https://vault.example/x?y",
      "wss://vault.example/s",
      "http://other.test/",
    ]) {
      expect(neverTrafficUrl(trafficOriginOf(url), patterns)).toBe(neverTrafficUrl(url, patterns));
    }
  });
});
