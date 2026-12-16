/**
 * docs/feat/live-video-hd.md, fix round 1: the «Qualità» holder reaches the
 * banner through `SessionScreenDeps.liveQuality` (the app wiring once put it in
 * the compose member, where nothing read it), and a choice made this run is
 * never overwritten by a later `load()` from disk.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import type { SecureKV } from "../src/computer-store.ts";
import { createLiveQualityHolder, createLiveQualityStore } from "../src/live-quality-store.ts";
import { createSessionController } from "../src/session-controller.ts";
import { type SendableHandle, createSessionScreen } from "../src/session-screen-controller.ts";

function failingKv(): SecureKV {
  return {
    get: async () => null,
    set: async () => {
      throw new Error("keychain");
    },
    delete: async () => {},
  };
}

function screenWith(holder: ReturnType<typeof createLiveQualityHolder>) {
  const handle: SendableHandle = {
    open: () => Promise.resolve(),
    detach: () => Promise.resolve(),
    watch: () => () => {},
    async *send() {},
  };
  return createSessionScreen({
    sessionId: "s1",
    archived: false,
    title: "Alpha",
    project: "p",
    controller: createSessionController<SendableHandle>({ newSession: () => handle }),
    broker: new PermissionBroker(undefined, { holdUntilSet: true }),
    now: () => 1,
    schedule: () => () => {},
    onChange: () => {},
    liveQuality: holder,
  });
}

describe("the session screen carries the quality holder", () => {
  test("the banner's setLiveQuality reaches the holder given in the screen deps", async () => {
    const holder = createLiveQualityHolder(
      createLiveQualityStore({ kv: failingKv(), keychainAccessible: 1 }),
    );
    const screen = screenWith(holder);
    expect(holder.current()).toBe("auto");
    await new Promise<void>((r) => setTimeout(r, 0)); // the screen's own load() settles
    await screen.desktop.setLiveQuality("hd");
    expect(holder.current()).toBe("hd");
  });
});

describe("a choice made this run survives a later load", () => {
  test("a failed write, then another screen's load(): still hd", async () => {
    const holder = createLiveQualityHolder(
      createLiveQualityStore({ kv: failingKv(), keychainAccessible: 1 }),
    );
    await holder.set("hd").catch(() => {});
    await holder.load();
    expect(holder.current()).toBe("hd");
  });
});
