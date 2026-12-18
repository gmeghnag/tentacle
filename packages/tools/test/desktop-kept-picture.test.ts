/**
 * The picture outlives the model's control (docs/fix/live-video-encoder.md, owner
 * 2026-12-18/19): a person's input stops only the model, the same stream goes on up
 * to 30 minutes from the pause, and EVERY later end leaves nothing on the Mac.
 *
 * Over the honest helper (`fake-desktop-helper.ts`): `disarm` really drops the hold
 * and the stream. «The same stream» is the helper's own stream object, never a count
 * of ops.
 */
import { describe, expect, test } from "bun:test";
import { ACTING_OPS } from "./support/fake-desktop-helper.ts";
import { PERSON, keptPictureRig } from "./support/kept-picture-rig.ts";

const SECOND = 1_000;
const MINUTE = 60_000;

/** A live lease on `w1` whose picture phone A streams. */
async function watched() {
  const r = keptPictureRig();
  const lease = await r.open();
  expect((await r.set.liveStart("s1", lease.id, "v=0", "A")).ok).toBe(true);
  r.helper.say("visible");
  await r.settle();
  const stream = r.helper.stream;
  if (stream === undefined) throw new Error("no stream");
  return { r, lease, stream };
}

/** …and the person touched the Mac. */
async function paused() {
  const w = await watched();
  await w.r.touch();
  return w;
}

/** …and nobody answered: the model gave up, the picture is kept. */
async function gaveUp(how: "cap" | "turn" = "cap") {
  const w = await paused();
  if (how === "cap") await w.r.advance(2 * MINUTE);
  else {
    // The model answered and its turn ended, 5 seconds into the pause.
    await w.r.advance(5 * SECOND);
    w.r.set.turnFinished("s1", "t1");
    await w.r.settle();
  }
  const kept = w.r.state().kept;
  if (kept === undefined) throw new Error("nothing kept");
  return { ...w, kept };
}

describe("a person's input stops only the model", () => {
  // Mutation: the pause disarms the token (bf9165434) → the stream is gone → red.
  test("at the pause the SAME stream runs, held, with no acting token", async () => {
    const { r, stream } = await paused();
    expect(r.state().paused).toBeDefined();
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.ended).toEqual([]);
    expect(r.helper.latch.size).toBe(0);
    expect(r.helper.holds.get(stream.token)?.kept).toBe(true);
    expect(r.state().lease?.live?.state).toBe("visible");
  });

  test("two pauses and resumes: one stream, start to end", async () => {
    const { r, lease, stream } = await watched();
    for (let cycle = 0; cycle < 2; cycle++) {
      await r.touch();
      expect((await r.set.answerPause("s1", r.pauseId(), "resume", PERSON)).ok).toBe(true);
      expect(r.helper.stream).toBe(stream);
    }
    expect(r.helper.ops("stream_start").length).toBe(1);
    expect(r.lines.some((l) => l.startsWith("live stop"))).toBe(false);
    expect(r.set.liveStop("s1", lease.id, "A")).toBe(true);
    await r.settle();
    // The picture is over; the resumed lease is not. Only its own token stays.
    expect(r.helper.holds.size).toBe(0);
    expect(r.helper.streams.size).toBe(0);
    expect([...r.helper.latch.keys()]).toEqual([r.leases.tokenOf("s1") as string]);
  });

  // The input lands while the helper still connects the stream.
  test("an input while the live view is starting does not refuse it", async () => {
    const r = keptPictureRig();
    const lease = await r.open();
    let answer = (): void => {};
    r.helper.startReply = () =>
      new Promise((resolve) => {
        answer = () => resolve({ answer: "v=0 late" });
      });
    const start = r.set.liveStart("s1", lease.id, "v=0", "A");
    await r.settle();
    await r.touch();
    answer();
    expect(await start).toMatchObject({ ok: true, answer: "v=0 late" });
    expect(r.helper.streams.size).toBe(1);
  });

  // Mutation: let `forget` skip the hold → an icon with no picture for 30 min → red.
  test("…and one that then fails leaves nothing on the Mac", async () => {
    const r = keptPictureRig();
    const lease = await r.open();
    let fail = (): void => {};
    r.helper.startReply = () =>
      new Promise((_resolve, reject) => {
        fail = () => reject(new Error("sidecar"));
      });
    const start = r.set.liveStart("s1", lease.id, "v=0", "A");
    await r.settle();
    await r.touch();
    fail();
    expect((await start).ok).toBe(false);
    await r.settle();
    expect(r.helper.idle).toBe(true);
  });

  test("without a picture the pause disarms as before", async () => {
    const r = keptPictureRig();
    const lease = await r.open();
    await r.touch();
    expect(r.helper.ops("disarm")).toEqual([{ token: lease.token }]);
    expect(r.helper.idle).toBe(true);
  });
});

describe("the model gave up, the picture goes on", () => {
  test("past the 2-minute cap: the same stream, named as that lease's", async () => {
    const { r, lease, stream, kept } = await gaveUp();
    expect(r.state().lease).toBeUndefined();
    expect(r.state().ended).toBe("pause-timeout");
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.ended).toEqual([]);
    expect(kept.leaseId).toBe(lease.id);
    expect(kept.live).toEqual({ state: "visible" });
    expect(kept.expiresInMs).toBe(28 * MINUTE);
    // Never a view somebody opened, and never a window title.
    expect(r.state().phoneView).toEqual({ available: true });
    expect(JSON.stringify(kept)).not.toContain("Scratch");
  });

  // Literal times, from the PAUSE. Mutations of round 1 that were green: the deadline
  // counted from the cap (32:00); ten times longer (300:00) → both red here.
  test("29:59 after the pause it is on; at 30:00 it is off, and nothing stays", async () => {
    const { r, stream } = await gaveUp();
    await r.advance(27 * MINUTE + 59 * SECOND);
    expect(r.helper.stream).toBe(stream);
    expect(r.state().kept?.expiresInMs).toBe(1 * SECOND);
    await r.advance(1 * SECOND);
    expect(r.state().kept).toBeUndefined();
    expect(r.helper.idle).toBe(true);
  });

  // The daemon's own deadline, with a helper that would go on (its clock is another).
  test("the daemon ends it at 30:00 also when the helper does not", async () => {
    const { r, stream } = await gaveUp();
    const hold = r.helper.holds.get(stream.token);
    if (hold === undefined) throw new Error("no hold");
    hold.expiresAt = Number.POSITIVE_INFINITY;
    await r.advance(27 * MINUTE + 59 * SECOND);
    expect(r.helper.stream).toBe(stream);
    await r.advance(1 * SECOND);
    expect(r.helper.idle).toBe(true);
  });

  // Mutation: the helper renews only the stream's own token → it ends early → red.
  // Owner 2026-12-19: the usual case — the model answers and its turn is over.
  // Red on c0b03851c: the turn's end disarmed the hold.
  test("the turn ends while paused: the same stream, 30 minutes from the PAUSE", async () => {
    const { r, lease, stream, kept } = await gaveUp("turn");
    expect(kept).toMatchObject({ leaseId: lease.id, expiresInMs: 30 * MINUTE - 5 * SECOND });
    expect(r.state()).toMatchObject({ ended: "turn-end" });
    expect(r.state().paused).toBeUndefined();
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.latch.size).toBe(0);
    await r.advance(29 * MINUTE + 54 * SECOND);
    expect(r.helper.stream).toBe(stream);
    await r.advance(1 * SECOND);
    expect(r.helper.idle).toBe(true);
    expect(r.state().kept).toBeUndefined();
  });

  test("the turn ended while paused: the answers that crossed it give nothing back", async () => {
    const w = await paused();
    const pause = w.r.pauseId();
    w.r.set.turnFinished("s1", "t1");
    await w.r.settle();
    expect((await w.r.set.answerPause("s1", pause, "resume", PERSON)).ok).toBe(false);
    expect(w.r.leases.tokenOf("s1")).toBeNull();
    expect(w.r.helper.latch.size).toBe(0);
    expect(w.r.helper.stream).toBe(w.stream);
    expect(await w.r.set.answerPause("s1", pause, "stop", null)).toEqual({ ok: true });
    await w.r.settle();
    expect(w.r.helper.idle).toBe(true);
  });

  test("the next turn's lease: same window, same stream; another window, only the new one", async () => {
    const same = await gaveUp("turn");
    const next = await same.r.open();
    await same.r.settle();
    expect(same.r.helper.stream).toBe(same.stream);
    expect(same.r.state().lease).toMatchObject({
      leaseId: next.id,
      live: { continues: same.kept.viewId },
    });
    const other = await gaveUp("turn");
    await other.r.open("w2");
    await other.r.settle();
    expect(other.r.helper.streams.size).toBe(0);
    expect(other.r.helper.holds.size).toBe(0);
    expect(other.r.state().kept).toBeUndefined();
  });

  test("a second pause counts its own 30 minutes", async () => {
    const { r, stream } = await paused();
    await r.advance(1 * MINUTE);
    await r.set.answerPause("s1", r.pauseId(), "resume", PERSON);
    await r.advance(5 * MINUTE);
    await r.touch("key");
    await r.advance(29 * MINUTE + 59 * SECOND);
    expect(r.helper.stream).toBe(stream);
    await r.advance(1 * SECOND);
    expect(r.helper.idle).toBe(true);
  });

  test("a new lease on the same window takes the same stream over, and says so", async () => {
    const { r, stream, kept } = await gaveUp();
    const next = await r.open();
    expect(r.helper.stream).toBe(stream);
    expect(r.state().kept).toBeUndefined();
    expect(r.state().lease?.live).toEqual({
      available: true,
      state: "visible",
      continues: kept.viewId,
    });
    // Its end ends the hold too: the stream's token is not the lease's.
    expect(next.token).not.toBe(stream.token);
    r.set.turnFinished("s1", "t1");
    await r.settle();
    expect(r.helper.idle).toBe(true);
  });

  test("a new lease on ANOTHER window ends it, as a moved lease always did", async () => {
    const { r } = await gaveUp();
    const next = await r.open("w2");
    await r.settle();
    expect(r.state().kept).toBeUndefined();
    expect(r.helper.streams.size).toBe(0);
    expect(r.helper.holds.size).toBe(0);
    expect([...r.helper.latch.keys()]).toEqual([next.token]);
  });

  test("a Resume on a lease already over keeps the picture too", async () => {
    const { r, stream } = await watched();
    await r.advance(9 * MINUTE);
    await r.touch();
    await r.advance(90 * SECOND);
    expect(await r.set.answerPause("s1", r.pauseId(), "resume", PERSON)).toMatchObject({
      ok: false,
      reason: "expired",
    });
    expect(r.helper.stream).toBe(stream);
    expect(r.state().kept).toBeDefined();
  });

  test("nothing lengthens it: «+30 min» is refused", async () => {
    const { r, kept } = await gaveUp();
    expect(r.set.extend("s1", kept.viewId, PERSON, 0)).toEqual({
      ok: false,
      reason: "not-a-person",
    });
  });
});

/** Every end, in both states: the stream, the hold and the icon go at once. */
describe("every end leaves nothing on the Mac", () => {
  type W = Awaited<ReturnType<typeof watched>>;
  const ends: Record<string, (w: W) => unknown> = {
    "the session's end": ({ r }) => r.set.sessionClosed("s1"),
    "the hotkey": ({ r }) => r.helper.stopAll("hotkey"),
    "the menu": ({ r }) => r.helper.stopAll("menu"),
    "lost controls": ({ r }) => r.helper.stopAll("controls-lost"),
    "a locked screen": ({ r }) => {
      r.helper.locked = true;
      r.helper.tick();
    },
    "the phone stops watching, and 2 minutes pass": async ({ r, lease }) => {
      const id = r.state().kept?.viewId ?? lease.id;
      expect(r.set.liveStop("s1", id, "A")).toBe(true);
      await r.advance(2 * MINUTE);
    },
    "the phone's connection closes": ({ r, lease }) => {
      // `Connection.close`: the stream it started, then what it owns.
      r.set.liveStop("s1", lease.id, "A", "detached");
      r.set.viewClose("A", "detached");
    },
    "the phone's peer goes away, and 2 minutes pass": async ({ r }) => {
      r.helper.peerGone();
      await r.settle();
      await r.advance(2 * MINUTE);
    },
  };
  for (const [name, end] of Object.entries(ends)) {
    test(`paused: ${name}`, async () => {
      const w = await paused();
      await end(w);
      await w.r.settle();
      expect(w.r.helper.idle).toBe(true);
      expect(w.r.state().kept).toBeUndefined();
    });
    test(`given up: ${name}`, async () => {
      const w = await gaveUp();
      await end(w);
      await w.r.settle();
      expect(w.r.helper.idle).toBe(true);
      expect(w.r.state().kept).toBeUndefined();
    });
    test(`the turn ended while paused: ${name}`, async () => {
      const w = await gaveUp("turn");
      await end(w);
      await w.r.settle();
      expect(w.r.helper.idle).toBe(true);
      expect(w.r.state().kept).toBeUndefined();
    });
  }

  test("paused: Stop on the pause, Stop on the lease", async () => {
    // `kill`: the emergency stop on the Mac, as the helper answers a pause.
    for (const how of ["pause", "lease", "kill"] as const) {
      const { r, lease } = await paused();
      if (how === "pause") await r.set.answerPause("s1", r.pauseId(), "stop", null);
      else if (how === "lease") expect(r.set.stop("s1", lease.id)).toBe(true);
      else r.set.onHelperEvent({ event: "pause_answer", token: r.pauseId(), reason: "kill" });
      await r.settle();
      expect(r.helper.idle, how).toBe(true);
    }
  });

  test("resumed: the lease's end, a Stop and a new viewer each drop the old hold", async () => {
    for (const how of ["turn", "stop", "viewer"] as const) {
      const { r, lease, stream } = await paused();
      await r.set.answerPause("s1", r.pauseId(), "resume", PERSON);
      if (how === "turn") r.set.turnFinished("s1", "t1");
      else if (how === "stop") expect(r.set.stop("s1", lease.id)).toBe(true);
      // A second phone expands the lease: the latest start wins, the first one ends.
      else expect((await r.set.liveStart("s1", lease.id, "v=0", "B")).ok).toBe(true);
      await r.settle();
      expect(r.helper.holds.has(stream.token), how).toBe(false);
      expect(r.helper.streams.has(stream.token), how).toBe(false);
      if (how !== "viewer") expect(r.helper.idle, how).toBe(true);
    }
  });

  test("given up: Stop, also a Stop that crossed the cap", async () => {
    for (const how of ["kept", "lease", "pause", "live-stop"] as const) {
      const w = await paused();
      const pause = w.r.pauseId();
      await w.r.advance(2 * MINUTE);
      const kept = w.r.state().kept?.viewId ?? "";
      if (how === "kept") expect(w.r.set.stop("s1", kept)).toBe(true);
      else if (how === "lease") expect(w.r.set.stop("s1", w.lease.id)).toBe(true);
      else if (how === "pause") {
        expect(await w.r.set.answerPause("s1", pause, "stop", null)).toEqual({ ok: true });
      } else expect(w.r.set.liveStop("s1", w.lease.id, "A")).toBe(true);
      await w.r.settle();
      expect(w.r.helper.idle, how).toBe(true);
      expect(w.r.state().kept, how).toBeUndefined();
    }
  });

  test("the helper's exit ends the picture and sends it nothing", async () => {
    for (const make of [paused, gaveUp]) {
      const { r } = await make();
      const sent = r.helper.calls.length;
      r.set.helperExited();
      await r.settle();
      expect(r.state().kept).toBeUndefined();
      expect(r.lines.some((l) => l.startsWith("live stop"))).toBe(true);
      expect(
        r.helper.calls
          .slice(sent)
          .map((c) => c.op)
          .filter((op) => op !== "stream_stop"),
      ).toEqual([]);
    }
  });

  test("after the cap the turn's end leaves the picture on", async () => {
    const { r, stream } = await gaveUp();
    r.set.turnFinished("s1", "t1");
    await r.settle();
    expect(r.helper.stream).toBe(stream);
  });
});

describe("a kept picture and other people's views", () => {
  const openView = async (
    r: ReturnType<typeof keptPictureRig>,
    owner: string,
    sessionId = "s1",
  ) => {
    const opened = await r.set.viewOpen(sessionId, "w2", "Mail", { id: `dev-${owner}` }, owner);
    if (!opened.ok) throw new Error(opened.reason);
    expect((await r.set.liveStart(sessionId, opened.viewId, "v=0", owner)).ok).toBe(true);
    return opened.viewId;
  };

  // Mutation (bf9165434): the kept hold replaces the one view → B's view ends → red.
  test("phone B's manual view and phone A's picture live side by side, through the cap", async () => {
    const { r, stream } = await watched();
    const view = await openView(r, "B");
    await r.touch("key");
    await r.touch("key");
    await r.advance(2 * MINUTE);
    expect(r.state().phoneView?.view?.viewId).toBe(view);
    expect(r.state().kept?.viewId).not.toBe(view);
    expect(r.helper.streams.get(stream.token)).toBe(stream);
    expect(r.helper.streams.size).toBe(2);
    // Each Stop ends its own.
    expect(r.set.stop("s1", r.state().kept?.viewId ?? "")).toBe(true);
    await r.settle();
    expect(r.state().phoneView?.view?.viewId).toBe(view);
    expect(r.helper.streams.size).toBe(1);
  });

  test("a view opened while a picture is kept ends neither", async () => {
    const { r, kept } = await gaveUp();
    const view = await openView(r, "B");
    expect(r.state().kept?.viewId).toBe(kept.viewId);
    expect(r.state().phoneView?.view?.viewId).toBe(view);
    expect(r.helper.streams.size).toBe(2);
  });

  test("nobody but the phone that streams it may start it", async () => {
    const { r, stream, kept } = await gaveUp();
    expect(await r.set.liveStart("s1", kept.viewId, "v=0", "B")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(r.helper.stream).toBe(stream);
  });

  test("a locked screen ends the kept picture, not a person's own view", async () => {
    const { r } = await watched();
    const view = await openView(r, "B");
    await r.touch();
    r.helper.locked = true;
    await r.advance(1 * SECOND);
    expect(r.state().phoneView?.view?.viewId).toBe(view);
    expect(r.helper.streams.size).toBe(1);
  });
});

// Security: the kept token may show the window, never act on it.
describe("no acting op goes out through a kept token", () => {
  test("every acting op is refused on it: paused, given up, and under the next lease", async () => {
    const { r, stream } = await paused();
    const refused = async () => {
      for (const op of ACTING_OPS) {
        await expect(r.helper.call(op, { token: stream.token })).rejects.toThrow("no token armed");
      }
    };
    await refused();
    await r.advance(2 * MINUTE);
    await refused();
    const next = await r.open();
    await refused();
    // The daemon acts with the lease's token, never the picture's.
    expect(r.leases.tokenOf("s1")).toBe(next.token);
    expect(r.leases.tokenOf("s1")).not.toBe(stream.token);
  });

  test("no token reaches a client's state", async () => {
    const { r, stream } = await gaveUp();
    expect(JSON.stringify(r.state())).not.toContain(stream.token);
  });
});
