import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRecord } from "@tentacle/agent";
import { LogSessionStore } from "@tentacle/daemon";
import { ChatMessageSchema } from "@tentacle/protocol";
import type { SessionChoice } from "@tentacle/tui";
import { tildePath } from "../src/pod-stderr-log.ts";
import { createVoice } from "../src/say.ts";
import { type ResumeResolution, resolveResume } from "../src/session-resume.ts";

/** The pre-mount lines as a colour-less terminal shows them (docs/feat/cli-voice.md). */
const textOf = (r: ResumeResolution): string[] =>
  r.messages.map((m) => createVoice({ colour: false }).render(m));
import { saveFixture } from "./session-fixture.ts";
import { plain } from "./support/notice-plain.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tentacle-resume-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const rec = (id: string, updatedAt: number): SessionRecord => ({
  id,
  cwd: "/w",
  model: "m",
  createdAt: 1,
  updatedAt,
  title: `title ${id}`,
  // A string title is the derived (auto) one: a log derives it from the first user message.
  messages: [{ role: "user", content: `title ${id}` }],
});

describe("resolveResume", () => {
  test("explicit uid: ok resumes, absent starts fresh", async () => {
    const store = new LogSessionStore(join(dir, "explicit"));
    await saveFixture(store, rec("s1", 1));
    const ok = await resolveResume(store, "s1");
    expect(ok.record?.id).toBe("s1");
    expect(textOf(ok)).toEqual(["Resuming s1 · title s1\n"]);
    expect(ok.fatal).toBe(false);
    const absent = await resolveResume(store, "nope");
    expect(absent).toMatchObject({ record: null, notices: [], fatal: false });
    expect(textOf(absent)).toEqual(["No session nope · starting a new one\n"]);
  });

  test("explicit uid that is unreadable is fatal and names the file", async () => {
    const d = join(dir, "corrupt");
    const store = new LogSessionStore(d);
    await saveFixture(store, rec("bad", 1));
    await writeFile(join(d, "bad.jsonl"), '{"id": "bad", "messa\n');
    const result = await resolveResume(store, "bad");
    expect(result.fatal).toBe(true);
    expect(result.record).toBeNull();
    expect(textOf(result)[0]).toContain(
      "Error · Couldn't resume session bad\n  ⎿ line 1 is not JSON",
    );
    expect(textOf(result)[0]).toContain(tildePath(join(d, "bad.jsonl")));
  });

  test("an invalid uid is fatal without naming a (normalized, misleading) path", async () => {
    const result = await resolveResume(new LogSessionStore(join(dir, "invalid")), "../etc");
    expect(result).toMatchObject({ record: null, notices: [], fatal: true });
    expect(textOf(result)).toEqual(['Error · "../etc" is not a valid session id\n']);
    expect(result.messages[0]).toMatchObject({
      level: "error",
      code: "resume.invalid_id",
      exit: 2,
    });
  });

  test("no uid: the newest valid session resumes and skipped files are reported in and out of the TUI", async () => {
    const d = join(dir, "latest");
    const store = new LogSessionStore(d);
    await saveFixture(store, rec("old", 1000));
    await writeFile(join(d, "newer.jsonl"), "{trunc");
    const result = await resolveResume(store, undefined);
    expect(result.record?.id).toBe("old");
    expect(result.notices).toHaveLength(1);
    expect(plain(result.notices[0])).toContain("Skipped 1 unreadable session file(s)");
    expect(plain(result.notices[0])).toContain("newer.jsonl");
    expect(textOf(result)).toEqual([
      `Warning · ${result.notices[0]?.text}\n  ⎿ ${result.notices[0]?.detail}\n`,
      "Resuming old · title old\n",
    ]);
  });

  test("no uid, nothing valid: starts fresh but still reports what was skipped", async () => {
    const d = join(dir, "only-bad");
    await saveFixture(new LogSessionStore(d), rec("x", 1));
    await writeFile(join(d, "x.jsonl"), "[]\n");
    const result = await resolveResume(new LogSessionStore(d), undefined);
    expect(result.record).toBeNull();
    expect(result.fatal).toBe(false);
    expect(result.notices).toHaveLength(1);
    expect(textOf(result).at(-1)).toBe("No saved sessions yet · starting a new one\n");
  });
});

// `--resume` on a terminal: the user picks (docs/feat/resume-picker.md).
describe("resolveResume with a picker", () => {
  /** A picker spy that answers `answer` and records what it was offered. */
  function spyPick(answer: (ids: string[]) => string | null) {
    const offered: string[][] = [];
    const pick = async (choices: readonly SessionChoice[]) => {
      const ids = choices.map((c) => c.id);
      offered.push(ids);
      return answer(ids);
    };
    return { pick, offered };
  }

  async function storeWith(name: string, ...records: SessionRecord[]): Promise<LogSessionStore> {
    const store = new LogSessionStore(join(dir, name));
    for (const r of records) {
      await saveFixture(store, r);
    }
    await store.drain();
    return store;
  }

  test("several sessions: offered newest first, the chosen one (not the newest) resumes", async () => {
    // Mutation: ignore `pick` (always the newest) → "s3" resumes instead of "s1".
    const store = await storeWith("pick", rec("s1", 1000), rec("s3", 3000), rec("s2", 2000));
    const { pick, offered } = spyPick(() => "s1");
    const result = await resolveResume(store, undefined, undefined, pick);
    expect(offered).toEqual([["s3", "s2", "s1"]]);
    expect(result.record?.id).toBe("s1");
    expect(textOf(result)).toEqual(["Resuming s1 · title s1\n"]);
    expect(result.fatal).toBe(false);
    expect(result.cancelled).toBeUndefined();
  });

  test("the choices carry title, updatedAt and the visible message count", async () => {
    const withSystem: SessionRecord = {
      ...rec("s1", 1000),
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "title s1" },
        { role: "assistant", content: "hello" },
      ],
    };
    const store = await storeWith("choices", withSystem, rec("s2", 2000));
    let seen: readonly SessionChoice[] = [];
    await resolveResume(store, undefined, undefined, async (choices) => {
      seen = choices;
      return null;
    });
    expect(seen).toEqual([
      { id: "s2", title: "title s2", updatedAt: 2000, messageCount: 1 },
      { id: "s1", title: "title s1", updatedAt: 1000, messageCount: 2 },
    ]);
  });

  test("cancelled: nothing resumes, not fatal, silent (no line)", async () => {
    // Mutation: treat null as "start fresh" → a fresh session starts after Esc.
    const store = await storeWith("cancel", rec("s1", 1000), rec("s2", 2000));
    const result = await resolveResume(store, undefined, undefined, spyPick(() => null).pick);
    expect(result).toEqual({
      record: null,
      messages: [],
      notices: [],
      fatal: false,
      cancelled: true,
    });
  });

  test("0 or 1 session: nothing to choose, the picker is not shown", async () => {
    // Mutation: drop the `records.length < 2` guard → the spy is called.
    const one = await storeWith("one", rec("only", 1000));
    const spy = spyPick(() => "only");
    expect((await resolveResume(one, undefined, undefined, spy.pick)).record?.id).toBe("only");
    const none = await resolveResume(
      new LogSessionStore(join(dir, "none")),
      undefined,
      undefined,
      spy.pick,
    );
    expect(none.record).toBeNull();
    expect(spy.offered).toEqual([]);
  });

  test("an explicit uid never shows the picker", async () => {
    const store = await storeWith("uid-no-pick", rec("s1", 1000), rec("s2", 2000));
    const spy = spyPick(() => "s2");
    expect((await resolveResume(store, "s1", undefined, spy.pick)).record?.id).toBe("s1");
    expect(spy.offered).toEqual([]);
  });

  test("an id the picker invents is refused, never resumed", async () => {
    const store = await storeWith("invented", rec("s1", 1000), rec("s2", 2000));
    const result = await resolveResume(store, undefined, undefined, spyPick(() => "zzz").pick);
    expect(result.record).toBeNull();
    expect(result.fatal).toBe(true);
  });

  test("skipped files are still reported when the user picks", async () => {
    const store = await storeWith("pick-skipped", rec("s1", 1000), rec("s2", 2000));
    await writeFile(join(dir, "pick-skipped", "bad.jsonl"), "{trunc");
    const result = await resolveResume(store, undefined, undefined, spyPick(() => "s1").pick);
    expect(result.record?.id).toBe("s1");
    expect(result.notices).toHaveLength(1);
    expect(plain(result.notices[0])).toContain("bad.jsonl");
  });
});

// RA6′: a session the laptop handed to `serve` is resumed by ATTACHING to the
// daemon (docs/feat/remote-access-ra6.md D1/D3), never loaded or seeded here.
describe("resolveResume of a session handed to the daemon", () => {
  const ID = "ab12cd34-0000-4000-8000-000000000001";

  /** A LAPTOP-view store (the refusal that made this fatal lives there) with `id` handed over. */
  async function handed(name: string, id = ID): Promise<{ store: LogSessionStore; d: string }> {
    const d = join(dir, name);
    const store = new LogSessionStore(d, { laptop: true });
    await saveFixture(store, rec(id, 5));
    await store.handToDaemon(id);
    return { store, d };
  }

  test("a handed-over uid, by full id and by prefix, is hosted — not fatal, nothing written", async () => {
    // Mutation: drop the `ownerOf` check → the fatal `unreadable` line (the repro).
    const { store, d } = await handed("hosted");
    const log = await readFile(join(d, `${ID}.jsonl`), "utf8");
    const state = await readFile(join(d, `${ID}.state.json`), "utf8");
    for (const ref of [ID, ID.slice(0, 6)]) {
      const result = await resolveResume(store, ref);
      expect(result.fatal).toBe(false);
      expect(result.hosted).toBe(ID);
      expect(result.record).toBeNull();
      expect(textOf(result)).toEqual([]);
    }
    expect(await readFile(join(d, `${ID}.jsonl`), "utf8")).toBe(log);
    expect(await readFile(join(d, `${ID}.state.json`), "utf8")).toBe(state);
  });

  test("an unreadable sidecar stays fatal, names it, and writes nothing", async () => {
    // Mutation: treat "unknown" as the daemon's → this uid would attach to nothing.
    const { store, d } = await handed("hosted-unknown");
    await writeFile(join(d, `${ID}.state.json`), "{not json\n");
    const log = await readFile(join(d, `${ID}.jsonl`), "utf8");
    const result = await resolveResume(store, ID);
    expect(result.fatal).toBe(true);
    expect(result.record).toBeNull();
    expect(result.hosted).toBeUndefined();
    expect(textOf(result)[0]).toContain(`${ID}.state.json`);
    expect(await readFile(join(d, `${ID}.jsonl`), "utf8")).toBe(log);
    expect(await readFile(join(d, `${ID}.state.json`), "utf8")).toBe("{not json\n");
  });

  test("the picker offers a hosted session as such; --continue stays laptop-only", async () => {
    // doc: D3 (the picker lists it, marked) and D4 (--continue stays local).
    const { store } = await handed("hosted-pick");
    await saveFixture(store, rec("laptop1", 9000));
    const offered: SessionChoice[][] = [];
    const chosen = await resolveResume(store, undefined, undefined, async (choices) => {
      offered.push([...choices]);
      return ID;
    });
    expect(offered.length).toBe(1);
    expect((offered[0] ?? []).map((c) => [c.id, c.hosted === true])).toEqual([
      ["laptop1", false],
      [ID, true],
    ]);
    expect(chosen.hosted).toBe(ID);
    expect(chosen.fatal).toBe(false);
    expect(chosen.record).toBeNull();
    // Mutation: let `--continue` see hosted sessions → it would be the newest by save.
    const latest = await resolveResume(store, undefined);
    expect(latest.hosted).toBeUndefined();
    expect(latest.record?.id).toBe("laptop1");
  });
});

// docs/feat/remote-access-pair.md OD7: `--continue` over the unified store, only
// for a caller that attaches (`includeHosted`); a pod caller stays laptop-only.
describe("resolveResume includeHosted (the newest across laptop and daemon)", () => {
  const ID = "ab12cd34-0000-4000-8000-000000000002";

  async function both(name: string, laptopAt: number): Promise<LogSessionStore> {
    const store = new LogSessionStore(join(dir, name), { laptop: true });
    await saveFixture(store, rec(ID, 5));
    await store.handToDaemon(ID);
    await saveFixture(store, rec("laptop1", laptopAt));
    return store;
  }

  test("a daemon-owned session newer than the laptop's resolves hosted", async () => {
    // Mutation: ignore `includeHosted` in the newest path → the laptop record.
    const store = await both("inc-newer", 1);
    const result = await resolveResume(store, undefined, undefined, undefined, {
      includeHosted: true,
    });
    expect(result.hosted).toBe(ID);
    expect(result.record).toBeNull();
    expect(result.fatal).toBe(false);
  });

  test("an older daemon-owned session loses to the laptop's newest", async () => {
    // Mutation: prefer any hosted session → `hosted` here.
    const store = await both("inc-older", Date.now() + 10 ** 9);
    const result = await resolveResume(store, undefined, undefined, undefined, {
      includeHosted: true,
    });
    expect(result.hosted).toBeUndefined();
    expect(result.record?.id).toBe("laptop1");
  });

  test("a daemon-owned session alone, with includeHosted, is hosted", async () => {
    const store = new LogSessionStore(join(dir, "inc-alone"), { laptop: true });
    await saveFixture(store, rec(ID, 5));
    await store.handToDaemon(ID);
    const result = await resolveResume(store, undefined, undefined, undefined, {
      includeHosted: true,
    });
    expect(result.hosted).toBe(ID);
  });

  test("without includeHosted the newest stays the laptop's (the run --continue guard)", async () => {
    // Mutation: default `includeHosted` on → `hosted` here.
    const store = await both("inc-off", 1);
    const result = await resolveResume(store, undefined);
    expect(result.hosted).toBeUndefined();
    expect(result.record?.id).toBe("laptop1");
  });
});
