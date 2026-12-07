import { describe, expect, test } from "bun:test";
import {
  WIN_BROWSERS,
  cmdWrapper,
  parseRegQueryDefault,
  regAddArgs,
  regDeleteArgs,
  regQueryArgs,
  regValueMatches,
  registryKey,
  winLocalAppData,
} from "../src/browser-install-win.ts";

const NAME = "so.tentacle.browser";

describe("browser-install-win (pure)", () => {
  test("registry keys: Chrome and Chromium, HKCU, our host name", () => {
    expect(WIN_BROWSERS.map((b) => b.name)).toEqual(["Google Chrome", "Chromium"]);
    expect(registryKey(WIN_BROWSERS[0]?.vendor ?? "", NAME)).toBe(
      `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`,
    );
    expect(registryKey(WIN_BROWSERS[1]?.vendor ?? "", NAME)).toBe(
      `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${NAME}`,
    );
  });

  test("reg argument arrays are exact (no shell string)", () => {
    const key = "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\x";
    expect(regAddArgs(key, "C:\\a b\\m.json")).toEqual([
      "add",
      key,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      "C:\\a b\\m.json",
      "/f",
    ]);
    expect(regDeleteArgs(key)).toEqual(["delete", key, "/f"]);
    expect(regQueryArgs(key)).toEqual(["query", key, "/ve"]);
  });

  test("parseRegQueryDefault: english, localized label, absent value", () => {
    const en =
      "\r\nHKEY_CURRENT_USER\\Software\\X\r\n    (Default)    REG_SZ    C:\\Users\\a b\\m.json\r\n\r\n";
    expect(parseRegQueryDefault(en)).toBe("C:\\Users\\a b\\m.json");
    const it = "HKEY_CURRENT_USER\\Software\\X\r\n    (predefinito)    REG_SZ    C:\\m.json\r\n";
    expect(parseRegQueryDefault(it)).toBe("C:\\m.json");
    expect(
      parseRegQueryDefault("HKEY_CURRENT_USER\\Software\\X\r\n    (Default)    REG_SZ\r\n"),
    ).toBe(null);
    expect(parseRegQueryDefault("")).toBe(null);
  });

  test("cmdWrapper: exact CRLF text, exe form and bun form", () => {
    expect(cmdWrapper(["C:\\t\\tentacle.exe"], "C:\\Users\\a\\cfg")).toBe(
      '@echo off\r\nset "TENTACLE_CONFIG_DIR=C:\\Users\\a\\cfg"\r\n"C:\\t\\tentacle.exe" __browser-host %*\r\n',
    );
    expect(cmdWrapper(["C:\\b\\bun.exe", "C:\\s\\main.ts"], "C:\\c")).toBe(
      '@echo off\r\nset "TENTACLE_CONFIG_DIR=C:\\c"\r\n"C:\\b\\bun.exe" "C:\\s\\main.ts" __browser-host %*\r\n',
    );
  });

  test("cmdWrapper rejects a quote, percent or newline anywhere", () => {
    expect(() => cmdWrapper(['C:\\a"b.exe'], "C:\\c")).toThrow();
    expect(() => cmdWrapper(["C:\\a%PATH%.exe"], "C:\\c")).toThrow();
    expect(() => cmdWrapper(["C:\\a.exe"], "C:\\c%x")).toThrow();
    expect(() => cmdWrapper(["C:\\a.exe"], "C:\\c\nx")).toThrow();
    expect(() => cmdWrapper(["C:\\a.exe", 'C:\\s"x'], "C:\\c")).toThrow();
  });

  test("winLocalAppData: absolute wins; relative and empty fall back to <home>/AppData/Local", () => {
    expect(winLocalAppData("/h", { LOCALAPPDATA: "/abs/local" })).toBe("/abs/local");
    for (const v of ["rel/local", "", undefined]) {
      expect(winLocalAppData("/h", { LOCALAPPDATA: v })).toMatch(/h.AppData.Local$/);
    }
  });
});

describe("regValueMatches (reg.exe prints the OEM codepage)", () => {
  test("exact ASCII, case-insensitive", () => {
    expect(regValueMatches("C:\\A\\m.json", "c:\\a\\M.json")).toBe(true);
    expect(regValueMatches("C:\\A\\m.json", "C:\\B\\m.json")).toBe(false);
  });
  test("a non-ASCII path mangled by the codepage still matches; a different path does not", () => {
    const want = "C:\\Users\\Müller\\tentacle\\m.json";
    expect(regValueMatches("C:\\Users\\M\u00fcller\\tentacle\\m.json", want)).toBe(true);
    expect(regValueMatches("C:\\Users\\M\ufffd\ufffdller\\tentacle\\m.json", want)).toBe(true);
    expect(regValueMatches("C:\\Users\\M?ller\\tentacle\\m.json", want)).toBe(true);
    expect(regValueMatches("C:\\Users\\M\u00c3\u00bcller\\other\\m.json", want)).toBe(false);
  });
});
