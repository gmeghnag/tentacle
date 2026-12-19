/**
 * What the Mac helper in this repo REALLY offers, for every rig that fakes it
 * (docs/fix/live-video-encoder.md, review round 2: each rig turned the pause on, and no
 * Mac helper has one, so the owner's Mac never ran what the tests proved).
 *
 * `mac-helper-facts.json` is the one source: `HelperFactsTests.swift` compares it with
 * the helper's own probe and op list, and here it goes through the product's own
 * `offerVerdict`. When the helper learns to pause, that Swift test goes red, and the
 * corrected file moves every default rig with it.
 */
import { type DesktopOffer, DesktopProbeResult, offerVerdict } from "../../src/desktop-wire.ts";
import facts from "./mac-helper-facts.json";

export type MacOffer = Extract<DesktopOffer, { offered: true }>;

/** The ops today's helper knows; it answers any other `bad_request`. */
export const MAC_HELPER_OPS: readonly string[] = facts.ops;

const offerOf = (probe: unknown): MacOffer => {
  const offer = offerVerdict({ kind: "probe", probe: DesktopProbeResult.parse(probe) });
  if (!offer.offered) throw new Error(`the helper is not offered: ${offer.reason}`);
  return offer;
};

/** Today's Mac helper: the DEFAULT of every rig. */
export const macHelper: MacOffer = offerOf(facts.probe);

/** The opt-in: a helper that can pause (feat/desktop-person-pause S5, not built for the Mac). */
export const pausingHelper: MacOffer = offerOf({
  ...facts.probe,
  controls: { ...facts.probe.controls, pause: true, watch: true },
});
