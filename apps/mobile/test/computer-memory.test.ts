/**
 * A re-pair keeps a computer's id and replaces its device key (fix round 1
 * finding 1; docs/feat/mobile-pairing-screen.md F-L1 / Owner Q7).
 *
 * The id is the pinned COMPUTER key (P3), so an id alone cannot tell the old
 * record from the new one — which is exactly why the in-memory facts (the live
 * link, sealed over the OLD device key, and its `revoked` diagnosis) must be
 * dropped when the record is replaced. Otherwise "Pair again" recovers nothing
 * until the app is killed.
 */
import { describe, expect, test } from "bun:test";
import { ChannelError } from "@tentacle/client";
import { forgetComputer, removeComputer, withForgottenRecord } from "../src/computer-memory.ts";
import { createLinkDiagnoser } from "../src/link-diagnosis.ts";
import { createLinkRegistry } from "../src/link-registry.ts";

interface Link {
  readonly id: string;
  /** The stored device key this link was sealed over (what `App.tsx` re-reads). */
  readonly deviceKey: string;
}

/** The app's wiring, minus React: the store, one link registry, one diagnoser per id. */
function app(record: { id: string; deviceKey: string }) {
  const closed: string[] = [];
  const links = createLinkRegistry<Link>({
    // `App.tsx`'s `LINKS.open`: the record is re-read from the store every dial.
    open: async (id) => ({ id, deviceKey: record.deviceKey }),
    close: async (link) => {
      closed.push(link.deviceKey);
    },
  });
  const diagnoses = new Map<string, ReturnType<typeof createLinkDiagnoser>>();
  const diagnoserFor = (id: string): ReturnType<typeof createLinkDiagnoser> => {
    const known = diagnoses.get(id);
    if (known !== undefined) {
      return known;
    }
    const created = createLinkDiagnoser();
    diagnoses.set(id, created);
    return created;
  };
  const records = new Map<string, { id: string; deviceKey: string }>();
  return {
    record,
    closed,
    links,
    diagnoses,
    records,
    diagnoserFor,
    /** `App.tsx` passes the registry, the diagnosis map and the record cache. */
    memory: { links, diagnoses, records },
  };
}

/** Let every pending microtask run; no clock involved beyond one macrotask. */
const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The computer revoked this phone: an authenticated verdict the row shows. */
const revoke = (diagnoser: ReturnType<typeof createLinkDiagnoser>): void => {
  diagnoser.observe({
    opened: true,
    error: new ChannelError("unauthorized", "the daemon refused this device"),
  });
};

describe("withForgottenRecord", () => {
  test("the record is forgotten BEFORE the next step re-reads the computer (mutation: call `then` first → red)", async () => {
    const store = { id: "c1", deviceKey: "OLD-KEY" };
    const a = app(store);
    await a.links.get(store.id);
    revoke(a.diagnoserFor(store.id));
    store.deviceKey = "NEW-KEY";

    // What `App.tsx`'s `onDone` does: re-read (which re-dials) after a re-pair.
    const seen = await withForgottenRecord(a.memory, store.id, async () => {
      const link = await a.links.get(store.id);
      return { deviceKey: link.deviceKey, diagnosis: a.diagnoserFor(store.id).current() };
    });
    // The reload saw the NEW record and nothing stale: without the forget it
    // would dial the OLD key and still show `revoked` (finding 1's symptom).
    expect(seen).toEqual({ deviceKey: "NEW-KEY", diagnosis: "ok" });
  });
});

describe("forgetComputer", () => {
  test("a re-pair (same id, new device key) stops handing back the stale link (mutation: drop the release → red)", async () => {
    const store = { id: "c1", deviceKey: "OLD-KEY" };
    const a = app(store);
    const first = await a.links.get(store.id);
    a.records.set(store.id, { id: store.id, deviceKey: store.deviceKey });
    expect(first.deviceKey).toBe("OLD-KEY");

    // "Pair again" succeeds: the store now holds a FRESH device key under the
    // SAME id (Q7 keeps the id, a fresh key per pairing).
    store.deviceKey = "NEW-KEY";
    a.records.set(store.id, { id: store.id, deviceKey: store.deviceKey });

    await forgetComputer(a.memory, store.id);

    // The old link is CLOSED (detach, never `session/close`), never leaked —
    // in the background, so one macrotask later.
    await macrotask();
    expect(a.closed).toEqual(["OLD-KEY"]);
    // And the next read dials the record that is actually stored now.
    const second = await a.links.get(store.id);
    expect(second.deviceKey).toBe("NEW-KEY");
    expect(second).not.toBe(first);
    // The stale copy of the record cannot outlive it either (the session screen
    // reads the name from it).
    expect(a.records.has(store.id)).toBe(false);
  });

  test("a re-pair forgets the `revoked` verdict, so the recovered computer says nothing (mutation: drop the delete → red)", async () => {
    const store = { id: "c1", deviceKey: "OLD-KEY" };
    const a = app(store);
    await a.links.get(store.id);
    revoke(a.diagnoserFor(store.id));
    expect(a.diagnoserFor(store.id).current()).toBe("revoked");

    store.deviceKey = "NEW-KEY";
    await forgetComputer(a.memory, store.id);

    // No diagnoser left at all: the next one starts from `ok`, so a freshly
    // paired computer is not shown as removed.
    expect(a.diagnoses.has(store.id)).toBe(false);
    expect(a.diagnoserFor(store.id).current()).toBe("ok");
  });

  test("a computer with no live state is a no-op, and another computer is untouched", async () => {
    const store = { id: "c1", deviceKey: "KEY-1" };
    const a = app(store);
    await a.links.get("c2");
    revoke(a.diagnoserFor("c2"));

    // No link and no diagnoser for `c1`: forgetting it must not throw.
    await forgetComputer(a.memory, "c1");
    expect(a.closed).toEqual([]);
    expect(a.diagnoses.has("c1")).toBe(false);

    // The OTHER computer keeps its link and its verdict.
    expect(a.diagnoses.get("c2")?.current()).toBe("revoked");
    expect((await a.links.get("c2")).deviceKey).toBe("KEY-1");
    expect(a.closed).toEqual([]);
  });
});

// docs/feat/model-artifacts.md D9 (Review round 2, MEDIUM): the artifacts that
// came from a computer are not this app's to keep once the record is gone. The
// bytes may hold workspace content and the feeds carried them, so both belong to
// the pairing. The two hooks are OPTIONAL on `ComputerMemory`, so only a
// behavioural pin here stops a later refactor from dropping the calls silently —
// the store's own tests still pass while nothing calls its `forgetComputer`.
describe("forgetComputer drops that computer's artifacts (D9)", () => {
  /** The app's memory, plus recorders for the two artifact hooks. */
  function withArtifacts(a: ReturnType<typeof app>) {
    const forgotten: string[] = [];
    const memory = {
      ...a.memory,
      artifactCache: {
        forgetComputer: (id: string) => {
          forgotten.push(`cache:${id}`);
        },
      },
      feeds: {
        forgetComputer: (id: string) => {
          forgotten.push(`feeds:${id}`);
        },
      },
    };
    return { forgotten, memory };
  }

  test("a removed computer's cached bytes and feeds are forgotten, under its id (mutation: drop either call → red)", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    const { forgotten, memory } = withArtifacts(a);

    await forgetComputer(memory, "c1");

    expect(forgotten).toEqual(["cache:c1", "feeds:c1"]);
  });

  test("a re-pair forgets them before the caller re-reads the computer (withForgottenRecord)", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    const { forgotten, memory } = withArtifacts(a);

    await withForgottenRecord(memory, "c1", async () => {
      forgotten.push("then");
      return undefined;
    });

    // Forgotten by the time the next step runs, not merely eventually.
    expect(forgotten).toEqual(["cache:c1", "feeds:c1", "then"]);
  });

  test("another computer keeps its artifacts", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    const { forgotten, memory } = withArtifacts(a);

    await forgetComputer(memory, "c1");

    // Nothing for `c2`: the id passed is the one being forgotten, never "all".
    expect(forgotten.some((entry) => entry.endsWith(":c2"))).toBe(false);
  });

  test("a memory without the two hooks is still a no-op (every other caller)", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    await forgetComputer(a.memory, "c1");
    expect(a.records.has("c1")).toBe(false);
  });
});

// docs/feat/mobile-sensors.md S5 (F-S5-7): a removed or re-paired computer's
// sensor link closes with it — it was dialled with the old record's key.
describe("forgetComputer closes the sensor link (S5, F-S5-7)", () => {
  test("the sensors hook is called under the id, before the caller's next step (mutation: drop the call → red)", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    const forgotten: string[] = [];
    const memory = {
      ...a.memory,
      sensors: {
        forgetComputer: (id: string) => {
          forgotten.push(`sensors:${id}`);
        },
        storeChanged: () => {
          forgotten.push("sensors:refresh");
        },
      },
    };
    await withForgottenRecord(memory, "c1", async () => {
      forgotten.push("then");
      return undefined;
    });
    expect(forgotten).toEqual(["sensors:c1", "sensors:refresh", "then"]);
  });

  // Review — S5 (second reviewer), finding 6: resolving the target before the
  // delete read the removed computer back and selected it again.
  test("removeComputer resolves the sensor target only AFTER the delete landed", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    const order: string[] = [];
    const memory = {
      ...a.memory,
      sensors: {
        forgetComputer: (id: string) => {
          order.push(`forget:${id}`);
        },
        storeChanged: () => {
          order.push("refresh");
        },
      },
    };
    await removeComputer(memory, "c1", async () => {
      await Promise.resolve();
      order.push("deleted");
    });
    expect(order).toEqual(["forget:c1", "deleted", "refresh"]);
  });

  test("a failed delete still resolves the target (the store may have changed half-way)", async () => {
    const a = app({ id: "c1", deviceKey: "KEY-1" });
    const order: string[] = [];
    const memory = {
      ...a.memory,
      sensors: { forgetComputer: () => {}, storeChanged: () => order.push("refresh") },
    };
    await expect(
      removeComputer(memory, "c1", async () => {
        throw new Error("keychain");
      }),
    ).rejects.toThrow("keychain");
    expect(order).toEqual(["refresh"]);
  });
});

// docs/feat/mobile-notifications.md Design 6 / N4: the extension's copy of the
// paired computers follows every store change.
describe("the push directory follows the store (N4)", () => {
  test("withForgottenRecord rewrites it once the record changed, BEFORE the caller re-reads", async () => {
    // Mutation: drop the hook → the NSE keeps a peer whose pinned key is stale,
    // so a re-paired computer's pushes render as unverifiable (F9).
    const store = { id: "c1", deviceKey: "OLD-KEY" };
    const a = app(store);
    const steps: string[] = [];
    const memory = {
      ...a.memory,
      pushDirectory: async () => {
        steps.push("directory");
        return "written";
      },
    };
    await withForgottenRecord(memory, store.id, async () => {
      steps.push("then");
      return undefined;
    });
    expect(steps).toEqual(["directory", "then"]);
  });

  test("a failing rewrite never fails the pairing (the extension then shows placeholders)", async () => {
    const store = { id: "c1", deviceKey: "OLD-KEY" };
    const a = app(store);
    const memory = {
      ...a.memory,
      pushDirectory: async () => {
        throw new Error("keychain locked");
      },
    };
    expect(await withForgottenRecord(memory, store.id, async () => "done")).toBe("done");
  });

  test("a memory without the hook is unchanged (every other caller)", async () => {
    const a = app({ id: "c1", deviceKey: "KEY" });
    expect(await withForgottenRecord(a.memory, "c1", async () => 1)).toBe(1);
  });
});

// docs/fix/mobile-remove-project-slow.md: removal is local, so it never waits for
// a computer that may not answer.
describe("removal completes without waiting on the network", () => {
  /** A memory whose dial never lands. */
  function dialling() {
    const links = createLinkRegistry<Link>({
      open: () => new Promise<Link>(() => {}),
      close: async () => {},
    });
    void links.get("c1");
    return { links, diagnoses: new Map(), records: new Map() };
  }

  test("forgetComputer settles while the dial is still in flight (mutation: await release → red)", async () => {
    let settled = false;
    void forgetComputer(dialling(), "c1").then(() => {
      settled = true;
    });
    await macrotask();
    expect(settled).toBe(true);
  });

  test("a close that rejects is ignored", async () => {
    const links = createLinkRegistry<Link>({
      open: async (id) => ({ id, deviceKey: "KEY" }),
      close: async () => {
        throw new Error("socket already gone");
      },
    });
    await links.get("c1");
    await forgetComputer({ links, diagnoses: new Map(), records: new Map() }, "c1");
    await macrotask();
  });

  test("removeComputer removes while the dial is pending, THEN rewrites the push directory", async () => {
    const steps: string[] = [];
    const memory = {
      ...dialling(),
      pushDirectory: async () => {
        steps.push("pushDirectory");
      },
    };
    void removeComputer(memory, "c1", async () => {
      steps.push("remove");
    });
    await macrotask();
    expect(steps).toEqual(["remove", "pushDirectory"]);
  });

  test("a rejecting remove rejects, and the directory is still rewritten", async () => {
    const steps: string[] = [];
    const memory = {
      ...dialling(),
      pushDirectory: async () => {
        steps.push("pushDirectory");
      },
    };
    await expect(
      removeComputer(memory, "c1", async () => {
        throw new Error("keychain locked");
      }),
    ).rejects.toThrow("keychain locked");
    expect(steps).toEqual(["pushDirectory"]);
  });

  test("a failing rewrite never fails the removal", async () => {
    let removed = false;
    const memory = {
      ...dialling(),
      pushDirectory: async () => {
        throw new Error("keychain locked");
      },
    };
    await removeComputer(memory, "c1", async () => {
      removed = true;
    });
    expect(removed).toBe(true);
  });
});
