import { pairKey } from "../pair-view.ts";
/**
 * The `/pair` layer (docs/feat/remote-access-pair.md S1.4): while a pairing
 * window is open it owns every key except Ctrl+C — which PASSES, so the TUI's own
 * quit (and its confirmation dialog) keeps working.
 *
 * It sits between `ctrlC` and `paste` in `layers.ts`: after Ctrl+C has had its
 * say, and BEFORE a bracketed paste (a paste into a window is not a document —
 * it is swallowed, and splicing a pasted `y` into the question would let a paste
 * answer a pairing).
 *
 * AGENTS §7: the decision is `pair-view.ts`'s (`pairKey`); this file only maps
 * its answer to data effects.
 */
import { type LayerStep, NOTHING, consumed } from "./contract.ts";
import type { KeyLayer } from "./contract.ts";

export const pairLayer: KeyLayer = {
  name: "pair",
  step: (snap): LayerStep => {
    const state = snap.pair();
    if (state === null) {
      return NOTHING;
    }
    switch (pairKey(state, snap.char, snap.key)) {
      case "yes":
        return consumed({ kind: "pairAnswer", yes: true });
      case "no":
        return consumed({ kind: "pairAnswer", yes: false });
      case "cancel":
        return consumed({ kind: "pairCancel" });
      case "copy":
        return consumed({ kind: "pairCopy" });
      case "swallow":
        return consumed();
      case "pass":
        return NOTHING;
    }
  },
};
