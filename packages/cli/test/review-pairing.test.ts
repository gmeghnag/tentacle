/**
 * `daemon --pair-code-file`'s pure decisions (docs/feat/review-pairing-code.md
 * «Pure module»): the code file, the start verdict, the slot and the wrong-code
 * ceiling. No filesystem here — the runner's I/O is exercised by
 * `review-pairing-journey.test.ts` and `pair.test.ts`.
 *
 * Each block names the mutation it kills:
 * - drop `reserve`'s cap → the (N+1)th phone is paired (the owner's «at most 3»);
 * - drop the 14-day check on a fresh state → a window nobody re-reads for months;
 * - drop the state→flags comparison → a restart silently resets N (decision 5);
 * - drop the wrong-code ceiling → the long window has no cross-connection bound;
 * - echo the code-file content in the refusal → the code lands in a log.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planReviewStart, startReviewPairing } from "../src/review-pairing-run.ts";
import {
  REVIEW_LINE_FILENAME,
  REVIEW_MAX_DAYS,
  REVIEW_MAX_WRONG_CODES,
  REVIEW_STATE_FILENAME,
  type ReviewState,
  checkStart,
  noteWrongCode,
  parseCodeFile,
  readReviewStateText,
  reserve,
} from "../src/review-pairing.ts";
import { createVoice } from "../src/say.ts";

describe("the runner's state file and the restart rule (docs/feat/review-pairing-code.md decision 5)", () => {
  const newStore = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "review-runner-"));
    stores.push(dir);
    return dir;
  };
  const stores: string[] = [];
  const say = createVoice({ colour: false });
  const errs: string[] = [];

  const start = (
    storeDir: string,
    over: {
      now?: () => number;
      pair?: Parameters<typeof startReviewPairing>[0]["pair"];
      until?: number;
      signal?: AbortSignal;
    } = {},
  ) => {
    const plan = planReviewStart({
      codeFile: undefined,
      untilFlag: undefined,
      maxFlag: undefined,
      storeDir,
      now: NOW,
    });
    if (plan.kind !== "none") throw new Error("no plan expected");
    const state = checkStart({
      codeHash: HASH,
      until: over.until ?? NOW + 2 * DAY,
      max: 2,
      now: NOW,
      state: { kind: "absent" },
      statePath: join(storeDir, REVIEW_STATE_FILENAME),
    });
    if ("refuse" in state) throw new Error(state.refuse);
    if (state.start !== "open") throw new Error("open expected");
    return startReviewPairing({
      configDir: storeDir,
      storeDir,
      projectDir: "/w",
      code: "K7M2QX9AB3",
      until: state.state.until,
      state: state.state,
      signal: over.signal ?? new AbortController().signal,
      say,
      err: (line) => errs.push(line),
      now: over.now ?? (() => NOW),
      ...(over.pair !== undefined ? { pair: over.pair } : {}),
    });
  };

  test("writes the state 0600, and the paste line holds the payload (never stdout)", async () => {
    const storeDir = newStore();
    const runner = start(storeDir, {
      pair: async (options) => {
        await Promise.resolve();
        options.show?.({ qr: "", payload: "tentacle://pair?x", facts: [] } as never);
        runner.stop();
        return 0;
      },
    });
    await runner.done;
    expect(statSync(join(storeDir, REVIEW_STATE_FILENAME)).mode & 0o777).toBe(0o600);
    expect(statSync(join(storeDir, REVIEW_LINE_FILENAME)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(storeDir, REVIEW_LINE_FILENAME), "utf8")).toBe("tentacle://pair?x\n");
    // Neither the log nor the state carries the code.
    expect(errs.join("")).not.toContain("K7M2QX9AB3");
    expect(readFileSync(join(storeDir, REVIEW_STATE_FILENAME), "utf8")).not.toContain("K7M2QX9AB3");
  });

  test("a restart keeps the count: 1/2 used, then one more, then refused as used up", async () => {
    const storeDir = newStore();
    // First run: one acceptance, then the loop stops as a shutdown would.
    const first = start(storeDir, {
      pair: async (options) => {
        await Promise.resolve();
        const accepted = options.review?.accept({ id: "d1", name: "iPhone" }) ?? false;
        expect(accepted).toBe(true);
        first.stop();
        return 0;
      },
    });
    await first.done;
    const disk = readReviewStateText(readFileSync(join(storeDir, REVIEW_STATE_FILENAME), "utf8"));
    if (disk.kind !== "ok") throw new Error("state expected");
    expect(disk.state.accepted.map((a) => a.id)).toEqual(["d1"]);
    // A second `main` start: the SAME state, so the first claim fills the last slot…
    const plan = planReviewStart({
      codeFile: undefined,
      untilFlag: undefined,
      maxFlag: undefined,
      storeDir,
      now: NOW,
    });
    expect(plan.kind).toBe("none");
    const reopened = checkStart({
      codeHash: HASH,
      until: NOW + 2 * DAY,
      max: 2,
      now: NOW,
      state: disk,
      statePath: join(storeDir, REVIEW_STATE_FILENAME),
    });
    if ("refuse" in reopened || reopened.start !== "open") throw new Error("open expected");
    expect(reopened.state.accepted).toHaveLength(1);
    const reserved = reserve(reopened.state, { id: "d2", name: "iPad" }, NOW + 1);
    expect(reserved.ok).toBe(true);
    if (!reserved.ok) return;
    expect(reserved.state.closed).toBe("used");
    // …and a third start is CLOSED (no window at all).
    const third = checkStart({
      codeHash: HASH,
      until: NOW + 2 * DAY,
      max: 2,
      now: NOW,
      state: { kind: "ok", state: reserved.state },
      statePath: join(storeDir, REVIEW_STATE_FILENAME),
    });
    expect("start" in third ? third.start : "refuse").toBe("closed");
  });

  test("a window that failed to open is not retried in a hot loop: the daemon's timers still fire", async () => {
    const storeDir = newStore();
    let calls = 0;
    let timerFired = false;
    // `pair` refusing at once takes no slot (review round 1, finding 1): the
    // runner must WAIT before retrying, never chain microtasks — the daemon's
    // timers (TTL sweeps, SIGTERM) and its stderr must keep flowing.
    const runner = start(storeDir, {
      pair: async () => {
        calls += 1;
        if (calls > 50) runner.stop(); // the microtask chain would reach this at once
        return 1; // EXIT.failed, synchronously
      },
    });
    setTimeout(() => {
      timerFired = true;
      runner.stop();
    }, 10);
    await runner.done;
    expect(calls).toBe(1);
    expect(timerFired).toBe(true);
  });

  test("the daemon's shutdown ends the loop even when the window keeps refusing", async () => {
    const storeDir = newStore();
    const controller = new AbortController();
    let calls = 0;
    const runner = start(storeDir, {
      signal: controller.signal,
      pair: async () => {
        calls += 1;
        if (calls > 50) runner.stop(); // an abort-blind loop would reach this at once
        return 1;
      },
    });
    setTimeout(() => controller.abort(), 10);
    await runner.done;
    expect(calls).toBe(1);
  });

  test("the 100th wrong code closes the state for good and aborts the window", async () => {
    const storeDir = newStore();
    let aborted = false;
    const runner = start(storeDir, {
      pair: async (options) => {
        options.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        await new Promise<void>((resolve) =>
          options.signal?.addEventListener("abort", () => resolve()),
        );
        return 0;
      },
    });
    await Bun.sleep(5);
    for (let i = 0; i < REVIEW_MAX_WRONG_CODES; i++) runner.onWrongCode();
    await runner.done;
    expect(aborted).toBe(true);
    const disk = readReviewStateText(readFileSync(join(storeDir, REVIEW_STATE_FILENAME), "utf8"));
    if (disk.kind !== "ok") throw new Error("state expected");
    expect(disk.state.closed).toBe("wrong_codes");
    expect(disk.state.wrongCodes).toBe(REVIEW_MAX_WRONG_CODES);
    // The window is gone, so the daemon's handler now answers `invalid_code` for
    // ANY code (`findPairing` finds nothing) — the state can never reopen it.
    const after = checkStart({
      codeHash: HASH,
      until: NOW + 2 * DAY,
      max: 2,
      now: NOW,
      state: disk,
      statePath: join(storeDir, REVIEW_STATE_FILENAME),
    });
    expect("start" in after ? after.start : "refuse").toBe("closed");
  });
});

const NOW = Date.parse("2026-12-15T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const HASH = "a".repeat(64);
const STATE_PATH = "/store/review-pairing.json";

const stateOf = (over: Partial<ReviewState> = {}): ReviewState => ({
  v: 1,
  codeHash: HASH,
  createdAt: NOW - DAY,
  until: NOW + 2 * DAY,
  max: 2,
  accepted: [],
  wrongCodes: 0,
  ...over,
});

describe("the code file", () => {
  test("takes the trimmed, canonical code", () => {
    expect(parseCodeFile("k7m2qx9ab3\n")).toEqual({ ok: true, code: "K7M2QX9AB3" });
  });

  test("refuses anything else, and its reason carries no content (mutation: echo the text)", () => {
    for (const text of ["", "K7M2QX9AB", "K7M2QX9AB33", "héllo", "K7M2QX9AB3 extra"]) {
      const verdict = parseCodeFile(text);
      expect(verdict.ok).toBe(false);
      expect(JSON.stringify(verdict)).not.toContain(text === "" ? "nothing" : text.trim());
    }
  });
});

describe("the state file", () => {
  test("round-trips", () => {
    const read = readReviewStateText(JSON.stringify(stateOf()));
    expect(read).toEqual({ kind: "ok", state: stateOf() });
  });

  test("a malformed or foreign file is reported, never repaired", () => {
    expect(readReviewStateText("{")).toEqual({ kind: "invalid", why: "malformed" });
    expect(readReviewStateText("[]")).toEqual({ kind: "invalid", why: "malformed" });
    expect(readReviewStateText(JSON.stringify({ ...stateOf(), v: 2 }))).toEqual({
      kind: "invalid",
      why: "version",
    });
    expect(readReviewStateText(JSON.stringify({ ...stateOf(), accepted: [{ id: 1 }] }))).toEqual({
      kind: "invalid",
      why: "malformed",
    });
  });
});

describe("checkStart", () => {
  const start = (over: Partial<Parameters<typeof checkStart>[0]> = {}) =>
    checkStart({
      codeHash: HASH,
      until: NOW + DAY,
      max: 2,
      now: NOW,
      state: { kind: "absent" },
      statePath: STATE_PATH,
      untilText: "2026-12-16T12:00:00Z",
      ...over,
    });

  test("a fresh window opens with `until` and N pinned", () => {
    expect(start()).toEqual({
      start: "open",
      state: stateOf({ createdAt: NOW, until: NOW + DAY }),
    });
  });

  test("a missing or invalid date is refused", () => {
    expect(start({ until: Number.NaN })).toMatchObject({ refuse: expect.stringContaining("ISO") });
  });

  test("a date in the past is refused", () => {
    expect(start({ until: NOW })).toMatchObject({
      refuse: expect.stringContaining("in the past"),
    });
  });

  test("more than 14 days away is refused on a fresh state (mutation: drop the check)", () => {
    expect(start({ until: NOW + (REVIEW_MAX_DAYS + 1) * DAY })).toMatchObject({
      refuse: expect.stringContaining("more than 14 days"),
    });
    // Exactly 14 days is allowed.
    const at14 = start({ until: NOW + REVIEW_MAX_DAYS * DAY });
    expect("start" in at14 ? at14.start : "refuse").toBe("open");
  });

  test("--pair-max outside 1–3 is refused", () => {
    for (const max of [0, 4, 1.5, Number.NaN]) {
      expect(start({ max })).toMatchObject({ refuse: expect.stringContaining("--pair-max") });
    }
  });

  test("a state made with another code, date or limit refuses and names the file to delete", () => {
    const other = (over: Partial<ReviewState>) =>
      start({ state: { kind: "ok", state: stateOf(over) } });
    for (const over of [{ codeHash: "b".repeat(64) }, { until: NOW + 3 * DAY }, { max: 3 }]) {
      const verdict = other(over);
      expect("refuse" in verdict ? verdict.refuse : "").toContain(
        `delete ${STATE_PATH} to start a new review window`,
      );
    }
  });

  test("a malformed or unknown-version state refuses, and the file is left to the operator", () => {
    for (const why of ["malformed", "version"] as const) {
      const verdict = start({ state: { kind: "invalid", why } });
      expect("refuse" in verdict ? verdict.refuse : "").toContain(STATE_PATH);
    }
  });

  test("a restart with the same flags re-opens the SAME pinned state (never a new window)", () => {
    const saved = stateOf({ accepted: [{ id: "d1", name: "iPhone", at: NOW - 1000 }] });
    const verdict = start({
      state: { kind: "ok", state: saved },
      until: saved.until,
      max: saved.max,
      now: NOW,
    });
    expect(verdict).toEqual({ start: "open", state: saved });
  });

  test("a used-up or burnt state starts the daemon with NO window (decision 4)", () => {
    for (const closed of ["used", "wrong_codes"] as const) {
      const verdict = start({
        state: { kind: "ok", state: stateOf({ closed }) },
        until: stateOf().until,
      });
      expect(verdict).toMatchObject({ start: "closed", reason: closed });
    }
  });
});

describe("reserve", () => {
  test("takes a slot and records the device, the name and the time", () => {
    const verdict = reserve(stateOf(), { id: "d1", name: "iPhone" }, NOW);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.state.accepted).toEqual([{ id: "d1", name: "iPhone", at: NOW }]);
    }
  });

  test("refuses the (N+1)th phone and closes on the last slot (mutation: drop the cap)", () => {
    const full = stateOf({
      accepted: [
        { id: "d1", name: "a", at: NOW },
        { id: "d2", name: "b", at: NOW },
      ],
    });
    expect(reserve(full, { id: "d3", name: "c" }, NOW)).toEqual({ ok: false, reason: "used" });
    const one = reserve(stateOf(), { id: "d1", name: "a" }, NOW);
    expect(one.ok && one.state.closed).toBeUndefined();
    const last = one.ok ? reserve(one.state, { id: "d2", name: "b" }, NOW) : undefined;
    expect(last?.ok && last.state.closed).toBe("used");
  });

  test("refuses any claim after `until`", () => {
    expect(reserve(stateOf(), { id: "d1", name: "a" }, stateOf().until)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  test("refuses a closed state", () => {
    expect(reserve(stateOf({ closed: "wrong_codes" }), { id: "d1", name: "a" }, NOW)).toEqual({
      ok: false,
      reason: "closed",
    });
  });
});

describe("noteWrongCode", () => {
  test("counts, and closes for good at the ceiling (mutation: drop the ceiling)", () => {
    let state = stateOf();
    for (let i = 1; i <= REVIEW_MAX_WRONG_CODES; i++) {
      state = noteWrongCode(state);
      expect(state.wrongCodes).toBe(i);
      expect(state.closed ?? "open").toBe(i === REVIEW_MAX_WRONG_CODES ? "wrong_codes" : "open");
    }
  });
});
