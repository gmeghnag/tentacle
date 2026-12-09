/**
 * docs/feat/web-attachments.md OD12 / Test 9 — nothing the browser held
 * survives the tab: the page's source names no browser storage and makes no
 * object URL (attachments live in a JS `Map` only). A string scan, like the
 * forbid-native gate. Mutation: a `sessionStorage.setItem` in
 * `web-session.ts` → red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const FORBIDDEN = ["localStorage", "sessionStorage", "indexedDB", "caches.", "createObjectURL"];

describe("no browser persistence", () => {
  test("apps/web/src names no storage API and no object URL", () => {
    const files = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(SRC)];
    expect(files.length).toBeGreaterThan(10);
    const hits = files.flatMap((rel) => {
      const source = readFileSync(join(SRC, rel), "utf8");
      return FORBIDDEN.filter((word) => source.includes(word)).map((word) => `${rel}: ${word}`);
    });
    expect(hits).toEqual([]);
  });
});
