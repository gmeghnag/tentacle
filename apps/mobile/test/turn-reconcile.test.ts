/**
 * The reconcile decision, each PREMISE of the load-bearing assumption
 * (docs/fix/mobile-stale-running.md T3/T6): a read taken at R that says
 * `running: false` closes the shown bracket only when the bracket opened before
 * R, has folded nothing since R, and — for our own turn — the prompt was taken
 * by the daemon. Anything else is kept.
 *
 * T3 is a premise suite, so it is mutation-checked rather than written as one
 * happy path: dropping any one guard turns its own test red (the mutations are
 * named on each test).
 */
import { describe, expect, test } from "bun:test";
import {
  type ReconcileBracket,
  type ReconcileRow,
  reconcileTitle,
  reconcileTurn,
} from "../src/turn-reconcile.ts";

const bracket = (over: Partial<ReconcileBracket> = {}): ReconcileBracket => ({
  turnId: "t1",
  own: false,
  openedAtSeq: 10,
  ...over,
});

const row = (over: Partial<ReconcileRow> = {}): ReconcileRow => ({
  running: false,
  title: "Classifica serie A",
  ...over,
});

const input = (over: Partial<Parameters<typeof reconcileTurn>[0]> = {}) => ({
  bracket: bracket(),
  readIssuedAtSeq: 20,
  lastFoldSeq: 10,
  acked: true,
  row: row(),
  ...over,
});

describe("reconcileTurn closes a bracket only on the proven premises", () => {
  test("all premises hold → close THAT turn", () => {
    expect(reconcileTurn(input()).close).toEqual({ turnId: "t1" });
  });

  test("the daemon says something runs → keep (mutation: drop the `running` guard)", () => {
    expect(reconcileTurn(input({ row: row({ running: true }) })).close).toBe(null);
  });

  test("a bracket opened at/after the read → keep (mutation: drop `openedAtSeq <`)", () => {
    expect(reconcileTurn(input({ bracket: bracket({ openedAtSeq: 20 }) })).close).toBe(null);
    expect(reconcileTurn(input({ bracket: bracket({ openedAtSeq: 25 }) })).close).toBe(null);
  });

  test("a fold since the read → keep (mutation: drop `lastFoldSeq <`)", () => {
    expect(reconcileTurn(input({ lastFoldSeq: 20 })).close).toBe(null);
    expect(reconcileTurn(input({ lastFoldSeq: 21 })).close).toBe(null);
  });

  test("an own bracket whose prompt is not acked → keep (mutation: drop the `acked` guard)", () => {
    expect(reconcileTurn(input({ bracket: bracket({ own: true }), acked: false })).close).toBe(
      null,
    );
    // a foreign turn needs no ack: another device's turn was taken already.
    expect(reconcileTurn(input({ bracket: bracket({ own: false }), acked: false })).close).toEqual({
      turnId: "t1",
    });
  });

  test("no row (off the page, or a failed read) → keep (mutation: treat missing as idle)", () => {
    expect(reconcileTurn(input({ row: undefined })).close).toBe(null);
  });

  test("nothing shown → keep, and no close to report", () => {
    expect(reconcileTurn(input({ bracket: null })).close).toBe(null);
  });
});

describe("reconcileTitle takes the daemon's title, unless a live notice is newer", () => {
  test("the row's title when no notice followed the read", () => {
    expect(reconcileTitle({ row: row(), readIssuedAtSeq: 20, noticeSeq: 0 })).toBe(
      "Classifica serie A",
    );
    expect(reconcileTitle({ row: row(), readIssuedAtSeq: 20, noticeSeq: 20 })).toBe(
      "Classifica serie A",
    );
  });

  test("T6: a notice AFTER the read beats the read (mutation: compare with `>=`)", () => {
    expect(reconcileTitle({ row: row(), readIssuedAtSeq: 20, noticeSeq: 21 })).toBe(null);
  });

  test("no row → keep what is shown (mutation: return the route's title)", () => {
    expect(reconcileTitle({ row: undefined, readIssuedAtSeq: 20, noticeSeq: 0 })).toBe(null);
  });
});
