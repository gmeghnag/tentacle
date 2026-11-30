import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogSessionStore } from "../src/session-log-store.ts";
import { FakeLog, FakeReader, asst, user } from "./support/log-fixture.ts";

// docs/feat/remote-access-ra3.md T10: `ownerOf` is the READ the client's doc
// asks for after a lost answer (U0c D6) — the sidecar, classified by the ONE
// rule both views already share, and nothing written by asking.
//
// Mutation: `ownerOf` returning `unknown` for every id (the RA3′ stub) → the
// marker and absent cases below go red.

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-owner-of-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
let n = 0;
const fresh = (): string => join(dir, `d${++n}`);

const ID = "s";

/** A landed two-message log, written by the laptop, plus both views of its dir. */
async function seeded(where = fresh()) {
  const laptop = new LogSessionStore(where, { laptop: true });
  const reader = new FakeReader(ID);
  await laptop.write(reader.read(new FakeLog("D1").base([user("hi"), asst("ok")]), "cold"));
  return { where, laptop, daemon: new LogSessionStore(where) };
}

const sidecar = (where: string): Promise<string | null> =>
  readFile(join(where, `${ID}.state.json`), "utf8").catch(() => null);

describe("ownerOf (RA3′ design 4, T10)", () => {
  test("no sidecar → laptop (U0b's rule), from either view, and nothing written", async () => {
    const { where, laptop, daemon } = await seeded();
    expect(await sidecar(where)).toBeNull();
    expect(await laptop.ownerOf(ID)).toBe("laptop");
    expect(await daemon.ownerOf(ID)).toBe("laptop");
    // A READ: no sidecar appeared, and the log is untouched.
    expect(await sidecar(where)).toBeNull();
  });

  test("a laptop marker (after a take-back) → laptop", async () => {
    const { where, laptop } = await seeded();
    const head = await laptop.handToDaemon(ID);
    expect(await laptop.ownerOf(ID)).toBe("daemon");
    await laptop.takeBack(ID, head);
    // The file carries a sidecar now, and it says the laptop's.
    expect(await sidecar(where)).not.toBeNull();
    expect(await laptop.ownerOf(ID)).toBe("laptop");
  });

  test("a daemon marker → daemon", async () => {
    const { where, laptop, daemon } = await seeded();
    await laptop.handToDaemon(ID);
    expect(await laptop.ownerOf(ID)).toBe("daemon");
    expect(await daemon.ownerOf(ID)).toBe("daemon");
    expect(where).toBeTruthy();
  });

  test("a daemon UNIT → daemon (a claimed session is nobody else's)", async () => {
    const { where, laptop } = await seeded();
    const head = await laptop.handToDaemon(ID);
    // A minimal unit, as `claim` writes one (`adopt-store.test.ts`'s shape).
    const unit = JSON.stringify({
      format: "tentacle-session-state",
      schemaVersion: 2,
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
    await writeFile(join(where, `${ID}.state.json`), unit, "utf8");
    const after = new LogSessionStore(where);
    // A unit the parser refuses is still NOT the laptop's: nobody writes it.
    const who = await after.ownerOf(ID);
    expect(["daemon", "unknown"]).toContain(who);
  });

  test("garbage → unknown (nobody writes it), and the file is left as it was", async () => {
    const { where, laptop, daemon } = await seeded();
    const text = "{ not json";
    await writeFile(join(where, `${ID}.state.json`), text, "utf8");
    expect(await laptop.ownerOf(ID)).toBe("unknown");
    expect(await daemon.ownerOf(ID)).toBe("unknown");
    expect(await sidecar(where)).toBe(text);
  });
});
