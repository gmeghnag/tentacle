/**
 * Today's Mac helper, from its own probe to the toolset `serve` and the worker build
 * (docs/fix/live-video-encoder.md, review round 2). The facts are the helper's
 * (`mac-helper-facts.json`, checked by `HelperFactsTests.swift`); the wiring is the
 * product's `desktopToolsetOf` and `phoneViewGate`.
 */
import { expect, test } from "bun:test";
import type { DesktopActorOp, DesktopHelperEvent } from "../../tools/src/desktop-wire.ts";
import { DESKTOP_READ_OPS } from "../../tools/src/desktop-wire.ts";
import { FakeDesktopHelper } from "../../tools/test/support/fake-desktop-helper.ts";
import {
  MAC_HELPER_OPS,
  macHelper,
  pausingHelper,
  stoppingHelper,
} from "../../tools/test/support/mac-helper.ts";
import { desktopToolsetOf, phoneViewGate } from "../src/desktop-link.ts";

/** Every acting op this build can send; a new one does not compile until it is here. */
const ACTOR_OPS: Record<DesktopActorOp, true> = {
  arm: true,
  disarm: true,
  input: true,
  focus: true,
  launch: true,
  close: true,
  clipboard_read: true,
  clipboard_write: true,
  stream_start: true,
  stream_stop: true,
  pause_show: true,
  pause_clear: true,
  watch: true,
  unwatch: true,
  asking: true,
};

// When the Mac helper learns one of these, this list shrinks and the rigs' default moves.
// feat/desktop-whole-pc P1: it learned the pause, its menu and `asking`.
test("what today's Mac helper does not have: the browser's watch", () => {
  const sent = [...DESKTOP_READ_OPS, ...Object.keys(ACTOR_OPS)];
  expect(sent.filter((op) => !MAC_HELPER_OPS.includes(op))).toEqual(["watch", "unwatch"]);
  // The helper still answers `page`, which this build never sends any more (the desktop
  // knows no sites, browser-asks-simplify R2-3): fix/desktop-helper-drop-page-op.
  expect(MAC_HELPER_OPS.filter((op) => !sent.includes(op))).toEqual(["page"]);
  expect(macHelper).toMatchObject({ actions: true, stream: true, view: true });
  expect(macHelper.pause).toBe(true);
  expect(macHelper.judge).toBe(true);
  expect(macHelper.watch).toBeUndefined();
});

// The journey of `desktop-kept-picture.test.ts` over the product's own wiring: what the
// probe says decides whether the person's input is a pause or the giving up.
for (const [name, offer] of Object.entries({ macHelper, stoppingHelper, pausingHelper })) {
  test(`the person's input with the probe's own offer keeps the picture (${name})`, async () => {
    const events = new Set<(event: DesktopHelperEvent) => void>();
    const helper = new FakeDesktopHelper(
      () => Date.now(),
      (event) => {
        for (const listener of events) listener(event);
      },
      offer,
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const window = { id: "w1", app: "Notes", title: "Scratch" };
    const link = {
      call: async (op: string, args: Record<string, unknown>) =>
        op === "windows"
          ? {
              windows: [
                {
                  ...window,
                  identity: { id: "com.apple.Notes", name: "Notes" },
                  bounds: { x: 0, y: 0, w: 9, h: 9 },
                },
              ],
            }
          : helper.call(op as DesktopActorOp, args),
      onEvent: (listener: (event: DesktopHelperEvent) => void) => {
        events.add(listener);
        return () => events.delete(listener);
      },
      onExit: () => () => {},
    };
    const set = desktopToolsetOf(link as never, [], {
      actions: offer.actions,
      cwd: "/work/notes",
      os: offer.os,
      liveVideo: offer.stream === true,
      phoneView: phoneViewGate({ phoneView: true, liveVideo: true }, offer),
      ...(offer.pause === true ? { pause: true } : {}),
      ...(offer.watch === true ? { watch: true } : {}),
    });
    // The person lends the window for 10 minutes at the model's first action.
    const type = set
      .tools({
        maxEdge: 768,
        maxImageBytes: 1024 * 1024,
        ask: async () => ({ allowed: true, choice: "lease" }) as never,
      })
      .find((tool) => tool.name === "desktop_type");
    if (type === undefined) throw new Error("no desktop_type");
    const typed = await type.execute(
      { window: "w1", text: "x" } as never,
      {
        sessionId: "s1",
        turnId: "t1",
        signal: new AbortController().signal,
        env: {},
      } as never,
    );
    const leaseId = set.leaseView("s1").lease?.leaseId;
    if (leaseId === undefined) throw new Error(`no lease: ${JSON.stringify(typed)}`);
    expect((await set.liveStart("s1", leaseId, "v=0", "A")).ok).toBe(true);
    const picture = helper.stream;
    if (picture === undefined) throw new Error("no stream");
    helper.input();
    await settle();
    expect(helper.stream).toBe(picture);
    expect(helper.latch.size).toBe(0);
    const state = set.leaseView("s1");
    expect(state.paused === undefined).toBe(offer.pause !== true);
    expect(state.kept?.leaseId === leaseId).toBe(offer.pause !== true);
    set.sessionClosed("s1");
    await settle();
    expect(helper.idle).toBe(true);
  });
}
