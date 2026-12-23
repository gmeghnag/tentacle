/**
 * docs/feat/decision-guard.md R4.1 + round 5 F1: an OLDER build never reads a
 * `guarded` switch as `on`. A v10 ownership marker (its carry holding
 * `autoAccept: "guarded"`) and a v10 sidecar are refused by the version check,
 * the files stay byte-identical, and the marker is `unknown` to BOTH sides:
 * neither the old daemon nor the old laptop may write it.
 *
 * Run first on the code of `main` (b5a531750), unchanged: green there is the
 * proof. Kept on the branch with the old reader's list FROZEN as `[1…9]`, so it
 * keeps proving the older build's behaviour after `10` joins the list.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAEMON_STATE_FORMAT, parseStateFile } from "../src/daemon-state-file.ts";
import { LogSessionStore } from "../src/session-log-store.ts";
import { sidecarOwner } from "../src/session-owner.ts";
import { FakeLog, FakeReader, asst, user } from "./support/log-fixture.ts";

/** The versions the build of `main` reads (daemon-state-file.ts:143-153 there). */
const OLDER_BUILD = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const ID = "s";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "state-v10-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
let n = 0;

async function seeded(): Promise<string> {
  const where = join(dir, `d${++n}`);
  const laptop = new LogSessionStore(where, { laptop: true });
  const log = new FakeLog("D1");
  await laptop.write(new FakeReader(ID).read(log.base([user("hi"), asst("ok")]), "cold"));
  return where;
}

const marker = (head: { seq: number; id: string }): string =>
  `${JSON.stringify({
    format: DAEMON_STATE_FORMAT,
    schemaVersion: 10,
    id: ID,
    host: "daemon",
    logHead: head,
    carry: { autoAccept: "guarded" },
  })}\n`;

const sidecar = (head: { seq: number; id: string }): string =>
  `${JSON.stringify({
    format: DAEMON_STATE_FORMAT,
    schemaVersion: 10,
    id: ID,
    logHead: head,
    k: 2,
    tail: [],
    lastActiveAt: 1,
    updatedAt: 1,
    title: "t",
    turns: [],
    enqueueIds: [],
    returned: [],
    autoAccept: "guarded",
  })}\n`;

const parseAsOlder = (text: string) =>
  // The branch's reader takes the list; `main`'s ignores the extra argument
  // and uses its own `[1…9]` — the same list.
  (
    parseStateFile as (
      t: string,
      id: string,
      known?: readonly number[],
    ) => ReturnType<typeof parseStateFile>
  )(text, ID, OLDER_BUILD);

const ownerAsOlder = (text: string) =>
  (
    sidecarOwner as (
      r: { status: "text"; text: string },
      id: string,
      known?: readonly number[],
    ) => string
  )({ status: "text", text }, ID, OLDER_BUILD);

describe("an older build meets state version 10", () => {
  for (const [name, make] of [
    ["a v10 hand-over marker carrying guarded", marker],
    ["a v10 sidecar carrying guarded", sidecar],
  ] as const) {
    test(`${name}: refused by version, unknown to both sides, files untouched`, async () => {
      const where = await seeded();
      const log = join(where, `${ID}.jsonl`);
      const state = join(where, `${ID}.state.json`);
      const logBefore = await readFile(log, "utf8");
      const head = { seq: 1, id: "x" };
      const text = make(head);
      await writeFile(state, text);

      const parsed = parseAsOlder(text);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.reason).toMatch(
          /schemaVersion 10 is not 1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9/,
        );
      }
      // Round 5 F1: the classifier both sides share reads it `unknown` — never
      // the laptop's, never the daemon's.
      expect(ownerAsOlder(text)).toBe("unknown");

      if (parseStateFile(text, ID).ok === false) {
        // The build under test does not read v10 either (main): its stores refuse.
        expect(await new LogSessionStore(where).ownerOf(ID)).toBe("unknown");
        const laptopLoad = await new LogSessionStore(where, { laptop: true }).load(ID);
        expect(laptopLoad.status).toBe("unreadable");
      }

      expect(await readFile(log, "utf8")).toBe(logBefore);
      expect(await readFile(state, "utf8")).toBe(text);
    });
  }
});
