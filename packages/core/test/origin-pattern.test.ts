/**
 * The generic origin-pattern parser (browser-asks-simplify R3-3): pure parsing,
 * no site list, no decision. Config validates with it; the browser plugin's
 * lists are parsed by it and only MATCHED in `@tentacle/browser` (R4-3).
 */
import { describe, expect, test } from "bun:test";
import { addedOriginEntries, parseOriginPattern } from "../src/origin-pattern.ts";

/** A list of known entries the hello leaves out (the browser's own defaults, in the cli). */
const KNOWN = ["vault.bitwarden.com", "*.1password.com"];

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

describe("addedOriginEntries", () => {
  test("the known entries are dropped, the person's own entries kept", () => {
    expect(addedOriginEntries([...KNOWN, "notes.example"], KNOWN)).toEqual(["notes.example"]);
    expect(addedOriginEntries([])).toEqual([]);
  });

  test("a known entry under another spelling is still known; duplicates collapse", () => {
    expect(
      addedOriginEntries(
        ["https://VAULT.bitwarden.com.", "notes.example", "https://notes.example."],
        KNOWN,
      ),
    ).toEqual(["notes.example"]);
  });
});

test("core holds no site list any more (they are the browser plugin's)", async () => {
  // Mutation: keep `DEFAULT_NEVER_CAPTURE_ORIGINS` exported by core → red.
  const core: Record<string, unknown> = await import("../src/index.ts");
  expect("DEFAULT_NEVER_CAPTURE_ORIGINS" in core).toBe(false);
  expect("NEVER_PAGE_MESSAGE" in core).toBe(false);
  expect("neverOrigin" in core).toBe(false);
});
