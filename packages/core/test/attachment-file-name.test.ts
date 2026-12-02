import { describe, expect, test } from "bun:test";
import { attachmentFileName } from "../src/index.ts";

const id = "0123456789abcdef".repeat(4);

describe("attachmentFileName", () => {
  test("hash prefix, clean name, extension from the MIME type", () => {
    expect(attachmentFileName({ id, mimeType: "image/png", name: "me.png" })).toBe(
      "0123456789ab-me.png",
    );
    expect(attachmentFileName({ id, mimeType: "image/jpeg", name: "holiday photo.JPG" })).toBe(
      "0123456789ab-holiday-photo.jpg",
    );
    expect(attachmentFileName({ id, mimeType: "image/gif" })).toBe("0123456789ab.gif");
    expect(attachmentFileName({ id, mimeType: "image/webp", name: "" })).toBe("0123456789ab.webp");
  });

  test("hostile names stay one safe name", () => {
    for (const name of [
      "../../etc/passwd",
      "a/b\\c",
      "..",
      "\u0000x\u001b[31m",
      "../me.png",
      "tést 😀",
      "‮evil",
    ]) {
      const out = attachmentFileName({ id, mimeType: "image/png", name });
      expect(out).toMatch(/^0123456789ab(-[A-Za-z0-9._-]+)?\.png$/);
      expect(out).not.toContain("/");
      expect(out).not.toContain("\\");
      expect(out).not.toContain("..");
    }
  });

  test("empty after cleaning falls back to the hash alone", () => {
    expect(attachmentFileName({ id, mimeType: "image/png", name: "😀😀" })).toBe(
      "0123456789ab.png",
    );
    expect(attachmentFileName({ id, mimeType: "image/png", name: "..." })).toBe("0123456789ab.png");
  });

  test("a 255-character name is cut at 64", () => {
    const out = attachmentFileName({ id, mimeType: "image/png", name: "a".repeat(255) });
    expect(out).toBe(`0123456789ab-${"a".repeat(64)}.png`);
  });

  test("a type with no image extension saves nothing", () => {
    expect(attachmentFileName({ id, mimeType: "application/pdf", name: "x.pdf" })).toBeUndefined();
  });
});
