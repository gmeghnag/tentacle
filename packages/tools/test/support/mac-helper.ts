/**
 * What the Mac helper in this repo REALLY offers, for every rig that fakes it
 * (docs/fix/live-video-encoder.md, review round 2: each rig turned the pause on, and no
 * Mac helper has one, so the owner's Mac never ran what the tests proved).
 *
 * `mac-helper-facts.json` is the one source: `HelperFactsTests.swift` compares it with
 * the helper's own probe and op list, and here it goes through the product's own
 * `offerVerdict`. When the helper learns something, that Swift test goes red, and the
 * corrected file moves every default rig with it (feat/desktop-whole-pc P1: it learned
 * to pause, so the default now pauses; `stoppingHelper` keeps the helper that cannot).
 */
import { type DesktopOffer, DesktopProbeResult, offerVerdict } from "../../src/desktop-wire.ts";
import facts from "./mac-helper-facts.json";

/**
 * The product's offer, plus `pointer`: a TEST-ONLY helper that counts pointer moves as
 * the person's input (the person-pause pointer gate nobody built; the probe has no such
 * control since `controls.watch` went with browser-asks-simplify S6).
 */
export type MacOffer = Extract<DesktopOffer, { offered: true }> & { readonly pointer?: true };

/** The ops today's helper knows; it answers any other `bad_request`. */
export const MAC_HELPER_OPS: readonly string[] = facts.ops;

const offerOf = (probe: unknown): MacOffer => {
  const offer = offerVerdict({ kind: "probe", probe: DesktopProbeResult.parse(probe) });
  if (!offer.offered) throw new Error(`the helper is not offered: ${offer.reason}`);
  return offer;
};

/** Today's Mac helper: the DEFAULT of every rig. */
export const macHelper: MacOffer = offerOf(facts.probe);

/**
 * A helper that also counts pointer moves (the person-pause pointer gate: not built for
 * the Mac).
 */
export const pausingHelper: MacOffer = {
  ...offerOf({ ...facts.probe, controls: { ...facts.probe.controls, pause: true } }),
  pointer: true,
};

/**
 * A helper that cannot pause: an older Mac helper, or the Windows one (P1 left it as
 * it was). The person's input there is the model giving up, at once.
 */
export const stoppingHelper: MacOffer = offerOf({
  ...facts.probe,
  controls: { hotkey: true, inputTap: true },
});
