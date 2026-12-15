/**
 * Who swapped the switch, as the daemon names it (docs/fix/auto-accept-news-device.md):
 * from the AUTHENTICATED principal, never from the text a client declares.
 */
import { describe, expect, test } from "bun:test";
import { isLoopbackAddress, setterNameOf } from "../src/setter-name.ts";

describe("setterNameOf", () => {
  test("a paired device: its REGISTRY name, whatever it declared", () => {
    // The spoof: a phone that declares another device's host is still itself.
    expect(setterNameOf({ kind: "device", name: "iPhone" }, "mac", "MacBook")).toBe("iPhone");
  });

  test("a device the store named nothing for has no name (never the declared host)", () => {
    expect(setterNameOf({ kind: "device" }, undefined, "MacBook")).toBeUndefined();
    expect(setterNameOf({ kind: "device", name: "  " }, undefined, "MacBook")).toBeUndefined();
  });

  test("a token peer on THIS computer: the computer's name, the declared host IGNORED", () => {
    expect(setterNameOf({ kind: "token" }, "MacBook", "spoof")).toBe("MacBook");
  });

  test("a token peer with no transport name: the host its owner declared", () => {
    expect(setterNameOf({ kind: "token" }, undefined, "other-laptop")).toBe("other-laptop");
  });

  test("a token peer with neither: nobody to name (the surface says «another device»)", () => {
    expect(setterNameOf({ kind: "token" }, undefined, undefined)).toBeUndefined();
    expect(setterNameOf({ kind: "token" }, "", "  ")).toBeUndefined();
  });

  test("web and pairing principals cannot call the setter, so they name nobody", () => {
    expect(setterNameOf({ kind: "web" }, "MacBook", "MacBook")).toBeUndefined();
    expect(setterNameOf({ kind: "pairing" }, "MacBook", "MacBook")).toBeUndefined();
  });

  test("the label is bounded to the wire's 64 characters", () => {
    const long = "x".repeat(200);
    expect(setterNameOf({ kind: "token" }, long, undefined)).toHaveLength(64);
  });
});

describe("isLoopbackAddress", () => {
  test("IPv4 loopback, IPv6 loopback, and an IPv4-mapped one", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.13.9.200")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
  });

  test("anything else is not this computer", () => {
    expect(isLoopbackAddress("10.0.0.7")).toBe(false);
    expect(isLoopbackAddress("203.0.113.17")).toBe(false);
    expect(isLoopbackAddress("::2")).toBe(false);
    expect(isLoopbackAddress("")).toBe(false);
    expect(isLoopbackAddress("127.0.0.999")).toBe(false);
  });
});
