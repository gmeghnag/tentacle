/**
 * The whole-computer consent ends while a pause waits (docs/feat/desktop-whole-pc.md,
 * the merge of 2026-12-19): a lease that stood only on the consent ends with it, and no
 * Resume gives it back. Any other lease resumes as it always did.
 *
 * On the helper that can pause (`pausingHelper`): no Mac helper does yet.
 */
import { describe, expect, test } from "bun:test";
import { PERSON, keptPictureRig } from "./support/kept-picture-rig.ts";
import { pausingHelper } from "./support/mac-helper.ts";

const MINUTE = 60_000;
type Rig = ReturnType<typeof keptPictureRig>;

/** The person is at the Mac and allowed the whole computer for `minutes`. */
async function rig(minutes = 60) {
  const r = keptPictureRig(pausingHelper);
  const turn = { local: true };
  r.helper.idleMs = 0;
  r.leases.grantWholePc("s1", minutes);
  const asks: unknown[] = [];
  const tools = r.set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (request) => {
      asks.push(request);
      return { allowed: false };
    },
    auto: () => true,
    autoEpoch: () => 0,
    local: () => turn.local,
  });
  const type = async () => {
    const before = asks.length;
    const tool = tools.find((t) => t.name === "desktop_type");
    if (tool === undefined) throw new Error("no desktop_type");
    const result = await tool.execute({ window: "w1", text: "x" }, {
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      toolCallId: "c1",
    } as never);
    await r.settle();
    return { asked: asks.length - before, error: result.isError === true, said: result.content };
  };
  const resume = (pauseId: string) => r.set.answerPause("s1", pauseId, "resume", PERSON);
  return { r, turn, type, resume };
}

/** The consent lends Notes, the model types there, and the person touches the Mac. */
async function pausedOnTheConsent(minutes = 60, watched = false) {
  const w = await rig(minutes);
  expect(await w.type()).toMatchObject({ asked: 0, error: false });
  const lease = w.r.leases.record("s1");
  if (lease === null) throw new Error("no lease");
  if (watched) expect((await w.r.start(lease.id)).ok).toBe(true);
  await w.r.touch();
  return { ...w, lease, pauseId: w.r.pauseId() };
}

const ENDS: Record<string, (r: Rig) => unknown> = {
  "the lock": (r) => r.helper.lock(),
  "⌃⌥⎋": (r) => r.helper.stopAll("hotkey"),
  expiry: (r) => r.advance(MINUTE),
  "Stop on the consent": (r) => r.set.stop("s1", r.state().wholePc?.consentId ?? ""),
  "auto-accept off": (r) => r.set.autoOff("s1"),
  "the session's end": (r) => r.set.sessionEnded("s1"),
};

describe("the consent ends while a pause waits", () => {
  // Mutation: `endWholePc` leaves the pause alone → Resume brings the lease back → red.
  for (const [name, end] of Object.entries(ENDS))
    test(`${name}: no Resume, no token, and the next action asks`, async () => {
      const { r, type, resume, pauseId } = await pausedOnTheConsent(1);
      await end(r);
      await r.settle();
      expect(r.state()).not.toHaveProperty("wholePc");
      expect(r.state()).not.toHaveProperty("paused");
      expect(await resume(pauseId)).toEqual({ ok: false, reason: "stale" });
      expect(r.leases.tokenOf("s1")).toBeNull();
      expect(r.helper.latch.size).toBe(0);
      r.helper.locked = false;
      expect(await type()).toMatchObject({ asked: 1 });
    });

  // Mutation: no look at the consent after the re-arm → red.
  test("it ends while Resume is arming: the token is dropped and nothing comes back", async () => {
    const { r, type, resume, pauseId } = await pausedOnTheConsent();
    const answer = resume(pauseId);
    r.set.autoOff("s1");
    expect(await answer).toEqual({ ok: false, reason: "expired" });
    await r.settle();
    expect(r.leases.tokenOf("s1")).toBeNull();
    expect(r.helper.latch.size).toBe(0);
    expect(await type()).toMatchObject({ asked: 1 });
  });

  test("a call that waited on the pause is told why, not that the person stopped it", async () => {
    const { r, type } = await pausedOnTheConsent(1);
    const waiting = type();
    await r.advance(MINUTE);
    const { said, ...outcome } = await waiting;
    expect(outcome).toEqual({ asked: 0, error: true });
    expect(String(said)).toContain("the whole-computer consent ended");
  });

  // The owner's list of what ends the picture has no consent in it: its time is the
  // pause's. The lock and ⌃⌥⎋ end it on the Mac; Stop is a person's.
  test("the picture goes on when the consent runs out, and ends with the others", async () => {
    const ran = await pausedOnTheConsent(1, true);
    await ran.r.advance(MINUTE);
    expect(ran.r.state().kept).toMatchObject({ leaseId: ran.lease.id, expiresInMs: 29 * MINUTE });
    expect(ran.r.helper.streams.size).toBe(1);
    for (const name of ["the lock", "⌃⌥⎋", "Stop on the consent"]) {
      const { r } = await pausedOnTheConsent(60, true);
      await ENDS[name]?.(r);
      await r.advance(1_000);
      expect(r.state(), name).not.toHaveProperty("kept");
      expect(r.helper.idle, name).toBe(true);
    }
  });
});

describe("what still resumes as before", () => {
  test("the consent stands: the same lease, no ask", async () => {
    const { r, type, resume, lease, pauseId } = await pausedOnTheConsent();
    expect(await resume(pauseId)).toEqual({ ok: true });
    expect(r.leases.record("s1")?.id).toBe(lease.id);
    expect(await type()).toMatchObject({ asked: 0, error: false });
  });

  // A suspended consent has not ended: the pause waits, and the next action judges it.
  test("the consent is only suspended: the pause stays, and the next action asks", async () => {
    const { r, turn, type, resume, pauseId } = await pausedOnTheConsent();
    turn.local = false;
    r.set.turnOrigin("s1", true);
    expect(r.state()).toHaveProperty("paused");
    expect(await resume(pauseId)).toEqual({ ok: true });
    expect(await type()).toMatchObject({ asked: 1 });
  });

  // Mutation: end every paused lease with the consent → red, all of them.
  const theirs: Record<string, (w: Awaited<ReturnType<typeof rig>>) => Promise<unknown>> = {
    "Allow on the window": (w) => w.r.open(),
    "Allow for this session": async (w) => {
      w.r.leases.remember("s1", "app", "Notes");
      return w.type();
    },
  };
  for (const [name, allow] of Object.entries(theirs))
    for (const end of ["the lock", "expiry", "auto-accept off"])
      test(`${name}, then ${end}: the person's own lease comes back`, async () => {
        const w = await rig(1);
        await allow(w);
        const lease = w.r.leases.record("s1");
        await w.r.touch();
        const pauseId = w.r.pauseId();
        await ENDS[end]?.(w.r);
        await w.r.settle();
        w.r.helper.locked = false;
        expect(w.r.state()).not.toHaveProperty("wholePc");
        expect(w.r.state()).toHaveProperty("paused");
        expect(await w.resume(pauseId)).toEqual({ ok: true });
        expect(w.r.leases.record("s1")?.id).toBe(lease?.id ?? "");
        expect(await w.type()).toMatchObject({ asked: 0, error: false });
      });
});
