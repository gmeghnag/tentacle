/**
 * The Keychain computer store (docs/feat/mobile-pairing-screen.md 11b.1, Design
 * "Computer store"). A fake `SecureKV` records every call AND its options, and
 * can throw on the Nth call — the crash between two writes, with no transaction
 * to hide behind.
 *
 * Each test names the mutation that must turn it red (§9), and Execution records
 * that mutation being run.
 */
import { describe, expect, test } from "bun:test";
import {
  type ComputerEntry,
  INDEX_KEY,
  type PairedComputer,
  type PqPairedComputer,
  READABLE_STORE_VERSIONS,
  STORE_VERSION,
  type SecureKV,
  type SecureSetOptions,
  StoreUnreadable,
  computerIdOf,
  computerKeyOf,
  createComputerStore,
  projectRecordId,
} from "../src/computer-store.ts";
import { TEST_COMPUTER_PQ_ID, TEST_PQ_KEY } from "./support/phone-pq.ts";

/** The class every write must carry (Owner Q3). A distinct number: a default cannot fake it. */
const THIS_DEVICE_ONLY = 4_242;

const computer = (id: string, over: Partial<PairedComputer> = {}): PqPairedComputer => ({
  id,
  name: `Mac ${id}`,
  computerKey: `key-${id}-${"k".repeat(30)}`,
  addresses: ["ws://127.0.0.1:4000/e2e"],
  deviceName: "iPhone",
  pairedAt: 1_700_000_000_000,
  computerPqId: TEST_COMPUTER_PQ_ID,
  ...over,
});

const PQ_KEY = TEST_PQ_KEY;

interface Call {
  readonly op: "get" | "set" | "delete";
  readonly key: string;
  readonly value?: string;
  readonly options?: SecureSetOptions;
}

interface FakeKV extends SecureKV {
  readonly calls: readonly Call[];
  readonly items: Map<string, string>;
  /** Make the Nth (1-based) write/delete throw, like a Keychain that fails. */
  failOn(callNumber: number): void;
  /** Make the NEXT `get` of `key` throw (an OS read error, F-K4). */
  failRead(key: string): void;
  readonly writes: () => readonly Call[];
}

function fakeKV(seed: Record<string, string> = {}): FakeKV {
  const items = new Map<string, string>(Object.entries(seed));
  const calls: Call[] = [];
  let failAt = -1;
  const readFailures = new Set<string>();
  const kv: FakeKV = {
    calls,
    items,
    failOn(callNumber: number) {
      failAt = callNumber;
    },
    failRead(key: string) {
      readFailures.add(key);
    },
    writes: () => calls.filter((call) => call.op !== "get"),
    async get(key: string) {
      calls.push({ op: "get", key });
      if (readFailures.delete(key)) {
        throw new Error("keychain read failed");
      }
      return items.get(key) ?? null;
    },
    async set(key: string, value: string, options: SecureSetOptions) {
      calls.push({ op: "set", key, value, options });
      if (calls.filter((c) => c.op !== "get").length === failAt) {
        throw new Error("keychain write failed");
      }
      items.set(key, value);
    },
    async delete(key: string) {
      calls.push({ op: "delete", key });
      if (calls.filter((c) => c.op !== "get").length === failAt) {
        throw new Error("keychain delete failed");
      }
      items.delete(key);
    },
  };
  return kv;
}

const store = (kv: SecureKV) => createComputerStore({ kv, keychainAccessible: THIS_DEVICE_ONLY });

const paired = (entries: readonly ComputerEntry[]): readonly PairedComputer[] =>
  entries.flatMap((entry) => (entry.state === "paired" ? [entry.computer] : []));

describe("the Keychain computer store", () => {
  test("round trip: two computers come back in order", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.add(computer("b"), "priv-b", PQ_KEY);
    const entries = await s.list();
    expect(entries.map((entry) => entry.state)).toEqual(["paired", "paired"]);
    expect(paired(entries)).toEqual([computer("a"), computer("b")]);
    const a = await s.get("a");
    expect(a?.deviceKey).toBe("priv-a");
    expect(a?.computerKey).toBe(computer("a").computerKey);
    expect(await s.get("missing")).toBeUndefined();
  });

  test("the private key lives ONLY in its computer's item (mutation: put it in the index → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    expect(kv.items.get(computerKeyOf("a"))).toContain("priv-a");
    // The index carries ids and nothing else: no key, no name, no address.
    expect(JSON.parse(kv.items.get(INDEX_KEY) ?? "null")).toEqual({ v: 2, ids: ["a"] });
  });

  test("every set carries AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY (mutation: drop the option → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.remove("a");
    const sets = kv.calls.filter((call) => call.op === "set");
    expect(sets.length).toBeGreaterThanOrEqual(2);
    for (const set of sets) {
      expect(set.options).toEqual({ keychainAccessible: THIS_DEVICE_ONLY });
    }
  });

  test("a record an older build wrote (no thisDeviceName) still loads, and sends no label", async () => {
    // docs/feat/session-auto-accept.md D7 (Review round 1, HIGH 2): the label a
    // pairing now records is OPTIONAL, so an update never makes an existing
    // paired computer unreadable (F-K3 — the newer app must find it intact).
    // Mutation: require the field → the whole computer reads `broken`.
    const kv = fakeKV();
    const store = createComputerStore({ kv, keychainAccessible: THIS_DEVICE_ONLY });
    await store.add(computer("old"), "priv-old", PQ_KEY);
    // Rewrite the item as the build BEFORE the label would have written it.
    const key = [...kv.items.keys()].find((k) => k !== "index" && k.includes("old"));
    if (key === undefined) throw new Error("no item written");
    const stored = JSON.parse(kv.items.get(key) ?? "{}") as Record<string, unknown>;
    const { thisDeviceName: _dropped, ...withoutLabel } = stored;
    kv.items.set(key, JSON.stringify(withoutLabel));
    const entries = await store.list();
    expect(entries.map((entry) => entry.state)).toEqual(["paired"]);
    const loaded = entries[0];
    if (loaded?.state !== "paired") throw new Error("not paired");
    expect(loaded.computer.thisDeviceName).toBeUndefined();
    // And a record that HAS one gives it back (the phone's `ClientInfo.host`).
    await store.add(computer("new", { thisDeviceName: "Gabriel's iPhone" }), "priv-new", PQ_KEY);
    const after = await store.list();
    const fresh = after.find((entry) => entry.state === "paired" && entry.computer.id === "new");
    if (fresh?.state !== "paired") throw new Error("not paired");
    expect(fresh.computer.thisDeviceName).toBe("Gabriel's iPhone");
  });

  test("add writes the ITEM before the index: a crash on the index leaves it unlisted (mutation: swap → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    // Write 1 = the item, write 2 = the index: fail the second.
    kv.failOn(2);
    await expect(s.add(computer("a"), "priv-a", PQ_KEY)).rejects.toThrow("keychain write failed");
    // The item landed (an orphan — F-P13), the index did not, so it is not listed.
    expect(kv.items.has(computerKeyOf("a"))).toBe(true);
    expect(await s.list()).toEqual([]);
    // The write order is the property, not just the outcome.
    expect(kv.writes().map((call) => call.key)).toEqual([computerKeyOf("a"), INDEX_KEY]);
  });

  test("remove deletes the INDEX entry before the item: a crash on the delete still unlists it (mutation: swap → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.add(computer("b"), "priv-b", PQ_KEY);
    const before = kv.writes().length;
    // The remove's second write (the item delete) fails.
    kv.failOn(before + 2);
    await expect(s.remove("a")).rejects.toThrow("keychain delete failed");
    expect(await s.list()).toEqual([{ id: "b", state: "paired", computer: computer("b") }]);
    expect(
      kv
        .writes()
        .slice(before)
        .map((call) => `${call.op}:${call.key}`),
    ).toEqual([`set:${INDEX_KEY}`, `delete:${computerKeyOf("a")}`]);
  });

  test("an unknown version is StoreUnreadable and NOTHING is ever written while it stands (mutation: reset to empty → red)", async () => {
    const kv = fakeKV({ [INDEX_KEY]: JSON.stringify({ v: 99, ids: ["a"] }) });
    const s = store(kv);
    await expect(s.list()).rejects.toBeInstanceOf(StoreUnreadable);
    await expect(s.get("a")).rejects.toBeInstanceOf(StoreUnreadable);
    // An ADD must not "repair" it: a downgraded app would erase a newer app's computers.
    await expect(s.add(computer("b"), "priv-b", PQ_KEY)).rejects.toBeInstanceOf(StoreUnreadable);
    expect(kv.writes()).toEqual([]);
    // The newer app's bytes are still exactly what it wrote.
    expect(kv.items.get(INDEX_KEY)).toBe(JSON.stringify({ v: 99, ids: ["a"] }));
  });

  test("garbage in the index is StoreUnreadable too, and nothing is written", async () => {
    const kv = fakeKV({ [INDEX_KEY]: "{not json" });
    const s = store(kv);
    await expect(s.list()).rejects.toBeInstanceOf(StoreUnreadable);
    await expect(s.remove("a")).rejects.toBeInstanceOf(StoreUnreadable);
    expect(kv.writes()).toEqual([]);
  });

  test("a failed READ rejects, it is never an empty list (mutation: catch → [] → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    kv.failRead(INDEX_KEY);
    await expect(s.list()).rejects.toThrow("keychain read failed");
  });

  test("a missing/unreadable ITEM makes that computer `broken`; the rest still load (F-K2)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.add(computer("b"), "priv-b", PQ_KEY);
    kv.items.delete(computerKeyOf("a"));
    kv.items.set(computerKeyOf("b"), JSON.stringify({ v: 1, id: "b", name: "Mac b" }));
    const entries = await s.list();
    expect(entries).toEqual([
      { id: "a", state: "broken", name: "a" },
      { id: "b", state: "broken", name: "b" },
    ]);
    // The dial path has nothing to dial for them.
    expect(await s.get("a")).toBeUndefined();
  });

  test("re-adding an id REPLACES its record and keeps ONE index entry (Owner Q7)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-old", PQ_KEY);
    await s.add(computer("a", { name: "Mac a renamed" }), "priv-new", PQ_KEY);
    expect((await s.list()).map((entry) => entry.state)).toEqual(["paired"]);
    expect(JSON.parse(kv.items.get(INDEX_KEY) ?? "null")).toEqual({ v: 2, ids: ["a"] });
    expect((await s.get("a"))?.deviceKey).toBe("priv-new");
    expect((await s.get("a"))?.name).toBe("Mac a renamed");
  });

  test("concurrent add + remove are serialised: the index never interleaves (F-K7)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    // Fired without awaiting: both queue on the store's own write chain.
    const adding = s.add(computer("b"), "priv-b", PQ_KEY);
    const removing = s.remove("a");
    const listRightAfter = s.list();
    await Promise.all([adding, removing, listRightAfter]);
    expect(await s.list()).toEqual([{ id: "b", state: "paired", computer: computer("b") }]);
    // The index is written twice and never overlaps: each `set` sees the previous.
    const indexWrites = kv
      .writes()
      .filter((call) => call.key === INDEX_KEY)
      .map((call) => JSON.parse(call.value ?? "null").ids);
    expect(indexWrites).toEqual([["a"], ["a", "b"], ["b"]]);
    // The add's item write lands before its own index write, and the remove's
    // index write before its delete: no interleaving across the two operations.
    const order = kv.writes().map((call) => `${call.op}:${call.key}`);
    expect(order).toEqual([
      `set:${computerKeyOf("a")}`,
      `set:${INDEX_KEY}`,
      `set:${computerKeyOf("b")}`,
      `set:${INDEX_KEY}`,
      `set:${INDEX_KEY}`,
      `delete:${computerKeyOf("a")}`,
    ]);
  });
});

describe("the push registration fingerprint (docs/feat/mobile-push.md P9)", () => {
  test("setPush remembers it, and get() HANDS IT BACK (mutation: drop it from storedComputerOf → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.setPush("a", { hash: "64:aaa|7:sandbox|43:kkk", registeredAt: 1_700 });
    const read = await s.get("a");
    expect(read?.push).toEqual({ hash: "64:aaa|7:sandbox|43:kkk", registeredAt: 1_700 });
    // The public half never carries it: a list row cannot leak a fingerprint.
    const listed = await s.list();
    expect(listed[0]?.state === "paired" && "push" in listed[0].computer).toBe(false);
  });

  test("setPush(undefined) forgets it and keeps every other field", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.setPush("a", { hash: "h", registeredAt: 2 });
    await s.setPush("a", undefined);
    const read = await s.get("a");
    expect(read?.push).toBeUndefined();
    expect(read?.deviceKey).toBe("priv-a");
    expect(read?.addresses).toEqual(["ws://127.0.0.1:4000/e2e"]);
  });

  test("setPush for an id the index does not list writes NOTHING (no orphan item)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.setPush("ghost", { hash: "h", registeredAt: 3 });
    expect(kv.items.get(computerKeyOf("ghost"))).toBeUndefined();
  });

  test("a malformed stored fingerprint is DROPPED, and the computer still loads", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    const raw = JSON.parse(kv.items.get(computerKeyOf("a")) ?? "{}") as Record<string, unknown>;
    kv.items.set(computerKeyOf("a"), JSON.stringify({ ...raw, push: { hash: 7 } }));
    const read = await s.get("a");
    expect(read?.push).toBeUndefined();
    expect(read?.deviceKey).toBe("priv-a");
  });

  test("an `off` DEBT round-trips through the store (mutation: return only `{hash, registeredAt}` → red)", async () => {
    // Review round 2, R2-1: the toggle-off while a computer is not connected
    // stores `{hash:"", registeredAt, off:true}`, and this reader used to
    // rebuild the record WITHOUT `off`, so the debt was invisible in the app and
    // the daemon kept pushing to a phone whose owner said stop. The type gap is
    // why TS was silent; this test is the contract that closes it.
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    await s.setPush("a", { hash: "", registeredAt: 9, off: true });
    expect((await s.get("a"))?.push).toEqual({ hash: "", registeredAt: 9, off: true });
  });

  test("an `off` that is not exactly `true` is not invented into a debt", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    const raw = JSON.parse(kv.items.get(computerKeyOf("a")) ?? "{}") as Record<string, unknown>;
    kv.items.set(
      computerKeyOf("a"),
      JSON.stringify({ ...raw, push: { hash: "h", registeredAt: 1, off: "yes" } }),
    );
    // Readable, but not this build's debt: an unregister nobody asked for is a
    // bug of its own, so the field is dropped rather than coerced.
    expect((await s.get("a"))?.push).toEqual({ hash: "h", registeredAt: 1 });
  });

  test("a RE-PAIR forgets the fingerprint: the device id changed, so the old one means nothing", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-old", PQ_KEY);
    await s.setPush("a", { hash: "h", registeredAt: 4 });
    await s.add(computer("a"), "priv-new", PQ_KEY);
    expect((await s.get("a"))?.push).toBeUndefined();
  });
});

describe("per-project records (docs/feat/mobile-projects.md §6)", () => {
  const P = { key: "tentacle-aaaaaaaaaaaa", cwd: "/u/tentacle", label: "tentacle" };
  const Q = { key: "assistant-bbbbbbbbbbbb", cwd: "/u/assistant", label: "assistant" };
  const projectRecord = (project: typeof P): PqPairedComputer =>
    computer(projectRecordId("mac", project.key), { computerId: "mac", project });

  test("projectRecordId is stable, Keychain-safe and per project", () => {
    const p = projectRecordId("mac", P.key);
    expect(p).toBe(projectRecordId("mac", P.key));
    expect(p).not.toBe(projectRecordId("mac", Q.key));
    expect(p).not.toBe(projectRecordId("other", P.key));
    expect(p).toMatch(/^mac\.[0-9a-f]{16}$/);
    expect(projectRecordId("mac", "we/ird key")).toMatch(/^mac\.[0-9a-f]{16}$/);
  });

  test("two projects of ONE computer coexist, each with its own key, both carrying computerId + project (mutation: drop projectFieldsOf in add → red)", async () => {
    const s = store(fakeKV());
    await s.add(projectRecord(P), "priv-p", PQ_KEY);
    await s.add(projectRecord(Q), "priv-q", PQ_KEY);
    const listed = paired(await s.list());
    expect(listed).toEqual([projectRecord(P), projectRecord(Q)]);
    expect((await s.get(projectRecordId("mac", P.key)))?.deviceKey).toBe("priv-p");
    expect((await s.get(projectRecordId("mac", Q.key)))?.deviceKey).toBe("priv-q");
    expect(listed.map(computerIdOf)).toEqual(["mac", "mac"]);
  });

  test("a re-pair of the SAME project replaces its record (one index entry, new key)", async () => {
    const s = store(fakeKV());
    await s.add(projectRecord(P), "priv-1", PQ_KEY);
    await s.add(projectRecord(Q), "priv-q", PQ_KEY);
    await s.add(projectRecord(P), "priv-2", PQ_KEY);
    expect((await s.list()).map((entry) => entry.id)).toEqual([
      projectRecordId("mac", P.key),
      projectRecordId("mac", Q.key),
    ]);
    expect((await s.get(projectRecordId("mac", P.key)))?.deviceKey).toBe("priv-2");
  });

  test("a legacy record (no computerId / project) still reads; computerIdOf falls back to its id", async () => {
    const s = store(fakeKV());
    await s.add(computer("mac"), "priv", PQ_KEY);
    const [legacy] = paired(await s.list());
    expect(legacy).toEqual(computer("mac"));
    expect(legacy === undefined ? "" : computerIdOf(legacy)).toBe("mac");
  });

  test("a malformed project is dropped and the record still loads (read as legacy)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("mac"), "priv", PQ_KEY);
    const raw = JSON.parse(kv.items.get(computerKeyOf("mac")) ?? "{}");
    kv.items.set(computerKeyOf("mac"), JSON.stringify({ ...raw, project: { key: 1 } }));
    const got = await s.get("mac");
    expect(got?.deviceKey).toBe("priv");
    expect(got?.project).toBeUndefined();
  });

  test("setProject names a legacy record's project, keeps every other field, and writes once per change (mutation: drop the same-value guard → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("mac"), "priv", PQ_KEY);
    await s.setPush("mac", { hash: "h", registeredAt: 1 });
    await s.setProject("mac", P);
    const got = await s.get("mac");
    expect(got?.project).toEqual(P);
    expect(got?.deviceKey).toBe("priv");
    expect(got?.push).toEqual({ hash: "h", registeredAt: 1 });
    const writes = kv.writes().length;
    await s.setProject("mac", P);
    expect(kv.writes().length).toBe(writes);
  });

  test("setProject for an id the index does not list writes NOTHING", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.setProject("ghost", P);
    expect(kv.writes()).toEqual([]);
  });
});

describe("fix/mobile-connect-latency T3: the persisted winning address (Owner Q1)", () => {
  const TWO = ["ws://203.0.113.8:4000/e2e", "wss://relay.example/d/x/e2e"];

  test("setLastAddress round-trips through get() and keeps every other field (mutation: drop it from storedComputerOf → red)", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a", { addresses: TWO }), "priv-a", PQ_KEY);
    await s.setLastAddress("a", TWO[1] ?? "");
    const read = await s.get("a");
    expect(read?.lastAddress).toBe("wss://relay.example/d/x/e2e");
    expect(read?.deviceKey).toBe("priv-a");
    expect(read?.addresses).toEqual(TWO);
  });

  test("an address the record does not list, an unchanged one, or an unlisted id writes NOTHING", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a", { addresses: TWO }), "priv-a", PQ_KEY);
    await s.setLastAddress("a", TWO[0] ?? "");
    const writes = kv.writes().length;
    await s.setLastAddress("a", "ws://elsewhere:1/e2e");
    await s.setLastAddress("a", TWO[0] ?? "");
    await s.setLastAddress("ghost", TWO[0] ?? "");
    expect(kv.writes().length).toBe(writes);
    expect(kv.items.get(computerKeyOf("ghost"))).toBeUndefined();
  });

  test("a record an older build wrote (no lastAddress) loads without one; a malformed one is dropped", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    expect((await s.get("a"))?.lastAddress).toBeUndefined();
    const raw = JSON.parse(kv.items.get(computerKeyOf("a")) ?? "{}") as Record<string, unknown>;
    kv.items.set(computerKeyOf("a"), JSON.stringify({ ...raw, lastAddress: 42 }));
    const read = await s.get("a");
    expect(read?.lastAddress).toBeUndefined();
    expect(read?.deviceKey).toBe("priv-a");
  });
});

describe("pq-identity O8: store v2 (computerPqId + pqKey), v1 readable as repair", () => {
  /** A record exactly as the v1 build wrote it: no post-quantum fields. */
  const v1Record = (id: string) => ({
    v: 1,
    id,
    name: `Mac ${id}`,
    computerKey: `key-${id}-${"k".repeat(30)}`,
    addresses: ["ws://127.0.0.1:4000/e2e"],
    deviceName: "iPhone",
    pairedAt: 1_700_000_000_000,
    deviceKey: `priv-${id}`,
  });

  test("this build writes v2 and reads v1 + v2, nothing else", () => {
    expect(STORE_VERSION).toBe(2);
    expect([...READABLE_STORE_VERSIONS].sort()).toEqual([1, 2]);
  });

  test("a v1 index + item is listed as `repair`, never `paired`, and nothing is written (mutation: list v1 as paired → red)", async () => {
    const kv = fakeKV({
      [INDEX_KEY]: JSON.stringify({ v: 1, ids: ["old"] }),
      [computerKeyOf("old")]: JSON.stringify(v1Record("old")),
    });
    const entries = await store(kv).list();
    expect(entries.map((entry) => entry.state)).toEqual(["repair"]);
    expect(entries[0]?.state === "repair" ? entries[0].computer.name : "").toBe("Mac old");
    expect(kv.writes()).toEqual([]);
  });

  test("a v2 item whose pqKey is malformed lists as `repair` (fail closed)", async () => {
    const kv = fakeKV({
      [INDEX_KEY]: JSON.stringify({ v: 2, ids: ["a"] }),
      [computerKeyOf("a")]: JSON.stringify({
        ...v1Record("a"),
        v: 2,
        computerPqId: TEST_COMPUTER_PQ_ID,
        pqKey: { ...PQ_KEY, sigBackend: "noble" },
      }),
    });
    expect((await store(kv).list()).map((entry) => entry.state)).toEqual(["repair"]);
  });

  test("add writes v2 with computerPqId + pqKey; get round-trips both", async () => {
    const kv = fakeKV();
    const s = store(kv);
    await s.add(computer("a"), "priv-a", PQ_KEY);
    expect(JSON.parse(kv.items.get(computerKeyOf("a")) ?? "null").v).toBe(2);
    const read = await s.get("a");
    expect(read?.computerPqId).toBe(TEST_COMPUTER_PQ_ID);
    expect(read?.pqKey).toEqual(PQ_KEY);
    expect((await s.list()).map((entry) => entry.state)).toEqual(["paired"]);
  });

  test("re-pairing a v1 record replaces it (same id) and it lists as paired", async () => {
    const kv = fakeKV({
      [INDEX_KEY]: JSON.stringify({ v: 1, ids: ["a"] }),
      [computerKeyOf("a")]: JSON.stringify(v1Record("a")),
    });
    const s = store(kv);
    await s.add(computer("a"), "priv-new", PQ_KEY);
    expect((await s.list()).map((entry) => entry.state)).toEqual(["paired"]);
    expect((await s.get("a"))?.deviceKey).toBe("priv-new");
  });

  test("add refuses a malformed pqKey and writes NOTHING", async () => {
    const kv = fakeKV();
    await expect(
      store(kv).add(computer("a"), "priv-a", { ...PQ_KEY, keyRef: "" }),
    ).rejects.toBeInstanceOf(StoreUnreadable);
    expect(kv.writes()).toEqual([]);
  });

  test("a v3 item is StoreUnreadable → broken, never repaired", async () => {
    const kv = fakeKV({
      [INDEX_KEY]: JSON.stringify({ v: 2, ids: ["a"] }),
      [computerKeyOf("a")]: JSON.stringify({ ...v1Record("a"), v: 3 }),
    });
    expect((await store(kv).list()).map((entry) => entry.state)).toEqual(["broken"]);
  });
});
