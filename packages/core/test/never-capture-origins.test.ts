import { describe, expect, test } from "bun:test";
import {
  DEFAULT_NEVER_CAPTURE_ORIGINS,
  NEVER_PAGE_MESSAGE,
  addedOriginEntries,
  neverOrigin,
  neverTrafficUrl,
  neverTypedAddress,
  noAddressMessage,
  pageVerdict,
  pagesVerdict,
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

describe("pageVerdict", () => {
  test("an http(s) URL on the list is refused", () => {
    expect(pageVerdict("https://vault.bitwarden.com/#/vault", defaults)).toBe("never");
    expect(pageVerdict("https://example.test/", defaults)).toBeUndefined();
  });

  test("internal pages are refused as the browser's own, not as a listed site", () => {
    for (const url of [
      "chrome://settings",
      "chrome://settings/passwords",
      "chrome://print/",
      "edge://downloads",
      "brave://settings",
      "vivaldi://settings",
      "opera://settings",
      "arc://settings/passwords",
      "about:preferences",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/vault.html",
      "moz-extension://1234/vault.html",
      "safari-web-extension://1234/vault.html",
    ]) {
      expect(pageVerdict(url, defaults)).toBe("internal");
    }
  });

  // Review round 5, finding 7. Mutation: drop one name, or compare the part after
  // `#` too → red.
  test("a new tab and a blank page are ordinary, as each browser names them", () => {
    for (const url of [
      "chrome://newtab/",
      "chrome://new-tab-page",
      "chrome://new-tab-page-third-party/",
      "chrome://vivaldi-webui/startpage",
      "edge://newtab",
      "brave://new-tab-page",
      "opera://startpage/",
      "about:newtab",
      "about:home",
      "about:blank",
      "about:blank#blocked",
    ]) {
      expect(pageVerdict(url, defaults)).toBeUndefined();
    }
  });

  // Review round 1, finding 5: OD5's list is the INTERNAL schemes, not every
  // non-http(s) page — an ordinary local file was refused as a vault.
  test("OD5's list is exhaustive: other schemes are ordinary pages", () => {
    for (const url of [
      "file:///docs/report.html",
      "data:text/html,<h1>hello</h1>",
      "blob:https://example.test/1234",
    ]) {
      expect(pageVerdict(url, defaults)).toBeUndefined();
    }
  });

  // Mutation: judge the wrapper, not the page it shows → red.
  test("a wrapper is judged by the page it shows", () => {
    const read = (url: string) => `read://https_x/?url=${encodeURIComponent(url)}`;
    const vault = "https://vault.bitwarden.com/#/vault";
    for (const url of [`view-source:${vault}`, "blob:https://vault.bitwarden.com/1", read(vault)]) {
      expect(pageVerdict(url, defaults)).toBe("never");
    }
    expect(pageVerdict("view-source:chrome://settings/passwords", defaults)).toBe("internal");
    expect(pageVerdict(read("https://example.test/a"), defaults)).toBeUndefined();
    expect(pageVerdict("read://https_x/", defaults)).toBe("no-address");
  });

  // Owner 2026-12-18, PROVISIONAL. Mutation: `UNNAMED_PAGE = undefined` → red.
  test("no address, or a value that is none: not known, so not looked at", () => {
    for (const address of ["", "   ", "not a url"]) {
      expect(pageVerdict(address, defaults)).toBe("no-address");
    }
  });
});

describe("pagesVerdict: every page of a window counts", () => {
  const vault = "https://vault.bitwarden.com/";
  const plain = "https://example.test/";
  const inspector = "devtools://devtools/bundled/inspector.html";

  // Mutation: judge the first page only → red.
  test("one bad page refuses the window, and a listed site names the reason", () => {
    expect(pagesVerdict([plain, plain], defaults)).toBeUndefined();
    expect(pagesVerdict([plain, vault], defaults)).toBe("never");
    expect(pagesVerdict([plain, ""], defaults)).toBe("no-address");
    expect(pagesVerdict(["", "chrome://settings", vault], defaults)).toBe("never");
    expect(pagesVerdict([], defaults)).toBe("no-address");
  });

  // Mutation: look at an inspector by its own address → its page's content is
  // read with nobody knowing the page → red.
  test("an inspector alone is a page nobody can name; beside its page it adds nothing", () => {
    expect(pagesVerdict([inspector], defaults)).toBe("no-address");
    expect(pagesVerdict([plain, inspector], defaults)).toBeUndefined();
    expect(pagesVerdict([inspector, vault], defaults)).toBe("never");
  });
});

// Review round 5, finding 3: «bring it to the front» to a window that IS in front
// sent the model in circles, one ask a round.
describe("noAddressMessage", () => {
  test("behind: bring it to the front, or the browser tools when they are linked", () => {
    const behind = noAddressMessage({ where: "behind", browserTools: false });
    expect(behind).toContain("bring it to the front (or ask the user to), then try again");
    expect(noAddressMessage({ where: "behind", browserTools: true })).toContain("browser_*");
  });

  test("a dead end: never sent there again, nor told to retry", () => {
    for (const browserTools of [true, false]) {
      const text = noAddressMessage({ where: "dead-end", browserTools });
      expect(text).toContain("nor bring it to the front again");
      expect(text).toContain("do not try again");
      expect(text).toContain("ask the user");
      expect(text.includes("browser_*")).toBe(browserTools);
    }
  });

  // Owner 2026-12-18: one general rule by CLASS of behaviour, no browser named: a
  // browser that does not tell its address is refused, once, short, with another
  // way out. Mutation: name a product, or drop «another browser» → red.
  test("the dead end is general, short and names no product", () => {
    for (const browserTools of [true, false]) {
      const text = noAddressMessage({ where: "dead-end", browserTools });
      expect(text).toContain("another browser");
      expect(text.length).toBeLessThan(260);
      expect(text).not.toMatch(/chrome|firefox|safari|edge|brave|opera|arc|vivaldi/i);
    }
  });

  // Review round 6, finding 1. The browser tools do not reach a native panel.
  test("a browser's own panel: the person, never the browser tools nor the front", () => {
    for (const browserTools of [true, false]) {
      const text = noAddressMessage({ where: "panel", browserTools });
      expect(text).toContain("do not try again; ask the user");
      expect(text).not.toContain("browser_*");
      expect(text).not.toContain("front");
    }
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
