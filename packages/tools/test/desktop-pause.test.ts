/**
 * feat/desktop-person-pause T2: the person's input PAUSES (it no longer stops)
 * on the lease store — the turn's lend stands, only a person resumes, and every
 * other end (Stop, the cap, the turn, the helper's death, an abort) releases
 * whoever waits.
 */
import { describe, expect, test } from "bun:test";
import {
  type DesktopAction,
  type DesktopContext,
  PAUSE_CAP_MS,
  decideDesktopAction,
} from "@tentacle/core";
import { type DesktopArm, DesktopLeases, type DesktopPauseShow } from "../src/desktop-leases.ts";

const action: DesktopAction = {
  op: "type",
  window: { app: "TextEdit", id: "w1", title: "Untitled" },
};
const PHONE = { kind: "device", deviceId: "dev-1" } as const;

function harness(options: { capable?: boolean; armFails?: () => boolean } = {}) {
  const clock = { t: 1_000 };
  const arms: DesktopArm[] = [];
  const disarms: string[] = [];
  const shows: DesktopPauseShow[] = [];
  const clears: string[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  let n = 0;
  const store = new DesktopLeases({
    now: () => clock.t,
    arm: async (arm) => {
      if (options.armFails?.() === true) throw new Error("busy");
      arms.push(arm);
    },
    disarm: (token) => {
      disarms.push(token);
    },
    token: () => `tok${++n}`,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    unschedule: (handle) => {
      (handle as { live: boolean }).live = false;
    },
    ...(options.capable === false
      ? {}
      : {
          pause: {
            show: (show: DesktopPauseShow) => shows.push(show),
            clear: (id: string) => clears.push(id),
          },
        }),
  });
  const fire = (ms: number): void => {
    for (const timer of timers.filter((t) => t.live && t.ms === ms)) {
      timer.live = false;
      timer.run();
    }
  };
  const lent = async () => {
    store.remember("s1", "app", "TextEdit");
    return store.armOnce("s1", action.window, 5_000, "turn-1", true);
  };
  const lease = async () => {
    const ctx: DesktopContext = {
      sessionId: "s1",
      turnId: "turn-1",
      now: clock.t,
      neverCapture: [],
    };
    const record = await store.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease opened");
    return record;
  };
  const personInput = (token: string, input = "pointer") =>
    store.onHelperEvent({ event: "stopped", token, reason: "user-input", input });
  return { clock, arms, disarms, shows, clears, timers, store, fire, lent, lease, personInput };
}

const pauseIdOf = (store: DesktopLeases): string => {
  const view = store.pauseView("s1");
  if (view === null) throw new Error("not paused");
  return view.pauseId;
};

describe("a person's input pauses (T2)", () => {
  // The Context's repro, inverted.
  test("on a lent one-shot: paused, the turn is NOT revoked, the grant is kept", async () => {
    const h = harness();
    const token = await h.lent();
    expect(h.arms[0]?.pausable).toBe(true);
    h.personInput(token);
    expect(h.store.isRevoked("s1", "turn-1")).toBe(false);
    expect(h.store.grantView("s1")).toEqual({ apps: ["textedit"] });
    const view = h.store.pauseView("s1");
    expect(view?.input).toBe("pointer");
    expect(view?.endsInMs).toBe(PAUSE_CAP_MS);
    expect(h.shows.map((s) => s.pause)).toEqual([view?.pauseId ?? ""]);
    expect(await h.store.stopCause(token)).toBe("pause");
  });

  test("an incapable helper: today's stop (revoked, grant dropped, no pausable arm)", async () => {
    const h = harness({ capable: false });
    const token = await h.lent();
    expect(h.arms[0]?.pausable).toBeUndefined();
    h.personInput(token);
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
    expect(h.store.grantView("s1")).toEqual({});
    expect(h.store.pauseView("s1")).toBeNull();
  });

  test("a hard ask's one-shot is not pausable: stopped as today", async () => {
    const h = harness();
    // The toolset passes the turn for a hard ask's one-shot too (a stop revokes it).
    const token = await h.store.armOnce("s1", action.window, 5_000, "turn-1");
    expect(h.arms[0]?.pausable).toBeUndefined();
    h.personInput(token);
    expect(h.store.pauseView("s1")).toBeNull();
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
    expect(await h.store.stopCause(token)).toBe("stop");
  });

  test("the kill switch on a lease stops, never pauses", async () => {
    const h = harness();
    const record = await h.lease();
    h.store.onHelperEvent({ event: "stopped", token: record.token, reason: "hotkey" });
    expect(h.store.pauseView("s1")).toBeNull();
    expect(h.store.lastEnd("s1")?.reason).toBe("stop");
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
  });
});

describe("answering a pause (T2)", () => {
  test("resume by a device re-arms the lease with a NEW token, same expiry; waiters resumed", async () => {
    const h = harness();
    const record = await h.lease();
    h.personInput(record.token);
    expect(h.store.record("s1")).toBeNull();
    const waiting = h.store.awaitPause("s1");
    const result = await h.store.answerPause("s1", pauseIdOf(h.store), "resume", PHONE);
    expect(result).toEqual({ ok: true });
    expect(await waiting).toBe("resumed");
    const resumed = h.store.record("s1");
    expect(resumed?.id).toBe(record.id);
    expect(resumed?.token).not.toBe(record.token);
    expect(resumed?.lease.expiresAt).toBe(record.lease.expiresAt);
    expect(h.arms.at(-1)?.token).toBe(resumed?.token ?? "");
    expect(h.clears.length).toBe(1);
    expect(h.store.isRevoked("s1", "turn-1")).toBe(false);
  });

  // Mutation: skip `answerAllowed` in `answerPause` → these resumes succeed → red.
  test("a resume from a non-person (the model, a token principal) is refused", async () => {
    const h = harness();
    const token = await h.lent();
    h.personInput(token);
    const id = pauseIdOf(h.store);
    for (const by of [null, undefined, { kind: "model" }, { kind: "device" }]) {
      expect(await h.store.answerPause("s1", id, "resume", by)).toEqual({
        ok: false,
        reason: "not-a-person",
      });
    }
    expect(h.store.pauseView("s1")?.pauseId).toBe(id);
  });

  test("stop → revoked + the app's grant dropped, ended user-input; waiters stopped", async () => {
    const h = harness();
    const token = await h.lent();
    h.personInput(token);
    const waiting = h.store.awaitPause("s1");
    expect(await h.store.answerPause("s1", pauseIdOf(h.store), "stop", null)).toEqual({ ok: true });
    expect(await waiting).toBe("stopped");
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
    expect(h.store.grantView("s1")).toEqual({});
    expect(h.store.lastEnd("s1")?.reason).toBe("user-input");
  });

  test("the 2-min cap ends it pause-timeout: revoked, the next action asks", async () => {
    const h = harness();
    const token = await h.lent();
    h.personInput(token);
    const waiting = h.store.awaitPause("s1");
    h.fire(PAUSE_CAP_MS);
    expect(await waiting).toBe("stopped");
    expect(h.store.lastEnd("s1")?.reason).toBe("pause-timeout");
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
    expect(h.store.grantView("s1")).toEqual({});
    expect(h.store.pauseView("s1")).toBeNull();
  });

  test("turn end, helper exit and an abort each release the waiters", async () => {
    const turn = harness();
    turn.personInput(await turn.lent());
    const a = turn.store.awaitPause("s1");
    turn.store.turnFinished("s1", "turn-1");
    expect(await a).toBe("stopped");
    expect(turn.store.pauseView("s1")).toBeNull();
    expect(turn.clears.length).toBe(1);

    const exit = harness();
    exit.personInput(await exit.lent());
    const b = exit.store.awaitPause("s1");
    exit.store.helperExited();
    expect(await b).toBe("stopped");

    const abort = harness();
    abort.personInput(await abort.lent());
    const controller = new AbortController();
    const c = abort.store.awaitPause("s1", controller.signal);
    controller.abort();
    expect(await c).toBe("stopped");
    // The abort releases only that call: the pause stands for the person.
    expect(abort.store.pauseView("s1")).not.toBeNull();
  });

  test("a stale pause id is stale; the first answer wins", async () => {
    const h = harness();
    h.personInput(await h.lent());
    const id = pauseIdOf(h.store);
    expect(await h.store.answerPause("s1", "nope", "stop", null)).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(await h.store.answerPause("s1", id, "resume", PHONE)).toEqual({ ok: true });
    expect(await h.store.answerPause("s1", id, "stop", null)).toEqual({
      ok: false,
      reason: "stale",
    });
  });

  test("the phone's Stop on a paused lease ends the pause", async () => {
    const h = harness();
    const record = await h.lease();
    h.personInput(record.token);
    expect(h.store.stop("s1", record.id)).toBe(true);
    expect(h.store.pauseView("s1")).toBeNull();
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
  });

  test("the indicator's pause_answer resumes (a person on the computer)", async () => {
    const h = harness();
    h.personInput(await h.lent());
    const waiting = h.store.awaitPause("s1");
    h.store.onHelperEvent({ event: "pause_answer", token: pauseIdOf(h.store), reason: "resume" });
    expect(await waiting).toBe("resumed");
  });

  test("the kill switch while paused (pause_answer kill) ends it stop", async () => {
    const h = harness();
    h.personInput(await h.lent());
    h.store.onHelperEvent({ event: "pause_answer", token: pauseIdOf(h.store), reason: "kill" });
    expect(h.store.lastEnd("s1")?.reason).toBe("stop");
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
  });

  test("a resume refused busy ends the pause as a stop", async () => {
    let fail = false;
    const h = harness({ armFails: () => fail });
    const record = await h.lease();
    h.personInput(record.token);
    fail = true;
    const waiting = h.store.awaitPause("s1");
    expect(await h.store.answerPause("s1", pauseIdOf(h.store), "resume", PHONE)).toEqual({
      ok: false,
      reason: "busy",
    });
    expect(await waiting).toBe("stopped");
    expect(h.store.record("s1")).toBeNull();
  });

  test("a lease that expired during the pause ends expiry on resume", async () => {
    const h = harness();
    const record = await h.lease();
    h.personInput(record.token);
    h.clock.t = record.lease.expiresAt + 1;
    expect(await h.store.answerPause("s1", pauseIdOf(h.store), "resume", PHONE)).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(h.store.lastEnd("s1")?.reason).toBe("expiry");
  });
});

describe("stopCause (T2)", () => {
  test("waits for an event that comes after the op's reply", async () => {
    const h = harness();
    const token = await h.lent();
    const cause = h.store.stopCause(token);
    h.personInput(token);
    expect(await cause).toBe("pause");
  });

  test("no event within the deadline → stop (fail-closed)", async () => {
    const h = harness();
    const token = await h.lent();
    const cause = h.store.stopCause(token);
    h.fire(2_000);
    expect(await cause).toBe("stop");
  });
});

/** feat/browser-person-pause T2: a token-free watch window on the same store. */
function watchHarness(
  options: { watch?: boolean; on?: () => Promise<unknown>; capable?: boolean } = {},
) {
  const ons: { watch: string; session: string; expiresInMs: number }[] = [];
  const offs: string[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  let n = 0;
  const store = new DesktopLeases({
    now: () => 1_000,
    arm: async () => {},
    disarm: () => {},
    labelOf: (s) => `proj · ${s}`,
    token: () => `w${++n}`,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    unschedule: (handle) => {
      (handle as { live: boolean }).live = false;
    },
    ...(options.capable === false ? {} : { pause: { show: () => {}, clear: () => {} } }),
    ...(options.watch === false
      ? {}
      : {
          watch: {
            on: (w: { watch: string; session: string; expiresInMs: number }) => {
              ons.push(w);
              return options.on?.() ?? Promise.resolve({});
            },
            off: (id: string) => {
              offs.push(id);
            },
          },
        }),
  });
  const fire = (ms: number): void => {
    for (const timer of timers.filter((t) => t.live && t.ms === ms)) {
      timer.live = false;
      timer.run();
    }
  };
  const label = { app: "Chrome", title: "https://example.com" };
  return { store, ons, offs, fire, label };
}

describe("a browser watch window (feat/browser-person-pause T2)", () => {
  test("no watch option (or no pause) → null, no op sent", async () => {
    const h = watchHarness({ watch: false });
    expect(await h.store.watch("s1", "turn-1", h.label)).toBeNull();
    const noPause = watchHarness({ capable: false });
    expect(await noPause.store.watch("s1", "turn-1", noPause.label)).toBeNull();
    expect(noPause.ons).toEqual([]);
  });

  test("an empty turn id → null, no op sent", async () => {
    const h = watchHarness();
    expect(await h.store.watch("s1", "", h.label)).toBeNull();
    expect(h.ons).toEqual([]);
  });

  test("with it → `on` is sent with the session's label; the person's input pauses", async () => {
    const h = watchHarness();
    const id = await h.store.watch("s1", "turn-1", h.label);
    expect(id).toBe("w1");
    expect(h.ons).toEqual([{ watch: "w1", session: "proj · s1", expiresInMs: 60_000 }]);
    h.store.onHelperEvent({
      event: "stopped",
      token: "w1",
      reason: "user-input",
      input: "pointer",
    });
    const view = h.store.pauseView("s1");
    expect(view?.app).toBe("Chrome");
    expect(view?.title).toBe("https://example.com");
    expect(view?.input).toBe("pointer");
    expect(h.store.isRevoked("s1", "turn-1")).toBe(false);
  });

  test("a paused session opens no watch", async () => {
    const h = watchHarness();
    await h.store.watch("s1", "turn-1", h.label);
    h.store.onHelperEvent({ event: "stopped", token: "w1", reason: "user-input", input: "key" });
    expect(await h.store.watch("s1", "turn-1", h.label)).toBeNull();
    expect(h.ons.length).toBe(1);
  });

  test("the kill switch on a watch: no pause, the turn is revoked", async () => {
    const h = watchHarness();
    await h.store.watch("s1", "turn-1", h.label);
    h.store.onHelperEvent({ event: "stopped", token: "w1", reason: "hotkey" });
    expect(h.store.pauseView("s1")).toBeNull();
    expect(h.store.isRevoked("s1", "turn-1")).toBe(true);
  });

  test("an INDICATOR resume settles the waiters `resumed`", async () => {
    const h = watchHarness();
    await h.store.watch("s1", "turn-1", h.label);
    h.store.onHelperEvent({
      event: "stopped",
      token: "w1",
      reason: "user-input",
      input: "pointer",
    });
    const waiting = h.store.awaitPause("s1");
    const view = h.store.pauseView("s1");
    if (view === null) throw new Error("not paused");
    h.store.onHelperEvent({ event: "pause_answer", token: view.pauseId, reason: "resume" });
    expect(await waiting).toBe("resumed");
    expect(h.store.pauseView("s1")).toBeNull();
    expect(h.store.isRevoked("s1", "turn-1")).toBe(false);
  });

  test("an event after `unwatch` (same turn) still pauses; after `turnFinished` it does not", async () => {
    const h = watchHarness();
    const id = await h.store.watch("s1", "turn-1", h.label);
    if (id === null) throw new Error("no watch");
    h.store.unwatch(id);
    expect(h.offs).toEqual(["w1"]);
    h.store.onHelperEvent({ event: "stopped", token: id, reason: "user-input", input: "key" });
    expect(h.store.pauseView("s1")).not.toBeNull();

    const later = watchHarness();
    const id2 = await later.store.watch("s1", "turn-1", later.label);
    if (id2 === null) throw new Error("no watch");
    later.store.unwatch(id2);
    later.store.turnFinished("s1", "turn-1");
    later.store.onHelperEvent({ event: "stopped", token: id2, reason: "user-input", input: "key" });
    expect(later.store.pauseView("s1")).toBeNull();
    expect(later.store.isRevoked("s1", "turn-1")).toBe(false);
  });

  test("a refused `on` → null and the record is gone", async () => {
    const h = watchHarness({ on: () => Promise.reject(new Error("not_armed")) });
    expect(await h.store.watch("s1", "turn-1", h.label)).toBeNull();
    h.store.onHelperEvent({ event: "stopped", token: "w1", reason: "user-input", input: "key" });
    expect(h.store.pauseView("s1")).toBeNull();
  });

  test("a silent `on` → null after `stopCauseMs`, and the late watch is dropped", async () => {
    const h = watchHarness({ on: () => new Promise(() => {}) });
    const pending = h.store.watch("s1", "turn-1", h.label);
    h.fire(2_000);
    expect(await pending).toBeNull();
    expect(h.offs).toEqual(["w1"]);
    h.store.onHelperEvent({ event: "stopped", token: "w1", reason: "user-input", input: "key" });
    expect(h.store.pauseView("s1")).toBeNull();
  });
});
