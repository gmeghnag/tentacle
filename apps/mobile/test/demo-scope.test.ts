/**
 * docs/feat/mobile-demo-mode.md T4 (the effect plan) and the store half of T5
 * (the reserved id is never written to the Keychain).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type SecureKV, createComputerStore } from "../src/computer-store.ts";
import { DEMO_COMPUTER_ID, isDemo, linkEffects } from "../src/demo/demo-scope.ts";
import { TEST_COMPUTER_PQ_ID, TEST_PQ_KEY } from "./support/phone-pq.ts";

function spyKV(): SecureKV & { readonly writes: string[] } {
  const items = new Map<string, string>();
  const writes: string[] = [];
  return {
    writes,
    async get(key) {
      return items.get(key) ?? null;
    },
    async set(key, value) {
      writes.push(key);
      items.set(key, value);
    },
    async delete(key) {
      writes.push(`delete:${key}`);
      items.delete(key);
    },
  };
}

describe("linkEffects (T4)", () => {
  test("the demo id: every side effect off, every store in memory", () => {
    expect(linkEffects(DEMO_COMPUTER_ID)).toEqual({
      lastAddress: false,
      push: false,
      discovery: false,
      outbox: "memory",
      artifactCache: "memory",
    });
  });

  test("a real id is unchanged", () => {
    expect(linkEffects("abc123")).toEqual({
      lastAddress: true,
      push: true,
      discovery: true,
      outbox: "disk",
      artifactCache: "disk",
    });
    expect(isDemo("abc123")).toBe(false);
    expect(isDemo(DEMO_COMPUTER_ID)).toBe(true);
  });
});

describe("computer-store refuses the reserved id (T5, Design 5)", () => {
  const demoRecord = {
    id: DEMO_COMPUTER_ID,
    name: "Demo computer",
    computerKey: "k".repeat(43),
    addresses: ["ws://127.0.0.1:1/e2e"],
    deviceName: "iPhone",
    pairedAt: 1,
    computerPqId: TEST_COMPUTER_PQ_ID,
  };

  test("add / setProject / setAddresses / setLastAddress / setPush reject, nothing written", async () => {
    // Mutation: drop the guard in `add` → the add resolves and writes → red.
    const kv = spyKV();
    const store = createComputerStore({ kv, keychainAccessible: 1 });
    await expect(store.add(demoRecord, "d".repeat(43), TEST_PQ_KEY)).rejects.toThrow(/demo/i);
    await expect(
      store.setProject(DEMO_COMPUTER_ID, { cwd: "/demo", label: "demo" }),
    ).rejects.toThrow(/demo/i);
    await expect(store.setAddresses(DEMO_COMPUTER_ID, ["ws://x/e2e"])).rejects.toThrow(/demo/i);
    await expect(store.setLastAddress(DEMO_COMPUTER_ID, "ws://x/e2e")).rejects.toThrow(/demo/i);
    await expect(store.setPush(DEMO_COMPUTER_ID, undefined)).rejects.toThrow(/demo/i);
    expect(kv.writes).toEqual([]);
    expect(await store.list()).toEqual([]);
  });
});

describe("the changelog announces the demo only once the app reaches it (review r1)", () => {
  const root = join(import.meta.dir, "..", "..", "..");
  const fragment = join(root, "changelog.d", "mobile-demo-mode.added.md");

  test("a «Try the demo» fragment ⇒ App.tsx opens the demo link and a screen has `demo-try`", () => {
    // Mutation: re-add the fragment before Design 6/7 are wired → red.
    if (!existsSync(fragment)) return;
    const app = readFileSync(join(root, "apps", "mobile", "App.tsx"), "utf8");
    const screens = ["ComputersScreen.tsx", "PairScreen.tsx"].map((f) =>
      readFileSync(join(root, "apps", "mobile", "src", "screens", f), "utf8"),
    );
    expect(app.includes("openDemoComputer")).toBe(true);
    expect(screens.some((s) => s.includes('"demo-try"'))).toBe(true);
  });
});
