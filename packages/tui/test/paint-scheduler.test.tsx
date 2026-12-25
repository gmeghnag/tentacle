import { afterEach, describe, expect, test } from "bun:test";
import { Text } from "ink";
import { render } from "ink-testing-library";
import React, { useEffect } from "react";
import { until } from "../../client/test/support/fakes.ts";
import { type PaintScheduler, usePaintScheduler } from "../src/hooks.ts";

/**
 * Deterministic: the pacer's clock is FAKE (each render advances it by `cost`),
 * and the interval it asks for is observed at `setTimeout` — never a wall-clock
 * burn or a fixed sleep (AGENTS §9). Real timers only deliver the paint; every
 * wait polls its condition with a throwing timeout.
 */
function harness(cost: number) {
  const box: { sched: PaintScheduler | null; paints: number; value: string; clock: number } = {
    sched: null,
    paints: 0,
    value: "",
    clock: 0,
  };
  function Probe() {
    const sched = usePaintScheduler(33, undefined, () => box.clock);
    box.sched = sched;
    box.clock += cost; // this render "took" `cost` ms
    // Declared after the hook's own effect, so when `paints` moves the pacer
    // has already recorded this commit's cost.
    useEffect(() => {
      box.paints++;
    });
    return <Text>{box.value}</Text>;
  }
  return { box, Probe };
}

const realSetTimeout = globalThis.setTimeout;
let delays: number[] = [];
let capture = false;
function spyTimers() {
  delays = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (capture) {
      delays.push(ms ?? 0);
    }
    return realSetTimeout(fn, ms, ...rest);
  }) as typeof setTimeout;
}
/** The delays `scheduleFlush`/`noteInput` asked for while `fn` ran. */
function asked(fn: () => void): number[] {
  delays = [];
  capture = true;
  try {
    fn();
  } finally {
    capture = false;
  }
  return [...delays];
}
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
});

/** Schedule one flush and wait for its paint (a paint that costs `cost`). */
async function paintOnce(box: ReturnType<typeof harness>["box"], text: string) {
  const before = box.paints;
  box.value = text;
  box.sched?.scheduleFlush();
  await until(() => box.paints > before);
}

describe("usePaintScheduler — adaptive interval", () => {
  test("a heavy render stretches the next interval (cost / 0.25), capped at 250", async () => {
    spyTimers();
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await until(() => box.paints >= 1);
    // the mount was not a scheduler paint: still the floor
    expect(asked(() => box.sched?.scheduleFlush())).toEqual([33]);
    await until(() => box.paints >= 2);
    expect(asked(() => box.sched?.scheduleFlush())).toEqual([160]); // 40 / 0.25
    await until(() => box.paints >= 3);
    app.unmount();

    const huge = harness(1000);
    const app2 = render(<huge.Probe />);
    await until(() => huge.box.paints >= 1);
    await paintOnce(huge.box, "x");
    expect(asked(() => huge.box.sched?.scheduleFlush())).toEqual([250]);
    await until(() => huge.box.paints >= 3);
    app2.unmount();
  });

  test("a cheap render keeps today's 33 ms every time", async () => {
    spyTimers();
    const { box, Probe } = harness(0);
    const app = render(<Probe />);
    await until(() => box.paints >= 1);
    for (let i = 0; i < 4; i++) {
      expect(asked(() => box.sched?.scheduleFlush())).toEqual([33]);
      await until(() => box.paints >= i + 2);
    }
    app.unmount();
  });

  test("the last delta is painted: flushNow is immediate, a timer-held delta lands", async () => {
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await paintOnce(box, "a");
    box.value = "FINAL";
    box.sched?.flushNow();
    await until(() => app.lastFrame()?.includes("FINAL") === true);
    box.value = "LAST DELTA";
    box.sched?.scheduleFlush();
    await until(() => app.lastFrame()?.includes("LAST DELTA") === true);
    app.unmount();
  });

  test("noteInput drops the stretch: the next flush is armed at the floor again", async () => {
    spyTimers();
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await paintOnce(box, "a"); // measured: interval now 160
    await until(() => box.paints >= 2);
    box.sched?.noteInput();
    expect(asked(() => box.sched?.scheduleFlush())).toEqual([33]);
    await until(() => box.paints >= 3);
    app.unmount();
  });

  test("noteInput RE-ARMS a flush already waiting out the stretch at the floor", async () => {
    spyTimers();
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await paintOnce(box, "a"); // interval now 160
    await until(() => box.paints >= 2);
    const stretched = asked(() => box.sched?.scheduleFlush()); // pending, 160 ms
    expect(stretched).toEqual([160]);
    const before = box.paints;
    const rearmed = asked(() => box.sched?.noteInput());
    expect(rearmed).toEqual([33]); // without the re-arm: [] (the 160 ms timer stays)
    await until(() => box.paints > before);
    app.unmount();
  });
});
