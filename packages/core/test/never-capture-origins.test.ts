import { describe, expect, test } from "bun:test";
import {
  DEFAULT_NEVER_CAPTURE_ORIGINS,
  NEVER_PAGE_MESSAGE,
  addedOriginEntries,
  neverOrigin,
  neverPage,
  neverPasswordManagerTitle,
  neverTrafficUrl,
  neverTypedAddress,
  parseOriginPattern,
  trafficOriginOf,
} from "../src/never-capture-origins.ts";

const defaults = DEFAULT_NEVER_CAPTURE_ORIGINS.map(parseOriginPattern).filter((p) => p !== null);

describe("parseOriginPattern", () => {
  test("a bare host, a scheme prefix and a port", () => {
    expect(parseOriginPattern("vault.bitwarden.com")).toEqual({
      host: "vault.bitwarden.com",
      subdomains: false,
    });
    expect(parseOriginPattern("https://vault.bitwarden.com")).toEqual({
      host: "vault.bitwarden.com",
      subdomains: false,
    });
    expect(parseOriginPattern("http://vault.bitwarden.com:8443")).toEqual({
      host: "vault.bitwarden.com",
      subdomains: false,
      port: 8443,
    });
  });

  test("case, trailing dot and IDN are normalised", () => {
    expect(parseOriginPattern("Vault.Bitwarden.COM.")).toEqual({
      host: "vault.bitwarden.com",
      subdomains: false,
    });
    expect(parseOriginPattern("münchen.example")).toEqual({
      host: "xn--mnchen-3ya.example",
      subdomains: false,
    });
  });

  test("a wildcard covers the subdomains, not the bare host", () => {
    expect(parseOriginPattern("*.1password.com")).toEqual({
      host: "1password.com",
      subdomains: true,
    });
  });

  test("a path, a bare star, a one-label wildcard and garbage are null", () => {
    for (const bad of [
      "https://vault.bitwarden.com/vault",
      "vault.bitwarden.com/x",
      "*",
      "*.com",
      "*.*.example.com",
      "vault.*.com",
      "",
      "   ",
      "not a host",
      "https://vault.bitwarden.com?x=1",
      "vault.bitwarden.com:0",
      "vault.bitwarden.com:99999",
      "vault.bitwarden.com:http",
      "user@vault.bitwarden.com",
    ]) {
      expect(parseOriginPattern(bad)).toBeNull();
    }
  });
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

describe("neverPage", () => {
  test("an http(s) URL on the list is refused; its title is ignored", () => {
    expect(
      neverPage({ url: "https://vault.bitwarden.com/", title: "An ordinary page" }, defaults),
    ).toBe(true);
    expect(
      neverPage({ url: "https://example.test/", title: "Vaults | Bitwarden Web vault" }, defaults),
    ).toBe(false);
  });

  test("internal pages are refused, except a new tab and a blank page", () => {
    for (const url of [
      "chrome://settings",
      "chrome://settings/passwords",
      "edge://settings",
      "brave://settings",
      "vivaldi://settings",
      "opera://settings",
      "arc://settings/passwords",
      "about:preferences",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/vault.html",
      "moz-extension://1234/vault.html",
      "safari-web-extension://1234/vault.html",
    ]) {
      expect(neverPage({ url, title: "" }, defaults)).toBe(true);
    }
    for (const url of [
      "chrome://newtab",
      "chrome://new-tab-page",
      "edge://newtab",
      "brave://new-tab-page",
      "about:newtab",
      "about:home",
      "about:blank",
    ]) {
      expect(neverPage({ url, title: "" }, defaults)).toBe(false);
    }
  });

  test("an opaque URL with no scheme is refused (fail closed)", () => {
    expect(neverPage({ url: "not a url", title: "" }, defaults)).toBe(true);
  });

  // Review round 1, finding 5: OD5's list is the INTERNAL schemes, not every
  // non-http(s) page — an ordinary local file was refused as a vault.
  test("OD5's list is exhaustive: other schemes are ordinary pages", () => {
    for (const url of [
      "file:///docs/report.html",
      "data:text/html,<h1>hello</h1>",
      "blob:https://example.test/1234",
      "devtools://devtools/bundled/inspector.html",
    ]) {
      expect(neverPage({ url, title: "" }, defaults)).toBe(false);
    }
    // A wrapper that shows the page it names is still refused (refusing more).
    expect(
      neverPage({ url: "view-source:https://vault.bitwarden.com/#/vault", title: "" }, defaults),
    ).toBe(true);
    expect(neverPage({ url: "blob:https://vault.bitwarden.com/1234", title: "" }, defaults)).toBe(
      true,
    );
    expect(neverPage({ url: "view-source:chrome://settings/passwords", title: "" }, defaults)).toBe(
      true,
    );
  });

  test("no URL: the title floor decides, case-insensitively", () => {
    for (const title of [
      "Vaults | Bitwarden Web vault - Google Chrome",
      "Google Password Manager - Chrome",
      "Gestore delle password di Google - Chrome",
      "1Password — Google Chrome",
      "Proton Pass - Chrome",
      "LastPass - Chrome",
      "Dashlane - Chrome",
      "Keeper Password Manager - Chrome",
    ]) {
      expect(neverPage({ title }, defaults)).toBe(true);
    }
    expect(neverPage({ title: "New Tab - Google Chrome" }, defaults)).toBe(false);
    expect(neverPage({}, defaults)).toBe(false);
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

describe("neverTypedAddress", () => {
  test("an internal page, with or without //", () => {
    expect(neverTypedAddress("chrome://settings", defaults)).toBe(true);
    expect(neverTypedAddress("chrome://settings/passwords", defaults)).toBe(true);
    expect(neverTypedAddress("about:preferences", defaults)).toBe(true);
  });

  test("a listed origin, with or without a scheme", () => {
    expect(neverTypedAddress("https://vault.bitwarden.com/", defaults)).toBe(true);
    expect(neverTypedAddress("vault.bitwarden.com", defaults)).toBe(true);
    expect(neverTypedAddress("vault.bitwarden.com/vault", defaults)).toBe(true);
    expect(neverTypedAddress("example.test", defaults)).toBe(false);
    expect(neverTypedAddress("", defaults)).toBe(false);
  });
});

test("the message never matches the browser tools' CLOSED_TAB wording", () => {
  expect(NEVER_PAGE_MESSAGE).not.toMatch(/not one of this session's tabs|the user closed this tab/);
});

test("neverPasswordManagerTitle is the title floor alone", () => {
  expect(neverPasswordManagerTitle("Bitwarden Web vault")).toBe(true);
  expect(neverPasswordManagerTitle("docs.example.test")).toBe(false);
});

describe("addedOriginEntries", () => {
  test("the defaults are dropped, the person's own entries kept", () => {
    expect(addedOriginEntries([...DEFAULT_NEVER_CAPTURE_ORIGINS, "notes.example"])).toEqual([
      "notes.example",
    ]);
    expect(addedOriginEntries([])).toEqual([]);
  });

  test("a default under another spelling is still a default; duplicates collapse", () => {
    expect(
      addedOriginEntries([
        "https://VAULT.bitwarden.com.",
        "notes.example",
        "https://notes.example.",
      ]),
    ).toEqual(["notes.example"]);
  });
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
