import { describe, expect, test } from "bun:test";
import { createRepaintPacer, frameFor } from "../src/repaint-pacer.ts";

describe("frameFor", () => {
  test("a cheap render keeps today's 33 ms", () => {
    expect(frameFor(0)).toBe(33);
    expect(frameFor(1)).toBe(33);
    expect(frameFor(8)).toBe(33);
  });
  test("stretches to cost / 0.25 (render <= a quarter of wall time)", () => {
    expect(frameFor(18)).toBe(72);
    expect(frameFor(58)).toBe(232);
  });
  test("capped at 250 ms", () => {
    expect(frameFor(500)).toBe(250);
  });
  test("garbage cost falls back to the floor", () => {
    expect(frameFor(Number.NaN)).toBe(33);
    expect(frameFor(Number.POSITIVE_INFINITY)).toBe(33);
    expect(frameFor(-5)).toBe(33);
  });
});

describe("createRepaintPacer", () => {
  test("starts at the floor", () => {
    expect(createRepaintPacer().frameMs()).toBe(33);
  });
  test("a slow paint stretches the next interval; fast ones bring it back (smoothed)", () => {
    const p = createRepaintPacer();
    p.paintStart(0);
    p.paintEnd(60);
    expect(p.frameMs()).toBe(240);
    p.paintStart(300);
    p.paintEnd(302); // cheap: EMA 31 ms -> 124
    expect(p.frameMs()).toBe(124);
    for (let i = 0; i < 8; i++) {
      p.paintStart(1000 + i * 100);
      p.paintEnd(1001 + i * 100);
    }
    expect(p.frameMs()).toBe(33);
  });
  test("reset (input, scroll, discrete event) is back to normal at once", () => {
    const p = createRepaintPacer();
    p.paintStart(0);
    p.paintEnd(100);
    expect(p.frameMs()).toBe(250);
    p.reset();
    expect(p.frameMs()).toBe(33);
  });
  test("paintEnd without a start is ignored; double start keeps the earliest", () => {
    const p = createRepaintPacer();
    p.paintEnd(500);
    expect(p.frameMs()).toBe(33);
    p.paintStart(0);
    p.paintStart(40);
    p.paintEnd(48);
    expect(p.frameMs()).toBe(192);
  });
});
