/**
 * The page check of a running picture (feat/never-capture-origins, review round 5
 * finding 5), turn by turn: how long a page can stay on the phone after it changed.
 * PURE: the timer is fired by hand. Each case names its mutation (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import type { PageVerdict } from "@tentacle/core";
import {
  DESKTOP_PAGE_WATCH_LIMIT,
  DESKTOP_PAGE_WATCH_MS,
  DESKTOP_PAGE_WATCH_WAIT,
  PageWatch,
} from "../src/desktop-page-watch.ts";

type Answer = PageVerdict | undefined;

function rig() {
  const asked: { answer: (verdict: Answer) => Promise<void>; signal: AbortSignal }[] = [];
  const ended: string[] = [];
  const watched = new Map([["t", "window"]]);
  const timer: { fire?: () => void; ms?: number } = {};
  const watch = new PageWatch<string>({
    watched: () => watched,
    check: (_target, signal) =>
      new Promise((resolve) => {
        asked.push({
          signal,
          answer: async (verdict) => {
            resolve(verdict);
            for (let i = 0; i < 3; i++) await Promise.resolve();
          },
        });
      }),
    end: (token, reason, cause) => {
      watched.delete(token);
      ended.push(cause === undefined ? reason : `${reason} ${cause}`);
    },
    every: (fn, ms) => {
      timer.fire = fn;
      timer.ms = ms;
      return () => {
        timer.fire = undefined;
      };
    },
  });
  watch.start();
  const turn = () => timer.fire?.();
  const last = () => {
    const question = asked.at(-1);
    if (question === undefined) throw new Error("nothing asked");
    return question;
  };
  return { asked, ended, watched, timer, watch, turn, last };
}

describe("PageWatch", () => {
  // Mutation: ask once a minute → a vault stays on the phone for a minute → red.
  test("it asks every second", () => {
    expect(rig().timer.ms).toBe(1_000);
    expect(DESKTOP_PAGE_WATCH_MS * DESKTOP_PAGE_WATCH_WAIT).toBe(2_000);
    expect(DESKTOP_PAGE_WATCH_MS * DESKTOP_PAGE_WATCH_LIMIT).toBe(4_000);
  });

  test("a listed site and a browser's own page end it at the answer", async () => {
    for (const verdict of ["never", "internal"] as const) {
      const r = rig();
      r.turn();
      await r.last().answer(verdict);
      expect(r.ended).toEqual(["never-page"]);
    }
  });

  // Mutation: no deadline → it waits for the link's 5 s, twice → red.
  test("no answer for two turns ends it, and the question is dropped", () => {
    const r = rig();
    r.turn();
    r.turn();
    expect(r.ended).toEqual([]);
    r.turn();
    expect(r.ended).toEqual(["page-unknown no-answer"]);
    expect(r.asked.length).toBe(1);
    expect(r.last().signal.aborted).toBe(true);
    r.turn();
    expect(r.timer.fire).toBeUndefined();
  });

  // The whole bound. The page changes right after a fine question, and every answer
  // takes just under two turns. Mutation: no limit on the turns since the last
  // fine page → two slow misses make it six turns → red.
  test("whatever the mix, a changed page is shown for four turns at most", async () => {
    const r = rig();
    r.turn(); // turn 1: asked while the page was still fine
    const first = r.last();
    r.turn();
    await first.answer(undefined);
    r.turn(); // turn 3: asked about the new page
    const second = r.last();
    r.turn();
    await second.answer("no-address");
    expect(r.ended).toEqual([]);
    r.turn(); // turn 5 = 4 turns after the last fine question
    expect(r.ended).toEqual(["page-unknown stale"]);
  });

  // Review round 9, low 7. Mutation: one word for every case → red.
  test("two answers that name no page end it, and say which kind they were", async () => {
    for (const [verdict, cause] of [
      ["no-address", "no-address"],
      ["unknown", "unreadable"],
    ] as const) {
      const r = rig();
      for (let i = 0; i < 2; i++) {
        r.turn();
        await r.last().answer(verdict);
      }
      expect(r.ended).toEqual([`page-unknown ${cause}`]);
    }
  });

  // Mutation: count the limit from the first question → a healthy but slow helper
  // loses every view after a few seconds → red.
  test("a slow helper that says the page is fine never loses the picture", async () => {
    const r = rig();
    for (let i = 0; i < 20; i++) {
      r.turn();
      const question = r.last();
      r.turn();
      await question.answer(undefined);
    }
    expect(r.ended).toEqual([]);
  });

  // A lease keeps its token when its stream restarts. Mutation: take any answer of
  // that token → an old question ends the new picture → red.
  test("an answer to a picture that ended says nothing about the next one", async () => {
    const r = rig();
    r.turn();
    const old = r.last();
    r.watched.delete("t");
    r.turn();
    r.watched.set("t", "window");
    r.watch.start();
    r.turn();
    await old.answer("never");
    expect(r.ended).toEqual([]);
  });
});
