/**
 * A session-id PREFIX resolved by `--resume` (docs/feat/session-short-id.md):
 * expanded to the full id at the edge, over this folder's store first, then —
 * for a hex ref that matched nothing here — the other projects (D3). A prefix
 * that reaches a store is read as another id: a silent new session.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LoadResult, type SessionRecord, projectKey } from "@tentacle/agent";
import { LogSessionStore } from "@tentacle/daemon";
import { tildePath } from "../src/pod-stderr-log.ts";
import { createVoice } from "../src/say.ts";
import { findRefInOtherProjects } from "../src/session-projects.ts";
import type { ResumeResolution, ResumeScope } from "../src/session-resume.ts";
import { resolveResume } from "../src/session-resume.ts";

const textOf = (r: ResumeResolution): string[] =>
  r.messages.map((m) => createVoice({ colour: false }).render(m));
import { saveFixture } from "./session-fixture.ts";

const A = "aaaa1111-0000-4000-8000-000000000001";
const B = "aaaa1122-0000-4000-8000-000000000002";

const rec = (id: string, updatedAt: number, cwd = "/w"): SessionRecord => ({
  id,
  cwd,
  model: "m",
  createdAt: 1,
  updatedAt,
  title: `title ${id}`,
  messages: [{ role: "user", content: `title ${id}` }],
});

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tentacle-ref-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function storeWith(name: string, ...records: SessionRecord[]): Promise<LogSessionStore> {
  const store = new LogSessionStore(join(dir, name));
  for (const r of records) {
    await saveFixture(store, r);
  }
  await store.drain();
  return store;
}

describe("resolveResume: a unique prefix resumes the full session", () => {
  test("one match: the full id loads as if it had been typed", async () => {
    const store = await storeWith("one", rec(A, 1000), rec(B, 2000));
    // RED before the change: a prefix was not a valid session id, so the store
    // said "absent" and a NEW session started (D2 forbids that).
    const result = await resolveResume(store, "aaaa111");
    expect(result.record?.id).toBe(A);
    expect(result.fatal).toBe(false);
    expect(textOf(result)).toEqual([`Resuming ${A.slice(0, 6)} · title ${A}\n`]);
  });

  test("an exact non-uuid id is matched exactly, as today", async () => {
    const store = await storeWith("exact", rec("custom-id", 1000), rec(A, 2000));
    expect((await resolveResume(store, "custom-id")).record?.id).toBe("custom-id");
  });
});

describe("resolveResume: an ambiguous prefix fails with its candidates", () => {
  test("both candidates are named, with their short id, name and folder; nothing loads", async () => {
    const store = await storeWith("many", rec(A, 1000), rec(B, 2000));
    // Mutation: take the first match → a session opens on half an id.
    const result = await resolveResume(store, "aaaa11");
    expect(result.record).toBeNull();
    expect(result.fatal).toBe(true);
    const [line] = textOf(result);
    expect(line?.split("\n")[0]).toBe('Error · session "aaaa11" is ambiguous; type more of the id');
    expect(line).toContain(`aaaa111 · title ${A} · /w\n`);
    expect(line).toContain(`  ⎿ aaaa112 · title ${B} · /w\n`);
  });

  test("the candidates are newest first, whatever order `readdir` yields", async () => {
    // Linux lists a directory in another order than APFS, so the filesystem
    // must not decide which candidate is named first (the ⎿ line).
    const store = await storeWith("order", rec(A, 1000), rec(B, 2000));
    const ids = store.ids.bind(store);
    store.ids = async () => (await ids()).reverse();
    try {
      const [line] = textOf(await resolveResume(store, "aaaa11"));
      expect(line).toContain(`  ⎿ aaaa112 · title ${B} · /w\n`);
    } finally {
      store.ids = ids;
    }
  });
});

describe("resolveResume: a hex ref that is not a session never starts fresh (D2)", () => {
  test("nothing matches: fatal, naming the ref", async () => {
    const store = await storeWith("none", rec(A, 1000));
    const result = await resolveResume(store, "cafe");
    expect(result).toMatchObject({ record: null, notices: [], fatal: true });
    expect(textOf(result)).toEqual(['Error · No session matches "cafe"\n']);
  });

  test("fewer than 4 characters: fatal, saying why", async () => {
    const store = await storeWith("short", rec(A, 1000));
    const result = await resolveResume(store, "abc");
    expect(result).toMatchObject({ record: null, notices: [], fatal: true });
    expect(textOf(result)).toEqual(["Error · Give at least 4 characters of the session id\n"]);
  });

  test("a word that is not a ref keeps today's behaviour: starting fresh", async () => {
    const store = await storeWith("word", rec(A, 1000));
    const result = await resolveResume(store, "nope");
    expect(result.fatal).toBe(false);
    expect(result.record).toBeNull();
    expect(textOf(result)).toEqual(["No session nope · starting a new one\n"]);
  });

  test("a prefix matching an unreadable file is that file's refusal", async () => {
    const d = join(dir, "unreadable");
    const store = new LogSessionStore(d);
    await saveFixture(store, rec(A, 1000));
    await writeFile(join(d, `${A}.jsonl`), "{trunc");
    const result = await resolveResume(store, "aaaa1111");
    expect(result.fatal).toBe(true);
    expect(result.record).toBeNull();
    expect(textOf(result)[0]).toContain(`Error · Couldn't resume session ${A.slice(0, 6)}\n`);
  });
});

describe("resolveResume: this folder's tier first, then the other projects (D3)", () => {
  // A getter: `dir` is the beforeAll's temp folder, not known at registration.
  const ROOT = (): string => join(dir, "projects");
  const HERE = "/work/here";
  const THERE = "/work/there";
  const HERE_ID = "cafe0000-0000-4000-8000-000000000001";
  const THERE_ID = "cafe1111-0000-4000-8000-000000000002";
  const THERE_TWO = "cafe2222-0000-4000-8000-000000000003";
  const THERE_THREE = "cafe2222-0000-4000-8000-000000000004";

  const scope = (): ResumeScope => ({
    cwd: HERE,
    key: projectKey(HERE),
    // A prefix never reaches this (it is matched over ids first); a full uuid keeps today's path.
    elsewhere: async (): Promise<LoadResult> => ({ status: "absent" }),
    matchElsewhere: (ref) => findRefInOtherProjects(ROOT(), projectKey(HERE), ref),
  });

  test("a hit in another project is refused, naming that folder", async () => {
    await saveFixture(
      new LogSessionStore(join(ROOT(), projectKey(THERE))),
      rec(THERE_ID, 1000, THERE),
    );
    const store = new LogSessionStore(join(ROOT(), projectKey(HERE)));
    const result = await resolveResume(store, "cafe1", scope());
    expect(result.fatal).toBe(true);
    expect(result.record).toBeNull();
    expect(textOf(result)).toEqual([
      `Error · Session ${THERE_ID.slice(0, 6)} belongs to ${tildePath(THERE)}\n  ⎿ run tentacle there to resume it\n`,
    ]);
  });

  test("this folder wins: its own match is resumed, the other project is not asked", async () => {
    await saveFixture(new LogSessionStore(join(ROOT(), projectKey(HERE))), rec(HERE_ID, 900, HERE));
    const store = new LogSessionStore(join(ROOT(), projectKey(HERE)));
    const result = await resolveResume(store, "cafe0", scope());
    expect(result.record?.id).toBe(HERE_ID);
    expect(result.fatal).toBe(false);
  });

  test("several in other projects: ambiguous, over the other tier's rows", async () => {
    // `cafe2`: nothing of this folder (its ids start `cafe0`), two over there.
    const other = new LogSessionStore(join(ROOT(), projectKey(THERE)));
    await saveFixture(other, rec(THERE_TWO, 800, THERE));
    await saveFixture(other, rec(THERE_THREE, 700, THERE));
    const store = new LogSessionStore(join(ROOT(), projectKey(HERE)));
    const result = await resolveResume(store, "cafe2", scope());
    expect(result.fatal).toBe(true);
    expect(result.record).toBeNull();
    const text = textOf(result).join("\n");
    expect(text).toContain('session "cafe2" is ambiguous');
    // Both other-project candidates, each with the folder it belongs to.
    expect(text.split("\n").filter((l) => l.endsWith(`· ${THERE}`))).toHaveLength(2);
  });

  test("only the matching ids are read: the other tier is matched over ids, not summarized whole", async () => {
    const NOISE = "/work/noise";
    const noise = new LogSessionStore(join(ROOT(), projectKey(NOISE)));
    for (let i = 0; i < 6; i += 1) {
      await saveFixture(noise, rec(`beef0000-0000-4000-8000-00000000000${i}`, 500 + i, NOISE));
    }
    const HIT = "cafe3333-0000-4000-8000-000000000005";
    await saveFixture(noise, rec(HIT, 900, NOISE));
    await noise.drain();
    // Every `summarize` reads a whole log file, so the count is the user's cost.
    const spy = spyOn(LogSessionStore.prototype, "summarize");
    try {
      const rows = await findRefInOtherProjects(ROOT(), projectKey(HERE), "cafe3");
      expect(rows.map((row) => row.id)).toEqual([HIT]);
      expect(rows[0]?.folder).toBe(NOISE);
      // RED before the fix: every session of every other project was summarized.
      expect(spy.mock.calls.map((call) => call[0])).toEqual([HIT]);
    } finally {
      spy.mockRestore();
    }
  });
});
