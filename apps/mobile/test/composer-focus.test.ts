/**
 * The composer's focus flag with a deferred blur (docs/feat/mobile-composer-pill-open.md):
 * a blur that lands while the model pill is being pressed must not collapse the
 * shape (and unmount the pill) under the finger; it is applied when the press ends.
 */
import { describe, expect, test } from "bun:test";
import {
  type ComposerFocus,
  type ComposerFocusEvent,
  composerFocusInitial,
  composerFocusReduce,
  composerFocused,
  focusShouldAnimate,
} from "../src/composer-focus.ts";

const K = 1;
const run = (events: readonly ComposerFocusEvent[], from = composerFocusInitial(K), key = K) =>
  events.reduce((state, event) => composerFocusReduce(state, event, key), from);

describe("plain focus / blur", () => {
  test("starts unfocused; focus then blur", () => {
    expect(composerFocused(composerFocusInitial(K), K)).toBe(false);
    expect(composerFocused(run(["focus"]), K)).toBe(true);
    expect(composerFocused(run(["focus", "blur"]), K)).toBe(false);
  });
  test("a repeated blur is idempotent", () => {
    expect(run(["focus", "blur", "blur"])).toEqual(run(["focus", "blur"]));
  });
});

describe("a blur during a pill press is deferred", () => {
  test("blur while pressing keeps the shape; pressOut applies it", () => {
    const held = run(["focus", "pressIn", "blur"]);
    expect(composerFocused(held, K)).toBe(true);
    expect(composerFocused(run(["pressOut"], held), K)).toBe(false);
  });
  test("pressOut with no blur leaves the focus alone (cancel by dragging off too)", () => {
    expect(composerFocused(run(["focus", "pressIn", "pressOut"]), K)).toBe(true);
  });
  test("blur(pending) → focus → pressOut stays focused (a refocus cancels the stale blur)", () => {
    expect(composerFocused(run(["focus", "pressIn", "blur", "focus", "pressOut"]), K)).toBe(true);
  });
  test("a press that never reported its end is cleared by focus, and by a later pressOut", () => {
    // The pill unmounted mid-press: the Composer dispatches `pressOut` itself.
    const stuck = run(["focus", "pressIn"]);
    expect(composerFocused(run(["pressOut", "blur"], stuck), K)).toBe(false);
    // Or a new focus resets it: the next blur applies at once.
    expect(composerFocused(run(["focus", "blur"], stuck), K)).toBe(false);
  });
  test("pressOut is idempotent", () => {
    expect(run(["focus", "pressOut", "pressOut"])).toEqual(run(["focus"]));
  });
});

describe("the field's key", () => {
  test("a state of an older key is unfocused and its events reset it (a send remounts the input)", () => {
    const old = run(["focus"]);
    expect(composerFocused(old, 2)).toBe(false);
    const fresh = composerFocusReduce(old, "pressIn", 2);
    expect(fresh.key).toBe(2);
    expect(composerFocused(fresh, 2)).toBe(false);
    expect(composerFocused(composerFocusReduce(old, "focus", 2), 2)).toBe(true);
  });
});

describe("the layout animation fires only when the visible focus changes", () => {
  const step = (state: ComposerFocus, event: ComposerFocusEvent) => {
    const next = composerFocusReduce(state, event, K);
    return { next, animate: focusShouldAnimate(state, next, K) };
  };
  test("focus and a plain blur animate; a held blur does not; the pressOut that applies it does", () => {
    const f = step(composerFocusInitial(K), "focus");
    expect(f.animate).toBe(true);
    const p = step(f.next, "pressIn");
    expect(p.animate).toBe(false);
    const b = step(p.next, "blur");
    expect(b.animate).toBe(false);
    const o = step(b.next, "pressOut");
    expect(o.animate).toBe(true);
    expect(step(f.next, "blur").animate).toBe(true);
  });
});
