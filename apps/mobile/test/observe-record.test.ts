/**
 * One record's probe waits for a reconnecting link (docs/fix/mobile-offline-scope.md
 * T1-T3). Fake links and a fake timer: no clock, no sleep.
 */
import { describe, expect, test } from "bun:test";
import type { LinkStatus } from "@tentacle/client";
import type { ComputerEntry } from "../src/computer-store.ts";
import { type ProbeLink, observeOne } from "../src/observe-record.ts";
import { PROBE_LINK_WAIT_MS, type WaitTimer, linkSettled, trackLink } from "../src/probe-link.ts";
import { projectSections } from "../src/project-rows.ts";

const paired = (id: string): Extract<ComputerEntry, { state: "paired" }> => ({
  id,
  state: "paired",
  computer: {
    id,
    name: "mac",
    computerKey: "key",
    addresses: ["ws://127.0.0.1:1/e2e"],
    deviceName: "iPhone",
    pairedAt: 1,
  },
});

const RECONNECTING: LinkStatus = { state: "reconnecting", attempt: 1, nextAtMs: 0 };

/** A link that rejects a read while it is not up, as the real client does. */
class FakeLink implements ProbeLink {
  status: LinkStatus = { state: "up" };
  listeners = new Set<(status: LinkStatus) => void>();
  reads = 0;
  readonly client = {
    sessionList: async () => {
      this.reads += 1;
      if (this.status.state !== "up") {
        throw new Error("not connected to the daemon");
      }
      return { sessions: [] };
    },
  };
  onStatus(listener: (status: LinkStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(status: LinkStatus): void {
    this.status = status;
    for (const listener of [...this.listeners]) {
      listener(status);
    }
  }
}

/** A timer the test fires by hand. */
class FakeTimer implements WaitTimer {
  pending = new Map<number, { fn: () => void; ms: number }>();
  #next = 1;
  set(fn: () => void, ms: number): unknown {
    const id = this.#next++;
    this.pending.set(id, { fn, ms });
    return id;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  fire(): void {
    for (const [id, t] of [...this.pending]) {
      this.pending.delete(id);
      t.fn();
    }
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};

function setup(ids: readonly string[]) {
  const links = new Map(ids.map((id) => [id, new FakeLink()]));
  for (const link of links.values()) {
    trackLink(link);
  }
  const timer = new FakeTimer();
  const deps = {
    links: {
      get: async (id: string) => {
        const link = links.get(id);
        if (link === undefined) {
          throw new Error("unknown");
        }
        return link;
      },
    },
    diagnoser: () => ({ current: () => "ok" as const, absent: () => false }),
    timer,
  };
  return { links, timer, deps };
}

describe("observeOne waits for a reconnecting link", () => {
  test("T1: three reconnecting links; B and C come up; no failure for B or C, no offline section", async () => {
    const { links, deps } = setup(["a", "b", "c"]);
    for (const link of links.values()) {
      link.emit(RECONNECTING);
    }
    const landed = new Map<string, Awaited<ReturnType<typeof observeOne>>>();
    const rounds = ["a", "b", "c"].map(async (id) => {
      landed.set(id, await observeOne(paired(id), deps));
    });
    await flush();
    expect(links.get("b")?.reads).toBe(0);
    links.get("b")?.emit({ state: "up" });
    links.get("c")?.emit({ state: "up" });
    await flush();
    for (const id of ["b", "c"]) {
      expect(landed.get(id)?.probe.ok).toBe(true);
    }
    // A has not landed: its row keeps what the screen had, it is never drawn offline.
    expect(landed.has("a")).toBe(false);
    const records = ["b", "c"].map((id) => ({ id, name: "mac" }));
    const sections = projectSections(
      records,
      ["b", "c"].map((id) => landed.get(id)),
      { now: 0 },
    );
    expect(sections.map((s) => s.status)).not.toContain("offline");
    expect(sections.flatMap((s) => s.rows).every((r) => r.word !== "Stopped")).toBe(true);
    links.get("a")?.emit({ state: "up" });
    await Promise.all(rounds);
    expect(landed.get("a")?.probe.ok).toBe(true);
  });

  test("T2: an error on a reconnecting link does not end the wait (long absence)", async () => {
    const { links, timer, deps } = setup(["a", "b"]);
    // A held attempt gave up while the app was away: the error is already stored.
    links.get("a")?.emit({ ...RECONNECTING, error: "no connection after 15s" });
    links.get("b")?.emit(RECONNECTING);
    const a = observeOne(paired("a"), deps);
    const b = observeOne(paired("b"), deps);
    await flush();
    // A late timer error arrives during the wait.
    links.get("b")?.emit({ ...RECONNECTING, error: "no connection after 15s" });
    await flush();
    expect(links.get("a")?.reads).toBe(0);
    expect(links.get("b")?.reads).toBe(0);
    links.get("a")?.emit({ state: "up" });
    links.get("b")?.emit({ state: "up" });
    expect((await a).probe.ok).toBe(true);
    expect((await b).probe.ok).toBe(true);
    expect(timer.pending.size).toBe(0);
  });

  test("T3: nothing happens: the probe runs at exactly the limit; no listener is left", async () => {
    const { links, timer, deps } = setup(["a"]);
    const link = links.get("a");
    link?.emit(RECONNECTING);
    const round = observeOne(paired("a"), deps);
    await flush();
    expect(link?.reads).toBe(0);
    expect([...timer.pending.values()].map((t) => t.ms)).toEqual([PROBE_LINK_WAIT_MS]);
    timer.fire();
    const landed = await round;
    expect(link?.reads).toBe(1);
    expect(landed.probe.ok).toBe(false);
    // The tracker's own listener is the only one left.
    expect(link?.listeners.size).toBe(1);
  });

  test("T3: up and stopped links do not wait", async () => {
    const { links, timer } = setup(["a", "b"]);
    links.get("b")?.emit({ state: "stopped", reason: "revoked" });
    for (const link of links.values()) {
      await linkSettled(link, timer);
    }
    expect(timer.pending.size).toBe(0);
    expect(links.get("a")?.listeners.size).toBe(1);
    expect(links.get("b")?.listeners.size).toBe(1);
  });
});
