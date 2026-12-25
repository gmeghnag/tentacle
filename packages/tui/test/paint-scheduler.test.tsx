import { describe, expect, test } from "bun:test";
import { Text } from "ink";
import { render } from "ink-testing-library";
import React from "react";
import { type PaintScheduler, usePaintScheduler } from "../src/hooks.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A component whose render burns `costMs` of CPU: the heavy streaming message. */
function harness(costMs: number) {
  const box: { sched: PaintScheduler | null; paints: number; value: string } = {
    sched: null,
    paints: 0,
    value: "",
  };
  function Probe() {
    const sched = usePaintScheduler(33);
    box.sched = sched;
    box.paints++;
    const t = performance.now();
    while (performance.now() - t < costMs) {
      // burn: stands in for layoutTranscript on a 100k-char reply
    }
    return <Text>{box.value}</Text>;
  }
  return { box, Probe };
}

/** Feed one "delta" every 5 ms for `ms`, like a fast stream; returns the paints. */
async function stream(box: ReturnType<typeof harness>["box"], ms: number) {
  const end = performance.now() + ms;
  let n = 0;
  while (performance.now() < end) {
    box.value = `delta ${n++}`;
    box.sched?.scheduleFlush();
    await sleep(5);
  }
}

describe("usePaintScheduler — adaptive interval", () => {
  test("a heavy render is NOT repainted at 30 fps: render stays <= ~a quarter of wall time", async () => {
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await sleep(20);
    const before = box.paints;
    const t0 = performance.now();
    await stream(box, 1200);
    const wall = performance.now() - t0;
    const paints = box.paints - before;
    // Fixed 33 ms would give ~16 paints of 40 ms (>= 50% of wall time).
    expect(paints * 40).toBeLessThan(wall * 0.4);
    expect(paints).toBeGreaterThan(2); // the text still flows
    app.unmount();
  });

  test("a cheap render keeps the fast cadence", async () => {
    const { box, Probe } = harness(0);
    const app = render(<Probe />);
    await sleep(20);
    const before = box.paints;
    await stream(box, 600);
    expect(box.paints - before).toBeGreaterThan(8);
    app.unmount();
  });

  test("the last delta is painted: nothing pending is lost, and flushNow is immediate", async () => {
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await stream(box, 500);
    box.value = "FINAL";
    box.sched?.flushNow();
    await sleep(60);
    expect(app.lastFrame()).toContain("FINAL");
    // and a delta left to the timer still lands within the cap (250 ms)
    box.value = "LAST DELTA";
    box.sched?.scheduleFlush();
    await sleep(400);
    expect(app.lastFrame()).toContain("LAST DELTA");
    app.unmount();
  });

  test("noteInput drops the stretch at once", async () => {
    const { box, Probe } = harness(40);
    const app = render(<Probe />);
    await stream(box, 800); // interval now stretched to ~160 ms
    box.sched?.noteInput();
    const before = box.paints;
    box.value = "after input";
    box.sched?.scheduleFlush();
    await sleep(110); // 33 ms floor + a 40 ms render; a stretched interval would not have fired
    expect(box.paints).toBeGreaterThan(before);
    expect(app.lastFrame()).toContain("after input");
    app.unmount();
  });
});
