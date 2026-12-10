/**
 * docs/feat/web-v2-rail.md D4: the keyframes ARE the phone curves.
 * Mutation: perturb one point of STEP_BLINK_CURVE / breatheCurve -> red.
 */
import { describe, expect, test } from "bun:test";
import { STEP_BLINK_CURVE, STEP_BLINK_LOOP_MS } from "../../mobile/src/step-blink.ts";
import {
  BREATHE_MS,
  DOT_ORDER,
  SHIMMER_MS,
  breatheCurve,
  shimmerSweep,
} from "../../mobile/src/thinking-motion.ts";
import { keyframes, motionCss, phaseDelay, shimmerPlan } from "../src/motion-css.ts";

const css = motionCss();

describe("motionCss", () => {
  test("every breathe dot and the blink are the phone curves, stop by stop", () => {
    DOT_ORDER.forEach((_, i) => {
      const c = breatheCurve(i);
      expect(css).toContain(keyframes(`wv-breathe-${i}`, c));
      for (let k = 0; k < c.inputRange.length; k += 1) {
        const at = Math.round((c.inputRange[k] ?? 0) * 1e4) / 100;
        const v = Math.round((c.outputRange[k] ?? 0) * 1e4) / 1e4;
        expect(css).toContain(`${at}%{opacity:${v}}`);
      }
    });
    expect(css).toContain(
      "@keyframes wv-blink{0%{opacity:1}49.9%{opacity:1}50%{opacity:0}100%{opacity:0}}",
    );
    expect(keyframes("wv-blink", STEP_BLINK_CURVE)).toContain("wv-blink");
  });

  test("durations are the phone's constants", () => {
    expect(css).toContain(`animation:wv-blink ${STEP_BLINK_LOOP_MS}ms`);
    expect(css).toContain(`animation:wv-shimmer ${SHIMMER_MS}ms`);
    for (let i = 0; i < DOT_ORDER.length; i += 1) {
      expect(css).toContain(`animation:wv-breathe-${i} ${BREATHE_MS}ms`);
    }
  });

  test("the shimmer band runs from off the left edge to off the right one", () => {
    const s = shimmerSweep(100);
    const p = shimmerPlan();
    expect(p.band).toBe(s.band);
    expect(p.fromPos).toBeLessThan(0);
    expect(p.toPos).toBeGreaterThan(100);
  });
});

describe("phaseDelay", () => {
  test("is -(now % loop) and equal for every dot sampled at one now", () => {
    expect(phaseDelay(12345, STEP_BLINK_LOOP_MS)).toBe(-(12345 % STEP_BLINK_LOOP_MS));
    expect(phaseDelay(12345, STEP_BLINK_LOOP_MS)).toBe(phaseDelay(12345, STEP_BLINK_LOOP_MS));
    expect(phaseDelay(2000, 1000)).toBe(0);
  });
});
