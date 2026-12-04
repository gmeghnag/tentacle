/** T7 (docs/fix/mobile-offline-scope.md): an `up` re-probes only its own record. */
import { describe, expect, test } from "bun:test";
import type { LinkStatus } from "@tentacle/client";
import { reprobeOnUp } from "../src/reprobe-on-up.ts";

function fakeLink() {
  const listeners = new Set<(status: LinkStatus) => void>();
  return {
    listeners,
    onStatus(listener: (status: LinkStatus) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(status: LinkStatus) {
      for (const listener of [...listeners]) {
        listener(status);
      }
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
};

function setup(overrides: { live?: () => boolean; wants?: (id: string) => boolean } = {}) {
  const links = new Map([
    ["a", fakeLink()],
    ["b", fakeLink()],
  ]);
  const asked: string[] = [];
  const stop = reprobeOnUp({
    ids: ["a", "b"],
    links: {
      get: async (id) => {
        const link = links.get(id);
        if (link === undefined) {
          throw new Error("unknown");
        }
        return link;
      },
    },
    live: overrides.live ?? (() => true),
    wants: overrides.wants ?? (() => true),
    reprobe: (id) => asked.push(id),
  });
  return { links, asked, stop };
}

describe("reprobeOnUp", () => {
  test("an up re-probes only its own record", async () => {
    const { links, asked } = setup();
    await flush();
    links.get("b")?.emit({ state: "up" });
    expect(asked).toEqual(["b"]);
  });

  test("a status that is not up asks nothing", async () => {
    const { links, asked } = setup();
    await flush();
    links.get("a")?.emit({ state: "reconnecting", attempt: 1, nextAtMs: 0 });
    links.get("a")?.emit({ state: "stopped", reason: "revoked" });
    expect(asked).toEqual([]);
  });

  test("not when the screen has left: after teardown, or when it is no longer live", async () => {
    let live = true;
    const { links, asked, stop } = setup({ live: () => live });
    await flush();
    live = false;
    links.get("a")?.emit({ state: "up" });
    expect(asked).toEqual([]);
    live = true;
    stop();
    links.get("a")?.emit({ state: "up" });
    expect(asked).toEqual([]);
    expect(links.get("a")?.listeners.size).toBe(0);
  });

  test("a teardown before the link arrives leaves no listener behind", async () => {
    const { links, stop } = setup();
    stop();
    await flush();
    expect(links.get("a")?.listeners.size).toBe(0);
  });

  test("a record that did not fail is not asked again", async () => {
    const { links, asked } = setup({ wants: (id) => id === "a" });
    await flush();
    links.get("b")?.emit({ state: "up" });
    links.get("a")?.emit({ state: "up" });
    expect(asked).toEqual(["a"]);
  });
});
