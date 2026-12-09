/**
 * docs/feat/web-app-chat.md §10: split, never shim (U2). The page's bundle may
 * not pull React Native, Expo, Bun or Node: the build fails instead.
 */
import { describe, expect, test } from "bun:test";
import { isForbiddenImport } from "../build/forbid-native.ts";

describe("forbidNative matcher", () => {
  test("rejects native / runtime-only specifiers", () => {
    for (const id of [
      "react-native",
      "react-native/Libraries/x",
      "react-native-svg",
      "expo",
      "expo-crypto",
      "@expo/vector-icons",
      "bun:ffi",
      "bun:sqlite",
      "node:fs",
      "node:crypto",
      "fs",
      "child_process",
    ]) {
      expect(`${id}:${isForbiddenImport(id)}`).toBe(`${id}:true`);
    }
  });

  test("admits the page's own dependencies", () => {
    for (const id of [
      "@tentacle/client",
      "@tentacle/transport/pq-webcrypto",
      "marked",
      "react",
      "react-dom/client",
      "uqr",
      "./block-lane.ts",
      "../../mobile/src/compose-queue.ts",
      "expose-thing",
      "@noble/hashes/sha2",
    ]) {
      expect(`${id}:${isForbiddenImport(id)}`).toBe(`${id}:false`);
    }
  });
});
