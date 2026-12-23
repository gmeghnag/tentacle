import { describe, expect, test } from "bun:test";
import { registrableDomain } from "../src/index.ts";

describe("registrableDomain", () => {
  test("eTLD+1 incl. two-label suffixes", () => {
    expect(registrableDomain("https://www.example.com/x")).toBe("example.com");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("localhost")).toBe("localhost");
    expect(registrableDomain("http://127.0.0.1:3000/")).toBe("127.0.0.1");
    expect(registrableDomain("not a url://")).toBe("");
  });
});

// The classifier itself after docs/feat/browser-asks-simplify.md: classify-asks.test.ts.
