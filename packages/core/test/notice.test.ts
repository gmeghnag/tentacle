import { describe, expect, test } from "bun:test";
import {
  NOTICE_CONNECTOR,
  NOTICE_GLYPH,
  autoAcceptNotice,
  info,
  noticeHeadline,
  noticePlainText,
  warning,
} from "../src/notice.ts";

describe("notice (docs/fix/notice-typed.md)", () => {
  test("a warning's headline carries the WORD, an info's does not", () => {
    expect(noticeHeadline(warning("Rename failed"))).toBe("Warning · Rename failed");
    expect(noticeHeadline(info("x"))).toBe("x");
  });

  test("the constructors keep detail verbatim and omit it when undefined", () => {
    expect(warning("t", "  Error: boom \n two ")).toStrictEqual({
      level: "warning",
      text: "t",
      detail: "  Error: boom \n two ",
    });
    expect(info("t")).toStrictEqual({ level: "info", text: "t" });
    expect(warning("t", undefined)).toStrictEqual({ level: "warning", text: "t" });
  });

  test("the plain (log) form is the headline and the reason, no glyph", () => {
    expect(noticePlainText(warning("Save failed", "disk full"))).toBe(
      "Warning · Save failed — disk full",
    );
    expect(noticePlainText(info("Renamed", ""))).toBe("Renamed");
  });

  test("one glyph for every system line, one connector for the reason", () => {
    expect(NOTICE_GLYPH).toBe("○");
    expect(NOTICE_CONNECTOR).toBe("⎿");
  });

  // D12 amended 2026-12-15 (docs/fix/auto-accept-news-device.md): only ON is news.
  test("auto-accept news: ON names the device, OFF is never a notice", () => {
    expect(autoAcceptNotice(true, "iPhone")).toStrictEqual(info("Auto-accept on · from iPhone"));
    expect(autoAcceptNotice(false, "iPhone")).toBeUndefined();
    // A daemon that knew no name (an older one, a nameless principal).
    expect(autoAcceptNotice(true, undefined)?.text).toBe("Auto-accept on · from another device");
    expect(autoAcceptNotice(true, "   ")?.text).toBe("Auto-accept on · from another device");
  });
});
