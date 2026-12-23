import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type Guard,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  type KnownSessionUpdateParams,
  type LogCursor,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError } from "@tentacle/transport";
import {
  DAEMON_STATE_VERSIONS,
  DAEMON_STATE_VERSION_GUARDED,
  DAEMON_STATE_VERSION_OWNER,
  DAEMON_STATE_VERSION_OWNER_CARRY,
  type OwnerMarker,
  encodeOwnerMarker,
  parseStateFile,
} from "../src/daemon-state-file.ts";
import type { Attachment } from "../src/hosted-session.ts";
import { SessionHost } from "../src/session-host.ts";

/** A decision guard this `serve` HOLDS (S2 only checks it is held, never asks it). */
const HELD_GUARD = {
  endpoint: "000000000000",
  check: async () => ({ verdict: "block", cause: "unavailable", latencyMs: 0 }),
} as unknown as Guard;
import { LogSessionStore, type LogWrite } from "../src/session-log-store.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { FakeLog, FakeReader, META, asst, user } from "./support/log-fixture.ts";

// docs/feat/remote-access-u0c.md (T4 adopt, T5 release, T6 round trip): the SAME
// file changes owner — one uid, one copy, `messages` never cross the wire.
// Each test names the mutation that turns it red (AGENTS §9).
//
// The laptop is the `laptop: true` store (it writes only the log, no sidecar);
// the daemon is a `serve` rig over the SAME directory (U0b D1).

const ID = "s1";
const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};
const go = (text: string) => [{ type: "text" as const, text }];
const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await tick();
  }
}

/** The turn model: one text reply per call. */
class TurnModel implements ModelProvider {
  readonly id = "turn";
  calls = 0;
  async *stream(_r: ChatRequest): AsyncIterable<StreamEvent> {
    this.calls++;
    await tick();
    yield { type: "text", delta: `reply ${this.calls}` };
    yield { type: "done" };
  }
}

let dir: string;
let n = 0;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-release-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
const fresh = (): string => join(dir, `d${++n}`);

/** The laptop view of `where` (it writes only the log: a laptop uid has no sidecar). */
const laptopOf = (where: string): LogSessionStore => new LogSessionStore(where, { laptop: true });

/** A landed two-message log, written by the laptop. */
async function laptopLog(where: string): Promise<LogSessionStore> {
  const laptop = laptopOf(where);
  const reader = new FakeReader(ID);
  await laptop.write(reader.read(new FakeLog("L1").base([user("hi"), asst("ok")]), "cold"));
  return laptop;
}

/** The daemon: a `serve` persister + host on `where`, the same directory. */
function rig(
  where: string,
  store: LogSessionStore = new LogSessionStore(where),
  maxSessions?: number,
  /** Enable the schedule table (`SessionSchedules`), for the hand-over carry's tests. */
  scheduling?: true,
  /** This `serve` holds a decision guard (docs/feat/decision-guard.md D7). */
  guard?: true,
) {
  const errors: Error[] = [];
  const persister = new SessionPersister({
    store,
    cwd: META.cwd,
    model: META.model,
    onError: (e) => errors.push(e),
  });
  const host = new SessionHost({
    defaultCwd: META.cwd,
    persister,
    ...(maxSessions !== undefined ? { maxSessions } : {}),
    ...(scheduling === true ? { schedules: {} } : {}),
    ...(guard === true ? { answersAutoAccept: true, guard: () => HELD_GUARD } : {}),
    onTurnError: (e) => errors.push(e),
    createAgent: () => ({
      agent: new Agent({ model: new TurnModel(), tools: new ToolRegistry(), env }),
      permissions: new PermissionBroker(),
    }),
  } as ConstructorParameters<typeof SessionHost>[0]);
  return { host, persister, store, errors };
}

function sink() {
  const updates: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => updates.push(u) };
  return { attachment, updates };
}

/** A store whose next unit write fails (the fault is injected at the write op). */
class FlakyStore extends LogSessionStore {
  fail = false;
  /** `late`: the files land and THEN the op reports failure (the rename happened). */
  late = false;
  override async write(update: LogWrite): Promise<void> {
    if (this.fail) {
      this.fail = false;
      throw new Error("disk full");
    }
    await super.write(update);
    if (this.late) {
      this.late = false;
      throw new Error("fsync failed");
    }
  }
}

/** A store whose unit writes wait until the test lets them (the release window, R6). */
class SlowStore extends LogSessionStore {
  private gate: Promise<void> = Promise.resolve();
  private openGate: (() => void) | null = null;
  /** Every write from now on waits for `go`. */
  hold(): void {
    this.gate = new Promise<void>((resolve) => {
      this.openGate = resolve;
    });
  }
  go(): void {
    this.openGate?.();
    this.openGate = null;
  }
  override async write(update: LogWrite): Promise<void> {
    await this.gate;
    await super.write(update);
  }
}

const stateText = async (where: string): Promise<string> =>
  await readFile(join(where, `${ID}.state.json`), "utf8");
const stateOrNull = async (where: string): Promise<string | null> =>
  await readFile(join(where, `${ID}.state.json`), "utf8").catch(() => null);
const markerOf = (text: string): OwnerMarker => {
  const parsed = parseStateFile(text, ID);
  if (!parsed.ok) throw new Error(parsed.reason);
  if (parsed.value.kind !== "marker") throw new Error("the sidecar is a unit");
  return parsed.value.marker;
};
const logText = async (where: string): Promise<string> =>
  await readFile(join(where, `${ID}.jsonl`), "utf8");
const tipOf = async (where: string): Promise<LogCursor> => {
  const last =
    (await logText(where))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .at(-1) ?? "{}";
  const entry = JSON.parse(last) as { seq: number; id: string };
  return { seq: entry.seq, id: entry.id };
};

/** Hand the seeded log over, then adopt it on a fresh daemon rig. */
async function adopted(where: string, opts: { store?: LogSessionStore } = {}) {
  const laptop = await laptopLog(where);
  const head = await laptop.handToDaemon(ID);
  const r = rig(where, opts.store);
  const prepared = await r.host.prepareOpen({ sessionId: ID, adopt: true });
  const opened = r.host.open({ sessionId: ID, adopt: true }, sink().attachment, prepared);
  return { head, laptop, ...r, opened };
}

const errorOf = async (p: Promise<unknown>): Promise<RpcError> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(RpcError);
  return e as RpcError;
};

describe("T4 adopt over the daemon (design 4)", () => {
  test("A1 a flipped marker loads as the daemon's session: created false, the history is the log's, the list has it, the file is a unit", async () => {
    const where = fresh();
    const laptop = await laptopLog(where);
    await laptop.handToDaemon(ID);
    const { host } = rig(where);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    expect(prepared?.messages.map((m) => m.content)).toEqual(["hi", "ok"]);
    const opened = host.open({ sessionId: ID, adopt: true }, sink().attachment, prepared);
    expect(opened.created).toBe(false);
    expect(host.list({}).sessions.map((s) => s.sessionId)).toEqual([ID]);
    // The claim already ran (D3): the sidecar is a UNIT, so a laptop takeBack can no longer win.
    const state = parseStateFile(await stateText(where), ID);
    expect(state.ok && state.value.kind).toBe("unit");
  });

  test("A2 a prompt continues the SAME file and its lineage (one base, no new segment)", async () => {
    const where = fresh();
    const { opened, host } = await adopted(where);
    opened.hosted.prompt("t1", go("more"));
    await until(() => !opened.hosted.running);
    await opened.hosted.persisted();
    const after = await logText(where);
    const types = after
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => (JSON.parse(l) as { type?: string }).type);
    // The SAME file, its one uid: the daemon's cold write rebases the segment
    // (a `reload` base re-emits the history), never a new file, never an aside.
    expect(types.filter((t) => t === "base")).toHaveLength(1);
    expect(after).toContain("ok");
    expect(types).toContain("turn_end");
    expect(after).toContain("hi");
    // While the daemon owns it, the laptop view refuses to read it (U0b).
    expect((await laptopOf(where).load(ID)).status).toBe("unreadable");
    expect((await readdir(where)).filter((f) => f.includes(".aside"))).toEqual([]);
    expect(host.list({}).sessions[0]?.sessionId).toBe(ID);
  });

  test("A3 a retried adopt attaches (idempotent); two concurrent ones share one claim", async () => {
    const where = fresh();
    const laptop = await laptopLog(where);
    const head = await laptop.handToDaemon(ID);
    const { host } = rig(where);
    const [p1, p2] = await Promise.all([
      host.prepareOpen({ sessionId: ID, adopt: true }),
      host.prepareOpen({ sessionId: ID, adopt: true }),
    ]);
    expect(p1?.id).toBe(ID);
    expect(p2?.id).toBe(ID);
    const first = host.open({ sessionId: ID, adopt: true }, sink().attachment, p1);
    expect(first.created).toBe(false);
    const again = host.open({ sessionId: ID, adopt: true }, sink().attachment, p2);
    expect(again.created).toBe(false);
    expect(again.hosted).toBe(first.hosted);
    expect(host.list({}).sessions).toHaveLength(1);
    const state = parseStateFile(await stateText(where), ID);
    expect(state.ok && state.value.kind === "unit" ? state.value.sidecar.logHead : null).toEqual(
      head,
    );
  });

  test("A4 a laptop uid is refused InvalidParams, the files are byte-identical, and the id is NOT blocked", async () => {
    const where = fresh();
    const laptop = await laptopLog(where);
    const { host } = rig(where);
    const log = await logText(where);
    const e = await errorOf(host.prepareOpen({ sessionId: ID, adopt: true }));
    expect(e.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(e.message).toContain("was not handed to the daemon");
    expect(await logText(where)).toBe(log);
    expect(await stateOrNull(where)).toBeNull();
    // Not blocked: the laptop flips it, and the SAME daemon adopts it.
    const head = await laptop.handToDaemon(ID);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    expect(prepared?.id).toBe(ID);
    const claimed = parseStateFile(await stateText(where), ID);
    expect(
      claimed.ok && claimed.value.kind === "unit" ? claimed.value.sidecar.logHead : null,
    ).toEqual(head);
  });

  test("A5 a full daemon refuses TooManySessions BEFORE the claim (the marker is still the laptop's)", async () => {
    const where = fresh();
    const laptop = await laptopLog(where);
    await laptop.handToDaemon(ID);
    const before = await stateText(where);
    const { host } = rig(where, new LogSessionStore(where), 1);
    host.open({ sessionId: "other", create: true }, sink().attachment);
    // `prepareOpen` refuses synchronously (nothing written, no await behind it).
    const e = await errorOf(
      Promise.resolve().then(() => host.prepareOpen({ sessionId: ID, adopt: true })),
    );
    expect(e.code).toBe(DomainErrorCode.TooManySessions);
    expect(await stateText(where)).toBe(before);
  });

  test("A6 a create (or a seeded open) on a handed-over uid is refused: only a hand-over may take it", async () => {
    const where = fresh();
    const laptop = await laptopLog(where);
    await laptop.handToDaemon(ID);
    const { host } = rig(where);
    const log = await logText(where);
    const state = await stateText(where);
    const sync = (params: { sessionId: string; create?: boolean }) =>
      errorOf(Promise.resolve().then(() => host.prepareOpen(params)));
    const create = await sync({ sessionId: ID, create: true });
    expect(create.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(create.message).toContain("only a hand-over may take it");
    // A seeded open is the same create (a `/clear` fork sent to a handed-over uid).
    const seeded = await errorOf(
      host.prepareOpen({ sessionId: ID, messages: [{ role: "user", content: "over" }] }),
    );
    expect(seeded.code).toBe(JsonRpcErrorCode.InvalidParams);
    // Nothing was created, nothing was written: the handed-over files are byte-identical.
    expect(host.list({}).sessions).toEqual([]);
    expect(await logText(where)).toBe(log);
    expect(await stateText(where)).toBe(state);
    // The hand-over itself still works on the same daemon.
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    expect(prepared?.id).toBe(ID);
    expect(prepared?.messages.map((m) => m.content)).toEqual(["hi", "ok"]);
  });
});

describe("T5 release (design 5)", () => {
  test("R1 a running turn refuses with `turn` and changes nothing", async () => {
    const where = fresh();
    const { opened, host } = await adopted(where);
    opened.hosted.prompt("t1", go("long"));
    const e = await errorOf(host.release(ID, 1));
    expect(e.code).toBe(DomainErrorCode.ReleaseRefused);
    expect(e.data).toEqual({ reason: "turn" });
    expect(host.list({}).sessions.map((s) => s.sessionId)).toEqual([ID]);
    await until(() => !opened.hosted.running);
    await opened.hosted.persisted();
    const state = parseStateFile(await stateText(where), ID);
    expect(state.ok && state.value.kind).toBe("unit");
  });

  test("R2 another attached client refuses with `attached` (mutation: drop the `others` refusal → red)", async () => {
    const where = fresh();
    const { opened, host } = await adopted(where);
    host.open({ sessionId: ID }, sink().attachment);
    expect(opened.hosted.attachedCount).toBe(2);
    const e = await errorOf(host.release(ID, 1));
    expect(e.code).toBe(DomainErrorCode.ReleaseRefused);
    expect(e.data).toEqual({ reason: "attached" });
    expect(host.list({}).sessions).toHaveLength(1);
  });

  test("R3 success: session_closed BEFORE the answer, a laptop marker at the tip, gone from list and archive, the laptop reads and writes again", async () => {
    const where = fresh();
    const laptop = await laptopLog(where);
    await laptop.handToDaemon(ID);
    const { host } = rig(where);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    const a = sink();
    const opened = host.open({ sessionId: ID, adopt: true }, a.attachment, prepared);
    opened.hosted.prompt("t1", go("last"));
    await until(() => !opened.hosted.running);
    await opened.hosted.persisted();
    const tip = await tipOf(where);

    await host.release(ID, 1).then(() => a.updates.push({ update: { type: "answer" } } as never));
    const kinds = a.updates.map((u) => u.update.type);
    expect(kinds).toContain("session_closed");
    expect(String(kinds.at(-1))).toBe("answer");
    // The flip: a laptop marker whose logHead is the log's tip (the daemon's last turn).
    const marker = markerOf(await stateText(where));
    expect(marker.host).toBe("laptop");
    expect(marker.logHead).toEqual(tip);
    // Not listed, not archived.
    expect(host.list({}).sessions).toEqual([]);
    expect(host.archivedCount).toBe(0);
    // The laptop reads the whole history — the daemon's turn included — and writes again.
    const back = laptopOf(where);
    const loaded = await back.load(ID);
    expect(loaded.status).toBe("ok");
    if (loaded.status === "ok") {
      expect(loaded.record.messages.map((m) => m.content)).toContain("reply 1");
    }
    const reader = new FakeReader(ID);
    const log = new FakeLog("L2", tip);
    await back.write(
      reader.read(log.base([user("hi"), asst("ok"), user("after")], "reload"), "cold"),
    );
    expect(await logText(where)).toContain("after");
  });

  test("R5 a write that reported failure but LEFT the marker counts as a release (the re-read decides)", async () => {
    const where = fresh();
    const store = new FlakyStore(where);
    const { opened, host } = await adopted(where, { store });
    await opened.hosted.persisted();
    store.late = true;
    // The flip landed; only the answer was an error path: no restore, no error.
    await host.release(ID, 1);
    expect(markerOf(await stateText(where)).host).toBe("laptop");
    expect(host.list({}).sessions).toEqual([]);
  });

  test("R4 a failed write restores the session live + InternalError, and a second release lands", async () => {
    const where = fresh();
    const store = new FlakyStore(where);
    const { opened, host } = await adopted(where, { store });
    await opened.hosted.persisted();
    store.fail = true;
    const e = await errorOf(host.release(ID, 1));
    expect(e.code).toBe(JsonRpcErrorCode.InternalError);
    expect(e.message).toContain("the session stays on the daemon");
    // Back, live and detached, still the daemon's unit on disk.
    const live = host.list({}).sessions;
    expect(live.map((s) => s.sessionId)).toEqual([ID]);
    expect(live[0]?.attached).toBe(0);
    const state = parseStateFile(await stateText(where), ID);
    expect(state.ok && state.value.kind).toBe("unit");
    await host.release(ID, 1);
    expect(markerOf(await stateText(where)).host).toBe("laptop");
    expect(host.list({}).sessions).toEqual([]);
  });

  test("R6 the release window: while its write has not settled, no open may create or adopt the id", async () => {
    const where = fresh();
    const store = new SlowStore(where);
    const { opened, host } = await adopted(where, { store });
    await opened.hosted.persisted();
    store.hold();
    const releasing = host.release(ID, 1);
    // Out of the registry at once, still the daemon's on disk.
    expect(host.list({}).sessions).toEqual([]);
    const sync = (params: { sessionId: string; create?: boolean; adopt?: boolean }) =>
      errorOf(Promise.resolve().then(() => host.prepareOpen(params)));
    // A create would pass the `laptopOwned` check (the marker is the daemon's) and
    // write an empty session over the handed-back file; an adopt would claim it
    // while the release is moving it the other way.
    const create = await sync({ sessionId: ID, create: true });
    expect(create.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(create.message).toContain("being handed back");
    const adopt = await sync({ sessionId: ID, adopt: true });
    expect(adopt.code).toBe(JsonRpcErrorCode.InvalidParams);
    store.go();
    await releasing;
    // The window closed with the flip: the laptop marker is what a create meets now.
    expect(markerOf(await stateText(where)).host).toBe("laptop");
    const after = await sync({ sessionId: ID, create: true });
    expect(after.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(after.message).toContain("not hosted by the daemon");
  });
});

describe("T7 the hand-over carry (docs/feat/hop-carry-schedules.md D2/D4/D5)", () => {
  /** One armed recurring wake, `nextAt` in the near future (nothing fires in a test). */
  const job = () => ({
    id: "sc-1",
    kind: "every" as const,
    spec: "every 10m",
    intervalMs: 600_000,
    prompt: "check CI",
    createdAt: Date.now(),
    expiresAt: Date.now() + 7 * 86_400_000,
    nextAt: Date.now() + 600_000,
    fires: 0,
    failures: 0,
    createdBy: "",
  });

  test("A7 the marker's carry is merged into the CLAIMED sidecar: the wakes and auto-accept survive, armed at the same nextAt", async () => {
    // Mutation: `adopt` claiming without `carrying(loaded.record, loaded.carry)`
    // → no `schedules`, `autoAccept` false, nothing armed (red).
    const where = fresh();
    const laptop = await laptopLog(where);
    const wake = job();
    await laptop.handToDaemon(ID, { schedules: [wake], mode: "on" });
    const { host } = rig(where, new LogSessionStore(where), undefined, true);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    const opened = host.open({ sessionId: ID, adopt: true }, sink().attachment, prepared);
    // The claim's OWN unit holds them: the hand-over's commit IS the carry's.
    const state = parseStateFile(await stateText(where), ID);
    if (!state.ok || state.value.kind !== "unit") throw new Error("not the daemon's unit");
    expect(state.value.sidecar.schedules?.map((s) => [s.id, s.nextAt])).toEqual([
      ["sc-1", wake.nextAt],
    ]);
    expect(state.value.sidecar.autoAccept).toBe(true);
    // And live: the table is armed at the SAME slot, the switch is on.
    expect(
      opened.hosted
        .scheduleLink()
        ?.list()
        .map((s) => [s.id, s.nextAt]),
    ).toEqual([["sc-1", wake.nextAt]]);
    expect(opened.hosted.autoAccept).toBe("on");
  });

  test("R7 a release carries them into the laptop marker (v9); a session with nothing to carry stays a plain v6", async () => {
    // Mutation: `release` writing the marker without `carryOf(record)` → the
    // laptop's side opens with no wakes and auto-accept off (red).
    const where = fresh();
    const laptop = await laptopLog(where);
    const wake = job();
    await laptop.handToDaemon(ID, { schedules: [wake], mode: "on" });
    const { host } = rig(where, new LogSessionStore(where), undefined, true);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    const opened = host.open({ sessionId: ID, adopt: true }, sink().attachment, prepared);
    await opened.hosted.persisted();
    await host.release(ID, 1);
    const marker = markerOf(await stateText(where));
    expect(marker.host).toBe("laptop");
    expect(marker.schemaVersion).toBe(DAEMON_STATE_VERSION_OWNER_CARRY);
    expect(marker.carry?.schedules?.map((s) => [s.id, s.nextAt])).toEqual([["sc-1", wake.nextAt]]);
    expect(marker.carry?.mode).toBe("on");
    // What the LAPTOP's own read of that marker answers (the hop's `ownerOf`).
    const owner = await laptop.hopOwner(ID);
    expect(owner.owner).toBe("laptop");
    expect(owner.carry?.schedules?.map((s) => s.nextAt)).toEqual([wake.nextAt]);
    expect(owner.carry?.mode).toBe("on");

    // Nothing armed, auto-accept off: the marker keeps the v6 shape it had.
    const plain = fresh();
    const bare = await adopted(plain);
    await bare.opened.hosted.persisted();
    await bare.host.release(ID, 1);
    const plainMarker = markerOf(await stateText(plain));
    expect(plainMarker.schemaVersion).toBe(DAEMON_STATE_VERSION_OWNER);
    expect(plainMarker.carry).toBeUndefined();
    expect((await laptopOf(plain).hopOwner(ID)).carry).toBeUndefined();
  });

  test("C1 the carry's own rules: nothing to carry is byte-identical v6, a v6 marker with a carry is refused, an unknown version refuses the file", async () => {
    // Mutation: stamping v9 whatever the carry (`carried` hardcoded true) → the
    // byte-identity below goes red, and an older build would refuse empty markers.
    const head = { seq: 3, id: "e3" };
    const v6 = encodeOwnerMarker({ id: ID, host: "laptop", logHead: head });
    expect(encodeOwnerMarker({ id: ID, host: "laptop", logHead: head, carry: {} })).toBe(v6);
    expect(
      encodeOwnerMarker({ id: ID, host: "laptop", logHead: head, carry: { schedules: [] } }),
    ).toBe(v6);
    const parsed = parseStateFile(v6, ID);
    expect(
      parsed.ok && parsed.value.kind === "marker" ? parsed.value.marker.schemaVersion : 0,
    ).toBe(DAEMON_STATE_VERSION_OWNER);

    // v9 is for a NON-empty carry, and reads back with it.
    const v9 = encodeOwnerMarker({
      id: ID,
      host: "laptop",
      logHead: head,
      carry: { mode: "on" },
    });
    const got = parseStateFile(v9, ID);
    if (!got.ok || got.value.kind !== "marker") throw new Error("v9 did not parse");
    expect(got.value.marker.schemaVersion).toBe(DAEMON_STATE_VERSION_OWNER_CARRY);
    expect(got.value.marker.carry).toEqual({ mode: "on" });

    // A v6 stamp carrying a `carry` is not a v6 file (never a half-load)…
    const twinned = JSON.parse(v9) as Record<string, unknown>;
    twinned.schemaVersion = DAEMON_STATE_VERSION_OWNER;
    expect(parseStateFile(JSON.stringify(twinned), ID).ok).toBe(false);
    // …and a v9 carrying NOTHING is refused (it would be a v6 twin).
    const empty = { ...JSON.parse(v9), carry: {} };
    expect(parseStateFile(JSON.stringify(empty), ID).ok).toBe(false);

    // An older build's list stops at 8, so it reads a v9 file as UNKNOWN and
    // refuses it — the same path this build takes on a version it never heard of.
    expect(DAEMON_STATE_VERSION_OWNER_CARRY).toBe(9);
    expect(DAEMON_STATE_VERSIONS.filter((v) => v < DAEMON_STATE_VERSION_OWNER_CARRY).at(-1)).toBe(
      8,
    );
    const unknown = parseStateFile(JSON.stringify({ ...JSON.parse(v6), schemaVersion: 11 }), ID);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.reason).toContain("written by another tentacle version");
    }
  });
});

describe("decision-guard R4.1: the switch on the hand-over's disk carry", () => {
  const job = () => ({
    id: "sc-1",
    kind: "every" as const,
    spec: "every 10m",
    intervalMs: 600_000,
    prompt: "check CI",
    createdAt: 1,
    expiresAt: 2,
    nextAt: 3,
    fires: 0,
    failures: 0,
    createdBy: "",
  });

  test("a v9 marker today's encoder wrote (`autoAccept: true`) still reads `on`", () => {
    // Golden: what `main`'s `encodeOwnerMarker` writes for a carry holding the
    // switch (.tentacle/tmp/decision-guard/golden: byte-identical to this build).
    const v9 = `${JSON.stringify({
      format: "tentacle-daemon-state",
      schemaVersion: 9,
      id: ID,
      host: "laptop",
      logHead: { seq: 3, id: "e3" },
      carry: { autoAccept: true },
    })}\n`;
    expect(
      encodeOwnerMarker({
        id: ID,
        host: "laptop",
        logHead: { seq: 3, id: "e3" },
        carry: { mode: "on" },
      }),
    ).toBe(v9);
    const got = parseStateFile(v9, ID);
    if (!got.ok || got.value.kind !== "marker") throw new Error("v9 did not parse");
    expect(got.value.marker.carry).toEqual({ mode: "on" });
  });

  test("a guarded carry is v10 (even beside schedules) and a v9 holding `guarded` is refused", () => {
    // Mutation: drop the `guarded` branch of the version choice → v9 (red), the
    // fail-open an older build would read as `on`.
    const head = { seq: 3, id: "e3" };
    const v10 = encodeOwnerMarker({
      id: ID,
      host: "laptop",
      logHead: head,
      carry: { schedules: [job()], mode: "guarded" },
    });
    const parsed = JSON.parse(v10) as { schemaVersion: number; carry: Record<string, unknown> };
    expect(parsed.schemaVersion).toBe(DAEMON_STATE_VERSION_GUARDED);
    expect(parsed.carry.autoAccept).toBe("guarded");
    const back = parseStateFile(v10, ID);
    if (!back.ok || back.value.kind !== "marker") throw new Error("v10 did not parse");
    expect(back.value.marker.carry?.mode).toBe("guarded");
    // A buggy writer's v9 holding `guarded`: refused (never read as on, never downgraded).
    const v9 = JSON.stringify({ ...parsed, schemaVersion: DAEMON_STATE_VERSION_OWNER_CARRY });
    expect(parseStateFile(v9, ID).ok).toBe(false);
    // A v10 marker whose carry does not hold `guarded` is not a v10 file.
    const onAt10 = JSON.stringify({ ...parsed, carry: { autoAccept: true } });
    expect(parseStateFile(onAt10, ID).ok).toBe(false);
  });

  test("a guarded hand-over → adopt → the claimed sidecar is v10 `guarded`, and the session is guarded", async () => {
    // Mutation: `carrying` mapping `guarded` to `on` → the sidecar is v1 `true` (red).
    const where = fresh();
    const laptop = await laptopLog(where);
    await laptop.handToDaemon(ID, { mode: "guarded" });
    const marker = markerOf(await stateText(where));
    expect(marker.schemaVersion).toBe(DAEMON_STATE_VERSION_GUARDED);
    const { host } = rig(where, new LogSessionStore(where), undefined, true, true);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    const opened = host.open({ sessionId: ID, adopt: true }, sink().attachment, prepared);
    await opened.hosted.persisted();
    const text = await stateText(where);
    const state = parseStateFile(text, ID);
    if (!state.ok || state.value.kind !== "unit") throw new Error("not the daemon's unit");
    expect(state.value.sidecar.schemaVersion).toBe(DAEMON_STATE_VERSION_GUARDED);
    expect(state.value.sidecar.autoAccept).toBe("guarded");
    expect(opened.hosted.autoAccept).toBe("guarded");
    // Released back: the marker carries `guarded` again, at v10.
    await host.release(ID, 1);
    const back = markerOf(await stateText(where));
    expect(back.schemaVersion).toBe(DAEMON_STATE_VERSION_GUARDED);
    expect(back.carry?.mode).toBe("guarded");
  });
  test("a guarded hand-over to a daemon that cannot guard lands OFF — never on", async () => {
    // docs/feat/decision-guard.md P3 + D7. Mutation: `carrying` ignoring
    // `canGuard` → the session is `guarded` on a host with no guard (red here).
    const where = fresh();
    const laptop = await laptopLog(where);
    await laptop.handToDaemon(ID, { mode: "guarded" });
    const { host } = rig(where, new LogSessionStore(where), undefined, true);
    const prepared = await host.prepareOpen({ sessionId: ID, adopt: true });
    const opened = host.open({ sessionId: ID, adopt: true }, sink().attachment, prepared);
    await opened.hosted.persisted();
    expect(opened.hosted.autoAccept).toBe("off");
    const state = parseStateFile(await stateText(where), ID);
    if (!state.ok || state.value.kind !== "unit") throw new Error("not the daemon's unit");
    expect(state.value.sidecar.autoAccept).toBeUndefined();
    expect(state.value.sidecar.schemaVersion).toBeLessThan(DAEMON_STATE_VERSION_GUARDED);
  });
});

describe("T6 round trip on a real store (one uid, one file, no aside)", () => {
  test("laptop log → handToDaemon → adopt → prompt → release → the laptop's load has the daemon's turn", async () => {
    const where = fresh();
    const { opened, host } = await adopted(where);
    opened.hosted.prompt("t1", go("daemon turn"));
    await until(() => !opened.hosted.running);
    await opened.hosted.persisted();
    await host.release(ID, 1);
    const loaded = await laptopOf(where).load(ID);
    expect(loaded.status).toBe("ok");
    if (loaded.status === "ok") {
      const texts = loaded.record.messages.map((m) => m.content);
      expect(texts.slice(0, 2)).toEqual(["hi", "ok"]);
      expect(texts).toContain("reply 1");
    }
    const names = await readdir(where);
    expect(names.filter((f) => f.includes(".aside"))).toEqual([]);
    expect(names).toContain(`${ID}.jsonl`);
  });
});
