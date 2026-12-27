/**
 * The composer's model pill (docs/feat/mobile-model-chip.md): what it says, what
 * a tap does, how wide it may grow. Pure and React-free (AGENTS §7);
 * `ui/ModelChip.tsx` only draws it. The dimmed second word is NOT an effort (the
 * wire has none): it is the id's own `:tag`, or nothing.
 */
import { shortModel } from "./session-info.ts";

/** The locked pill's toast, and the words of its accessibility label (one string). */
export const MODEL_LOCKED_TOAST = "Model is set by this session";

export interface ModelName {
  readonly name: string;
  /** The id's `:tag`, dimmed in the pill; absent when there is none. */
  readonly qualifier?: string;
}

/** `x/qwen3:8b` → `qwen3` + `8b`. No date stripping: two dated ids stay distinct. */
export function splitModelName(id: string): ModelName {
  const short = shortModel(id) ?? "";
  const at = short.indexOf(":");
  if (at === -1) {
    return { name: short };
  }
  const qualifier = short.slice(at + 1);
  const name = short.slice(0, at);
  return qualifier === "" ? { name } : { name, qualifier };
}

export interface ModelChipView {
  readonly visible: boolean;
  readonly name: string;
  readonly qualifier?: string;
  /** The model cannot be changed in this session: dimmed, a tap says why. */
  readonly locked: boolean;
  readonly accessibilityLabel: string;
}

export function modelChipView(input: {
  readonly model: string | undefined;
  readonly canSwitch: boolean;
}): ModelChipView {
  const id = input.model ?? "";
  const locked = !input.canSwitch;
  const parts = splitModelName(id);
  return {
    visible: id !== "",
    ...parts,
    locked,
    accessibilityLabel: locked ? `Model ${id}, ${MODEL_LOCKED_TOAST}` : `Model ${id}`,
  };
}

/** The tap's one branch. */
export function chipPress(input: { readonly locked: boolean }): "open-models" | "toast" {
  return input.locked ? "toast" : "open-models";
}

/** Bar padding (12 × 2) + field padding (6 × 2) + border (2). */
const FIELD_CHROME = 38;

/**
 * The widest the pill may be. Compact: 45% of the field, so «+», the pill, the
 * input (≥ 80 pt at 402) and the mic all fit one row. Open: its own line under
 * the input, 60%.
 */
export function modelChipMaxWidth(windowWidth: number, shape: "compact" | "open"): number {
  const field = Math.max(0, windowWidth - FIELD_CHROME);
  return Math.floor(field * (shape === "compact" ? 0.45 : 0.6));
}
