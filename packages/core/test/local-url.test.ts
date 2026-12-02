import { describe, expect, test } from "bun:test";
import { isLocalURL, localServerKey } from "../src/index.ts";

describe("isLocalURL", () => {
  test.each([
    ["http://localhost:11434/v1", true],
    ["http://127.0.0.1:8080/v1", true],
    ["http://127.5.5.5/v1", true],
    ["http://[::1]:1234/v1", true],
    ["http://10.0.0.5/v1", true],
    ["http://192.168.0.1:8000/v1", true],
    ["http://172.15.0.1/v1", false],
    ["http://172.16.0.1/v1", true],
    ["http://172.31.255.1/v1", true],
    ["http://172.32.0.1/v1", false],
    ["http://[fc00::1]/v1", true],
    ["http://[fd00::1]/v1", true],
    ["http://localhost.example.com/v1", false],
    ["http://10.example.com/v1", false],
    ["https://api.openai.com/v1", false],
    ["not a url", false],
  ])("%s -> %p", (url, expected) => {
    expect(isLocalURL(url)).toBe(expected);
  });
});

describe("localServerKey", () => {
  test("loopback names on one port are one server", () => {
    const keys = [
      "http://localhost:11434/v1",
      "http://127.0.0.1:11434/v1",
      "http://127.9.9.9:11434/v1",
      "http://[::1]:11434/v1",
    ].map(localServerKey);
    expect(new Set(keys).size).toBe(1);
  });
  test("another port, another LAN host, a cloud host", () => {
    expect(localServerKey("http://127.0.0.1:8080/v1")).not.toBe(
      localServerKey("http://127.0.0.1:11434/v1"),
    );
    expect(localServerKey("http://10.0.0.5:8080/v1")).not.toBe(
      localServerKey("http://10.0.0.6:8080/v1"),
    );
    expect(localServerKey("https://api.openai.com/v1")).toBeUndefined();
    expect(localServerKey("garbage")).toBeUndefined();
  });
});
