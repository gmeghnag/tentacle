/**
 * The picture outlives the model's control (docs/fix/live-video-encoder.md, owner
 * 2026-12-18/19): a person's input stops only the model, the same stream goes on up
 * to 30 minutes from the pause, and EVERY later end leaves nothing on the Mac.
 *
 * Over the honest helper (`fake-desktop-helper.ts`): `disarm` really drops the hold
 * and the stream. «The same stream» is the helper's own stream object, never a count
 * of ops.
 *
 * Two helpers. The default is TODAY's Mac helper (`mac-helper.ts`), which cannot pause:
 * the person's input is the model giving up, at once. `paused()` asks for one that can.
 */
import { describe, expect, test } from "bun:test";
import { ACTING_OPS } from "./support/fake-desktop-helper.ts";
import { PERSON, keptPictureRig } from "./support/kept-picture-rig.ts";
import { macHelper, pausingHelper, stoppingHelper } from "./support/mac-helper.ts";

const SECOND = 1_000;
const MINUTE = 60_000;

/** A live lease on `w1` whose picture phone A streams. */
async function watched(offer = stoppingHelper) {
  const r = keptPictureRig(offer);
  const lease = await r.open();
  expect((await r.start(lease.id, "A")).ok).toBe(true);
  r.helper.say("visible");
  await r.settle();
  const stream = r.helper.stream;
  if (stream === undefined) throw new Error("no stream");
  return { r, lease, stream };
}

/** …and the person touched the Mac, with a helper that pauses. */
async function paused() {
  const w = await watched(pausingHelper);
  await w.r.touch();
  return w;
}

/**
 * The model gave up, the picture is kept. `input`: a helper that cannot pause, at the touch.
 * With a helper that pauses, `cap`: nobody answered for 2 minutes; `turn`: the model
 * answered and its turn ended, 5 seconds into the pause.
 */
const GAVE_UP = ["input", "cap", "turn"] as const;
async function gaveUp(how: (typeof GAVE_UP)[number] = "input") {
  const w = how === "input" ? await watched() : await paused();
  if (how === "input") await w.r.touch();
  if (how === "cap") await w.r.advance(2 * MINUTE);
  if (how === "turn") {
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
    const { r, lease, stream } = await watched(pausingHelper);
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
  for (const [name, offer] of Object.entries({ macHelper, stoppingHelper, pausingHelper }))
    test(`an input while the live view is starting does not refuse it (${name})`, async () => {
      const r = keptPictureRig(offer);
      const lease = await r.open();
      let answer = (): void => {};
      r.helper.startReply = () =>
        new Promise((resolve) => {
          answer = () => resolve({ answer: "v=0 late" });
        });
      const start = r.start(lease.id, "A");
      await r.settle();
      await r.touch();
      answer();
      expect(await start).toMatchObject({ ok: true, answer: "v=0 late" });
      expect(r.helper.streams.size).toBe(1);
    });

  // Mutation: let `forget` drop the entry and keep the hold → an icon with no picture → red.
  for (const [name, offer] of Object.entries({ macHelper, stoppingHelper, pausingHelper }))
    test(`…and one that then fails leaves nothing on the Mac after 2 minutes (${name})`, async () => {
      const r = keptPictureRig(offer);
      const lease = await r.open();
      let fail = (): void => {};
      r.helper.startReply = () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error("sidecar"));
        });
      const start = r.start(lease.id, "A");
      await r.settle();
      await r.touch();
      fail();
      expect((await start).ok).toBe(false);
      await r.advance(2 * MINUTE);
      expect(r.helper.idle).toBe(true);
      expect(r.state().kept).toBeUndefined();
    });

  for (const [name, offer] of Object.entries({ macHelper, stoppingHelper, pausingHelper }))
    test(`without a picture the input disarms as before (${name})`, async () => {
      const r = keptPictureRig(offer);
      const lease = await r.open();
      await r.touch();
      expect(r.helper.ops("disarm")).toEqual([{ token: lease.token }]);
      expect(r.helper.idle).toBe(true);
    });
});

describe("the model gave up, the picture goes on", () => {
  // Round 2, HIGH 1. Red on 67d22f90b: the input closed the lease, whose `disarm` took
  // the hold and the stream. No pause to answer, and the next action asks again.
  test("a helper that cannot pause: the input itself is the giving up, 30 minutes from it", async () => {
    const { r, lease, stream, kept } = await gaveUp("input");
    expect(r.state()).toMatchObject({ ended: "user-input" });
    expect(r.state().paused).toBeUndefined();
    expect(r.state().lease).toBeUndefined();
    expect(r.leases.tokenOf("s1")).toBeNull();
    expect(r.leases.isRevoked("s1", "t1")).toBe(true);
    expect(r.helper.latch.size).toBe(0);
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.ended).toEqual([]);
    expect(kept).toMatchObject({ leaseId: lease.id, expiresInMs: 30 * MINUTE });
    await r.advance(29 * MINUTE + 59 * SECOND);
    expect(r.helper.stream).toBe(stream);
    await r.advance(1 * SECOND);
    expect(r.helper.idle).toBe(true);
    expect(r.state().kept).toBeUndefined();
  });

  // The op in flight fails before the `stopped` event says it was the person's input.
  // Mutation: close the lease on that failure at once (67d22f90b) → its `disarm` takes
  // the picture → red. With the hotkey the same wait ends in a real end.
  test("an op in flight that fails first does not take the picture with it", async () => {
    for (const how of ["input", "hotkey"] as const) {
      const { r, stream } = await watched();
      r.helper.lateEvents = true;
      r.helper.beforeAct = () => {
        if (how === "input") r.helper.input();
        else r.helper.stopAll("hotkey");
      };
      const focus = r.set.tools({} as never).find((tool) => tool.name === "desktop_focus");
      if (focus === undefined) throw new Error("no desktop_focus");
      const result = await focus.execute({ window: "w1" }, {
        sessionId: "s1",
        turnId: "t1",
        signal: new AbortController().signal,
      } as never);
      expect(result).toMatchObject({ isError: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(r.leases.tokenOf("s1"), how).toBeNull();
      if (how === "input") expect(r.helper.stream).toBe(stream);
      else expect(r.helper.idle).toBe(true);
    }
  });

  // Mutation: any stop of the lease counts as the person's input → no `disarm` → red.
  test("only the person's input keeps the picture: any other stop disarms the lease", async () => {
    const reasons = ["hotkey", "menu", "controls-lost", "expired", "window-closed", "unheard-of"];
    for (const reason of reasons) {
      const own = await watched();
      const taken = await gaveUp("input");
      // The next lease took the picture over: its token is not the picture's.
      const next = await taken.r.open();
      for (const { r, lease } of [own, { r: taken.r, lease: next }]) {
        r.set.onHelperEvent({ event: "stopped", token: lease.token, reason });
        expect(r.state().kept, reason).toBeUndefined();
        await r.settle();
        expect(r.helper.idle, reason).toBe(true);
      }
    }
  });

  // A respawned helper says `not_armed` and no event: the wait ends by itself.
  // Mutation: close whatever lease the session has by then → red.
  test("a lease opened while a failed op waits for its cause is not closed", async () => {
    const { r, lease } = await watched();
    r.helper.latch.clear();
    const focus = r.set.tools({} as never).find((tool) => tool.name === "desktop_focus");
    if (focus === undefined) throw new Error("no desktop_focus");
    const acting = focus.execute({ window: "w1" }, {
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
    } as never);
    await r.settle();
    expect(r.set.stop("s1", lease.id)).toBe(true);
    const next = await r.open("w2");
    await r.advance(3 * SECOND);
    expect(await acting).toMatchObject({ isError: true });
    expect(r.leases.tokenOf("s1")).toBe(next.token);
  });

  // Today's tap listens to keys, buttons, the wheel and gestures, not to moves.
  test("a helper that cannot pause: a pointer move is no input", async () => {
    const { r, lease } = await watched();
    await r.touch("pointer");
    expect(r.state().lease?.leaseId).toBe(lease.id);
  });

  test("past the 2-minute cap: the same stream, named as that lease's", async () => {
    const { r, lease, stream, kept } = await gaveUp("cap");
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
    const { r, stream } = await gaveUp("cap");
    await r.advance(27 * MINUTE + 59 * SECOND);
    expect(r.helper.stream).toBe(stream);
    expect(r.state().kept?.expiresInMs).toBe(1 * SECOND);
    await r.advance(1 * SECOND);
    expect(r.state().kept).toBeUndefined();
    expect(r.helper.idle).toBe(true);
  });

  // The daemon's own deadline, with a helper that would go on (its clock is another).
  test("the daemon ends it at 30:00 also when the helper does not", async () => {
    const { r, stream } = await gaveUp("cap");
    const hold = r.helper.holds.get(stream.token);
    if (hold === undefined) throw new Error("no hold");
    hold.expiresAt = Number.POSITIVE_INFINITY;
    await r.advance(27 * MINUTE + 59 * SECOND);
    expect(r.helper.stream).toBe(stream);
    await r.advance(1 * SECOND);
    expect(r.helper.idle).toBe(true);
  });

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

  for (const how of GAVE_UP)
    test(`the next turn's lease: same window, same stream; another, only the new one (${how})`, async () => {
      const same = await gaveUp(how);
      const next = await same.r.open();
      await same.r.settle();
      expect(same.r.helper.stream).toBe(same.stream);
      expect(same.r.state().lease).toMatchObject({
        leaseId: next.id,
        live: { continues: same.kept.viewId },
      });
      const other = await gaveUp(how);
      await other.r.open("w2");
      await other.r.settle();
      expect(other.r.helper.streams.size).toBe(0);
      expect(other.r.helper.holds.size).toBe(0);
      expect(other.r.state().kept).toBeUndefined();
    });

  // Mutation: the helper renews only the stream's own token → it ends early → red.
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

  // Today's helper: the second input stops another lease, over a picture that is not its own.
  test("touched, a new lease, touched again: the same stream, 30 minutes from the second", async () => {
    const { r, stream } = await gaveUp("input");
    await r.advance(20 * MINUTE);
    await r.open();
    await r.touch();
    expect(r.leases.tokenOf("s1")).toBeNull();
    expect(r.state().kept?.expiresInMs).toBe(30 * MINUTE);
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
    const { r, stream } = await watched(pausingHelper);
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
    "the phone's connection closes, and 2 minutes pass": async ({ r, lease }) => {
      r.socketCloses(lease.id);
      await r.settle();
      // No frames for nobody, at once.
      expect(r.helper.streams.size).toBe(0);
      await r.advance(2 * MINUTE);
    },
    "the phone is no longer paired": ({ r }) => r.set.deviceRemoved("dev-A"),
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
    for (const how of GAVE_UP)
      test(`given up (${how}): ${name}`, async () => {
        const w = await gaveUp(how);
        await end(w);
        await w.r.settle();
        expect(w.r.helper.idle).toBe(true);
        expect(w.r.state().kept).toBeUndefined();
      });
  }

  test("given up at the input: Stop by the kept id, or one that crossed it", async () => {
    for (const how of ["kept", "lease", "live-stop"] as const) {
      const { r, lease, kept } = await gaveUp("input");
      if (how === "live-stop") expect(r.set.liveStop("s1", lease.id, "A")).toBe(true);
      else expect(r.set.stop("s1", how === "kept" ? kept.viewId : lease.id)).toBe(true);
      await r.settle();
      expect(r.helper.idle, how).toBe(true);
      expect(r.state().kept, how).toBeUndefined();
    }
  });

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
      else expect((await r.start(lease.id, "B")).ok).toBe(true);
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
          .filter((op) => op !== "stream_stop" && op !== "pause_clear"),
      ).toEqual([]);
    }
  });

  test("once the model gave up, the turn's end leaves the picture on", async () => {
    for (const how of GAVE_UP) {
      const { r, stream } = await gaveUp(how);
      r.set.turnFinished("s1", "t1");
      await r.settle();
      expect(r.helper.stream, how).toBe(stream);
    }
  });
});

/**
 * Round 2, MEDIUM 1: the phone glanced away, its peer was lost, a capture was
 * interrupted. The hold waits 2 minutes for the SAME phone, then everything ends.
 */
describe("the picture stopped for a moment", () => {
  type W = Awaited<ReturnType<typeof paused>>;
  const breaks: Record<string, (w: W) => unknown> = {
    "the phone looks away": ({ r, lease }) =>
      r.set.liveStop("s1", r.state().kept?.viewId ?? lease.id, "A"),
    "the peer is lost": ({ r }) => r.helper.peerGone(),
  };
  /** The id the phone asks by: the lease while paused, the kept picture after. */
  const idOf = ({ r, lease }: W) => r.state().kept?.viewId ?? lease.id;
  const states = { paused, "given up": () => gaveUp("input"), "past the cap": () => gaveUp("cap") };

  for (const [state, make] of Object.entries(states)) {
    for (const [name, stop] of Object.entries(breaks)) {
      // Red on 67d22f90b while paused: the hold went with the stream.
      test(`${state}: ${name}, the same phone starts it again; no other can`, async () => {
        const w: W = await make();
        const { r, stream } = w;
        const before = r.state().kept?.expiresInMs;
        await stop(w);
        await r.settle();
        expect(r.helper.streams.size).toBe(0);
        expect(r.helper.holds.has(stream.token)).toBe(true);
        // A pause shows no «kept» of its own.
        expect(r.state().kept === undefined).toBe(before === undefined);
        await r.advance(60 * SECOND);
        expect(await r.start(idOf(w), "B")).toEqual({
          ok: false,
          reason: "gone",
        });
        expect((await r.start(idOf(w), "A")).ok).toBe(true);
        r.helper.say("visible");
        await r.settle();
        expect(r.helper.stream?.token).toBe(stream.token);
        expect(r.helper.latch.size).toBe(0);
        // Its 30 minutes are the first ones: a restart renews nothing.
        const spent = state === "past the cap" ? 3 * MINUTE : MINUTE;
        await r.advance(30 * MINUTE - spent - 1 * SECOND);
        expect(r.helper.streams.size).toBe(1);
        await r.advance(1 * SECOND);
        expect(r.helper.idle).toBe(true);
        expect(r.state().kept).toBeUndefined();
      });

      test(`${state}: ${name} and nobody comes back: all ends 2 minutes later`, async () => {
        const w: W = await make();
        await w.r.advance(30 * SECOND);
        await stop(w);
        await w.r.advance(1 * MINUTE + 58 * SECOND);
        expect(w.r.helper.holds.size).toBe(1);
        await w.r.advance(2 * SECOND);
        expect(w.r.helper.idle).toBe(true);
        expect(w.r.state().kept).toBeUndefined();
        expect((await w.r.start(w.lease.id, "A")).ok).toBe(false);
      });
    }
  }

  // Mutation: forget when the first picture stopped → every failed restart buys 2 more
  // minutes → red.
  test("a restart that never connects does not lengthen the 2 minutes", async () => {
    const { r, lease } = await paused();
    r.set.liveStop("s1", lease.id, "A");
    await r.settle();
    await r.advance(90 * SECOND);
    r.helper.startReply = () => Promise.reject(new Error("sidecar"));
    expect((await r.start(lease.id, "A")).ok).toBe(false);
    expect(r.helper.holds.size).toBe(1);
    await r.advance(30 * SECOND);
    expect(r.helper.idle).toBe(true);
    expect(r.state().kept).toBeUndefined();
  });

  // Mutation: keep the picture after `not_armed` → a banner over nothing → red.
  test("a hold the helper no longer has ends the kept picture at once", async () => {
    const { r, kept } = await gaveUp("input");
    r.set.liveStop("s1", kept.viewId, "A");
    await r.settle();
    r.helper.holds.clear();
    expect(await r.start(kept.viewId, "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(r.state().kept).toBeUndefined();
  });

  // A mint spends the relay's daily budget. Mutation: drop the grant at the pause → red.
  test("paused: the picture starts again with the TURN grant it had", async () => {
    const { r, lease } = await paused();
    expect(await r.set.liveIce("s1", lease.id)).toMatchObject({ ok: true, turn: "on" });
    r.set.liveStop("s1", lease.id, "A");
    await r.settle();
    expect((await r.start(lease.id, "A")).ok).toBe(true);
    expect(r.helper.ops("stream_start").at(-1)).toHaveProperty("ice");
    expect(await r.set.liveIce("s1", lease.id)).toMatchObject({ ok: true, turn: "on" });
    expect(r.mints.n).toBe(1);
  });

  test("paused, away: every end of the pause still leaves nothing", async () => {
    const ends = ["pause", "lease", "kill", "session", "hotkey", "lock", "removed"] as const;
    for (const how of ends) {
      const { r, lease } = await paused();
      r.set.liveStop("s1", lease.id, "A");
      await r.settle();
      expect(r.helper.holds.size, how).toBe(1);
      if (how === "pause") await r.set.answerPause("s1", r.pauseId(), "stop", null);
      if (how === "lease") expect(r.set.stop("s1", lease.id)).toBe(true);
      if (how === "kill") {
        r.set.onHelperEvent({ event: "pause_answer", token: r.pauseId(), reason: "kill" });
      }
      if (how === "session") r.set.sessionClosed("s1");
      if (how === "hotkey") r.helper.stopAll("hotkey");
      if (how === "lock") r.helper.locked = true;
      if (how === "lock") r.helper.tick();
      if (how === "removed") r.set.deviceRemoved("dev-A");
      await r.settle();
      expect(r.helper.idle, how).toBe(true);
      if (["pause", "lease", "kill", "session"].includes(how)) {
        expect(r.leases.pauseView("s1"), how).toBeNull();
      }
    }
  });

  test("paused, away, Resume: the lease streams on its own token, the old hold is gone", async () => {
    const { r, lease, stream } = await paused();
    r.set.liveStop("s1", lease.id, "A");
    await r.set.answerPause("s1", r.pauseId(), "resume", PERSON);
    await r.settle();
    expect(r.helper.holds.size).toBe(0);
    expect((await r.start(lease.id, "A")).ok).toBe(true);
    expect(r.helper.stream?.token).toBe(r.leases.tokenOf("s1") as string);
    expect(r.helper.stream?.token).not.toBe(stream.token);
  });

  test("a phone that starts again before its stop was seen keeps the hold", async () => {
    const { r, lease, stream } = await paused();
    expect((await r.start(lease.id, "A")).ok).toBe(true);
    await r.settle();
    expect(r.helper.holds.has(stream.token)).toBe(true);
    expect(r.helper.streams.size).toBe(1);
  });

  // A `stream` event names only the token, and the picture starts again on the same one.
  // Mutation: start without waiting for the stop's reply → the old stream's end is read
  // as the new one's → red.
  test("the old stream's late end is not the new stream's", async () => {
    const w = await gaveUp("input");
    const { r, kept } = w;
    let stopped = (): void => {};
    r.helper.slowStop = new Promise((resolve) => {
      stopped = resolve;
    });
    r.set.liveStop("s1", kept.viewId, "A");
    const start = r.start(kept.viewId, "A");
    await r.settle();
    stopped();
    expect((await start).ok).toBe(true);
    await r.settle();
    expect(r.helper.streams.size).toBe(1);
    r.helper.say("visible");
    await r.settle();
    expect(r.state().kept?.live).toEqual({ state: "visible" });
  });

  // Round 2, green mutation (b): drop `picture.held = true` in `followLease` → the hold
  // of a RESTARTED picture is nobody's when the next lease ends → red.
  test("started again, then the next turn takes it and ends: no hold is left", async () => {
    const { r, kept, stream } = await gaveUp("input");
    r.set.liveStop("s1", kept.viewId, "A");
    await r.settle();
    expect((await r.start(kept.viewId, "A")).ok).toBe(true);
    const again = r.helper.stream;
    if (again === undefined) throw new Error("not started again");
    await r.open();
    expect(r.helper.stream).toBe(again);
    r.set.turnFinished("s1", "t1");
    await r.settle();
    expect(r.helper.holds.has(stream.token)).toBe(false);
    expect(r.helper.idle).toBe(true);
  });
});

/**
 * Round 3: leaving the app closes the phone's socket, and that is not an end (owner B).
 * `A` is its connection before, `A2` after; the paired device is the same.
 */
describe("the phone's socket closes and the phone comes back", () => {
  type W = Awaited<ReturnType<typeof paused>>;
  const states = { paused, "given up": () => gaveUp("input"), "past the cap": () => gaveUp("cap") };
  const idOf = ({ r, lease }: W) => r.state().kept?.viewId ?? lease.id;

  for (const [state, make] of Object.entries(states)) {
    // Red on a7b35d930: the closed socket disarmed the hold.
    test(`${state}: the same device has it back on a new connection, with no acting right`, async () => {
      const w: W = await make();
      const { r, stream } = w;
      const left = r.state().kept?.expiresInMs;
      r.socketCloses(w.lease.id);
      await r.settle();
      expect(r.helper.streams.size).toBe(0);
      expect(r.helper.holds.has(stream.token)).toBe(true);
      await r.advance(60 * SECOND);
      expect((await r.start(idOf(w), "A2", "dev-A")).ok).toBe(true);
      await r.settle();
      expect(r.helper.streams.size).toBe(1);
      expect(r.helper.stream?.token).toBe(stream.token);
      expect(r.helper.latch.size).toBe(0);
      expect(r.leases.tokenOf("s1")).toBeNull();
      // The 30 minutes are the first ones.
      if (left !== undefined) expect(r.state().kept?.expiresInMs).toBe(left - 60 * SECOND);
      await r.advance(30 * MINUTE);
      expect(r.helper.idle).toBe(true);
    });

    test(`${state}: another phone, or its old connection id, cannot`, async () => {
      const w: W = await make();
      w.r.socketCloses(w.lease.id);
      await w.r.settle();
      const refused = { ok: false, reason: "gone" } as const;
      expect(await w.r.start(idOf(w), "B", "dev-B")).toEqual(refused);
      // The id a client could try to name is not what counts: the device is.
      expect(await w.r.start(idOf(w), "A", "dev-B")).toEqual(refused);
      expect(w.r.helper.streams.size).toBe(0);
    });

    test(`${state}: nobody comes back: on at 1:58, off at 2:00, and then refused`, async () => {
      const w: W = await make();
      const id = idOf(w);
      w.r.socketCloses(w.lease.id);
      await w.r.advance(1 * MINUTE + 58 * SECOND);
      expect(w.r.helper.holds.size).toBe(1);
      await w.r.advance(2 * SECOND);
      expect(w.r.helper.idle).toBe(true);
      expect(w.r.state().kept).toBeUndefined();
      expect((await w.r.start(id, "A2", "dev-A")).ok).toBe(false);
    });

    // A half-open socket: the daemon sees the old one close only after the new start.
    test(`${state}: back before the old socket closes: one stream, and it stays`, async () => {
      const w: W = await make();
      const { r } = w;
      expect((await r.start(idOf(w), "A2", "dev-A")).ok).toBe(true);
      expect((await r.start(idOf(w), "A3", "dev-A")).ok).toBe(true);
      const now = r.helper.stream;
      if (now === undefined) throw new Error("no stream");
      for (const old of ["A", "A2"]) {
        r.set.liveStop("s1", w.lease.id, old, "detached");
        r.set.liveStop("s1", idOf(w), old, "detached");
        r.set.viewClose(old, "detached");
      }
      await r.settle();
      expect(r.helper.streams.size).toBe(1);
      expect(r.helper.stream).toBe(now);
      expect(r.helper.holds.size).toBe(1);
    });

    test(`${state}, away: every real end is final`, async () => {
      for (const how of ["stop", "hotkey", "menu", "lock", "session", "removed"] as const) {
        const w: W = await make();
        const { r } = w;
        const id = idOf(w);
        r.socketCloses(w.lease.id);
        await r.settle();
        if (how === "stop") expect(r.set.stop("s1", id)).toBe(true);
        if (how === "hotkey" || how === "menu") r.helper.stopAll(how);
        if (how === "lock") r.helper.locked = true;
        if (how === "lock") r.helper.tick();
        if (how === "session") r.set.sessionClosed("s1");
        if (how === "removed") r.set.deviceRemoved("dev-A");
        await r.settle();
        expect(r.helper.idle, how).toBe(true);
        r.helper.locked = false;
        expect((await r.start(id, "A2", "dev-A")).ok, how).toBe(false);
        expect(r.helper.idle, how).toBe(true);
      }
    });
  }

  // The close and the model's giving up crossed: the connection knows the lease's id only.
  test("a closed socket is not a Stop that crossed the touch", async () => {
    const { r, lease, kept } = await gaveUp("input");
    r.set.liveStop("s1", lease.id, "A", "detached");
    await r.settle();
    expect(r.state().kept?.viewId).toBe(kept.viewId);
  });

  test("a live lease's picture still ends with the socket: nothing is held", async () => {
    const { r, lease } = await watched();
    r.socketCloses(lease.id);
    await r.settle();
    expect(r.helper.streams.size).toBe(0);
    expect(r.helper.holds.size).toBe(0);
    expect(r.leases.tokenOf("s1")).toBe(lease.token);
  });

  test("removing another phone, or one that only opened its own view, touches nothing else", async () => {
    const { r, stream } = await gaveUp("input");
    const opened = await r.set.viewOpen("s1", "w2", "Mail", { id: "dev-B" }, "B");
    if (!opened.ok) throw new Error(opened.reason);
    r.set.deviceRemoved("dev-B");
    await r.settle();
    expect(r.state().phoneView?.view).toBeUndefined();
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
    expect((await r.start(opened.viewId, owner, undefined, sessionId)).ok).toBe(true);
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
    expect(await r.start(kept.viewId, "B")).toEqual({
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
