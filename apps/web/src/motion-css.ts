/**
 * The web's keyframes, generated from the phone's own curves
 * (docs/feat/web-v2-rail.md D4) so the motion cannot drift from the app's. Pure:
 * `motionCss()` is rendered once as a `<style>` by `App`.
 */
import { STEP_BLINK_CURVE, STEP_BLINK_LOOP_MS } from "../../mobile/src/step-blink.ts";
import {
  BREATHE_MS,
  type Curve,
  DOT_ORDER,
  SHIMMER_MS,
  breatheCurve,
  shimmerSweep,
} from "../../mobile/src/thinking-motion.ts";

const pct = (x: number): number => Math.round(x * 1e4) / 100;
const num = (x: number): number => Math.round(x * 1e4) / 1e4;

/** `@keyframes name{0%{opacity:1}…}` from a 0..1 curve. */
export function keyframes(name: string, curve: Curve): string {
  const stops = curve.inputRange.map(
    (input, i) => `${pct(input)}%{opacity:${num(curve.outputRange[i] ?? 0)}}`,
  );
  return `@keyframes ${name}{${stops.join("")}}`;
}

/** The shimmer's band as a percentage of the word, and the background-position that places it. */
export function shimmerPlan(): {
  readonly band: number;
  readonly fromPos: number;
  readonly toPos: number;
} {
  const s = shimmerSweep(100);
  // `background-position: p%` puts the image's left edge at p % of (box - image).
  const at = (left: number): number => num((left / (100 - s.band)) * 100);
  return { band: s.band, fromPos: at(s.from), toPos: at(s.to) };
}

/** Every keyframe and the classes that use them, durations from the phone's constants. */
export function motionCss(): string {
  const out: string[] = [];
  DOT_ORDER.forEach((_, i) => {
    out.push(keyframes(`wv-breathe-${i}`, breatheCurve(i)));
    out.push(`.wv-breathe-${i}{animation:wv-breathe-${i} ${BREATHE_MS}ms linear infinite}`);
  });
  out.push(keyframes("wv-blink", STEP_BLINK_CURVE));
  out.push(`.wv-blink{animation:wv-blink ${STEP_BLINK_LOOP_MS}ms linear infinite}`);
  const s = shimmerPlan();
  out.push(
    `@keyframes wv-shimmer{from{background-position:${s.fromPos}% 0,0 0}to{background-position:${s.toPos}% 0,0 0}}`,
  );
  // The bright band sweeps across the word, clipped to its letters (`ThinkingWord` on the phone).
  const base = "linear-gradient(var(--wv-base,var(--fg)),var(--wv-base,var(--fg)))";
  out.push(
    `.wv-shimmer{--shine:var(--c-accent);animation:wv-shimmer ${SHIMMER_MS}ms linear infinite;background-image:${shineGradient()},${base};background-size:${s.band}% 100%,100% 100%;background-repeat:no-repeat;-webkit-background-clip:text;background-clip:text;color:transparent}`,
  );
  return out.join("\n");
}

/** The shimmer gradient's stops, as CSS (bright colour at each stop's opacity). */
export function shineGradient(): string {
  const s = shimmerSweep(100);
  const stops = s.stops.map(
    (st) => `color-mix(in srgb, var(--shine) ${pct(st.opacity)}%, transparent) ${pct(st.offset)}%`,
  );
  return `linear-gradient(90deg,${stops.join(",")})`;
}

/**
 * The negative `animation-delay` that puts an element on the shared clock: every
 * running dot sampled at one `now` blinks in the same phase (the phone's
 * one-clock rule).
 */
export function phaseDelay(now: number, loopMs: number): number {
  const into = ((now % loopMs) + loopMs) % loopMs;
  return into === 0 ? 0 : -into;
}
