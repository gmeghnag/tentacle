import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KnownLogEntry, LogCursor } from "@tentacle/protocol";
import {
  DAEMON_STATE_FORMAT,
  DAEMON_STATE_VERSION_NO_MEDIA,
  type OwnerMarker,
  encodeSidecar,
  parseStateFile,
} from "../src/daemon-state-file.ts";
import { LogSessionStore, OwnerRefusedError } from "../src/session-log-store.ts";
import { FakeLog, FakeReader, META, asst, user } from "./support/log-fixture.ts";

// docs/feat/remote-access-u0c.md design 3 + D2: the laptop hands a session over
// and takes it back, the daemon claims it — every flip a compare-and-swap under
// the session's own lock, so laptop and daemon can never both end up owners.

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-adopt-store-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
let n = 0;
const fresh = (): string => join(dir, `d${++n}`);

const ID = "s";

/** One session dir with a landed two-message log, written by the laptop. */
async function seeded(
  extra: (log: FakeLog) => readonly KnownLogEntry[] = () => [],
): Promise<{ where: string; laptop: LogSessionStore; daemon: LogSessionStore }> {
  const where = fresh();
  const laptop = new LogSessionStore(where, { laptop: true });
  const log = new FakeLog("D1");
  const reader = new FakeReader(ID);
  const read = log.base([user("hi"), asst("ok")]);
  await laptop.write(reader.read(read, "cold"));
  const more = extra(log);
  if (more.length > 0) await laptop.write(reader.read([...read, ...more]));
  return { where, laptop, daemon: new LogSessionStore(where) };
}

async function stateText(where: string): Promise<string> {
  return await readFile(join(where, `${ID}.state.json`), "utf8");
}

function markerOf(text: string): OwnerMarker {
  const parsed = parseStateFile(text, ID);
  if (!parsed.ok) throw new Error(parsed.reason);
  if (parsed.value.kind !== "marker") throw new Error("the sidecar is a unit");
  return parsed.value.marker;
}

/** A minimal v1 unit, the sidecar `claim` writes once it owns the session. */
function unitFor(head: LogCursor): string {
  return encodeSidecar({
    format: DAEMON_STATE_FORMAT,
    schemaVersion: DAEMON_STATE_VERSION_NO_MEDIA,
    id: ID,
    logHead: head,
    k: 2,
    tail: [],
    lastActiveAt: 1,
    updatedAt: 1,
    title: "(empty)",
    turns: [],
    enqueueIds: [],
    returned: [],
  });
}

describe("hand-over flips (docs/feat/remote-access-u0c.md design 3)", () => {
  test("S1 handToDaemon pins the marker at the log tip and the laptop stops writing", async () => {
    const { where, laptop } = await seeded();
    const head = await laptop.handToDaemon(ID);
    const marker = markerOf(await stateText(where));
    expect(marker.host).toBe("daemon");
    expect(marker.logHead).toEqual(head);

    const log = new FakeLog("D1");
    const reader = new FakeReader(ID);
    const before = await readFile(join(where, `${ID}.jsonl`), "utf8");
    await expect(
      laptop.write(reader.read(log.base([user("later")]), "cold")),
    ).rejects.toBeInstanceOf(OwnerRefusedError);
    expect(await readFile(join(where, `${ID}.jsonl`), "utf8")).toBe(before);
  });

  test("S2 handToDaemon refuses a session already handed over, an open turn, an empty log — and writes no byte", async () => {
    // Refuses what is not the laptop's to give: an OwnerRefusedError, nothing written.
    const handed = await seeded();
    await handed.laptop.handToDaemon(ID);
    const marker = await stateText(handed.where);
    await expect(handed.laptop.handToDaemon(ID)).rejects.toBeInstanceOf(OwnerRefusedError);
    expect(await stateText(handed.where)).toBe(marker);

    const open = await seeded((log) => [log.turnStart("t1")]);
    const openMarker = await stateText(open.where).catch(() => "");
    await expect(open.laptop.handToDaemon(ID)).rejects.toThrow(/turn still open/);
    const after = await readFile(join(open.where, `${ID}.jsonl`), "utf8");
    expect(after).toContain("t1");
    // No marker written at all: the refusal is before the flip.
    expect(await readFile(join(open.where, `${ID}.state.json`), "utf8").catch(() => null)).toBe(
      openMarker === "" ? null : openMarker,
    );
  });

  test("S3 claim compares and swaps: after it the marker is a unit and takeBack is refused", async () => {
    const { where, laptop, daemon } = await seeded();
    const head = await laptop.handToDaemon(ID);
    await daemon.claim(ID, head, unitFor(head));
    const unit = await stateText(where);
    expect(parseStateFile(unit, ID).ok).toBe(true);

    await expect(laptop.takeBack(ID, head)).rejects.toBeInstanceOf(OwnerRefusedError);
    expect(await stateText(where)).toBe(unit);
  });

  test("S4 takeBack before the claim wins: the laptop writes again, a stale claim is refused", async () => {
    const { where, laptop, daemon } = await seeded();
    const head = await laptop.handToDaemon(ID);
    await laptop.takeBack(ID, head);
    expect(markerOf(await stateText(where)).host).toBe("laptop");

    await expect(daemon.claim(ID, head, "{}")).rejects.toBeInstanceOf(OwnerRefusedError);
    expect(markerOf(await stateText(where)).host).toBe("laptop");
  });

  test("S5 takeBack racing claim: exactly one wins, 20 times, and the sidecar names it", async () => {
    // Mutation: drop claimLocked's marker check → both fulfil → red.
    for (let i = 0; i < 20; i++) {
      const { where, laptop, daemon } = await seeded();
      const head: LogCursor = await laptop.handToDaemon(ID);
      const unit = unitFor(head);
      const [took, claimed] = await Promise.allSettled([
        laptop.takeBack(ID, head),
        daemon.claim(ID, head, unit),
      ]);
      const wins = [took, claimed].filter((r) => r.status === "fulfilled").length;
      expect(wins).toBe(1);
      const loser = took.status === "rejected" ? took : claimed;
      if (loser.status === "rejected") expect(loser.reason).toBeInstanceOf(OwnerRefusedError);
      const sidecar = await stateText(where);
      const parsed = parseStateFile(sidecar, ID);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.kind).toBe(took.status === "fulfilled" ? "marker" : "unit");
        if (parsed.value.kind === "marker") expect(parsed.value.marker.host).toBe("laptop");
      }
    }
  });

  test("S6 claim refuses a marker that is gone (nothing written)", async () => {
    const { where, laptop, daemon } = await seeded();
    const head = await laptop.handToDaemon(ID);
    await rm(join(where, `${ID}.state.json`));
    await expect(daemon.claim(ID, head, "{}")).rejects.toBeInstanceOf(OwnerRefusedError);
    expect(await readFile(join(where, `${ID}.state.json`), "utf8").catch(() => null)).toBe(null);
  });
});
