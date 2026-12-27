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

/** Bar padding (12 × 2) + field padding (6 × 2) + border (2) + body padding (2 × 2). */
const ROW_CHROME = 42;
/** `+` 44, mic 44, send slot 36 (hit areas), the «Send now» pill ≈ 96 at font scale 1. */
const PLUS_W = 44;
const MIC_W = 44;
const SLOT_W = 36;
const SEND_NOW_W = 96;
/** The mic's «0:07» caption (`minWidth: 26`). */
const CAPTION_W = 26;
/** The body's column gap. */
const GAP = 4;
/** The pill never gets less than this (the name ellipsizes, the qualifier stays). */
const MIN_PILL = 64;
/** Dense chrome stops growing here (`DENSE_FONT_SCALE`). */
const MAX_FONT_SCALE = 1.4;

export interface ChipBudgetInput {
  readonly windowWidth: number;
  readonly fontScale: number;
  /** The «Send now» pill is on the row. */
  readonly sendNow: boolean;
  /** The mic's timer / «…» caption is on the row. */
  readonly caption: boolean;
  readonly micShown: boolean;
  readonly slotShown: boolean;
}

/**
 * The widest the pill may be on the OPEN row (the only place it is drawn,
 * docs/feat/mobile-composer-pill-open.md): the row's width minus its other
 * occupants and the gaps between them. The row is a wrapping body, so a pill that
 * did not fit would push the mic to a third line; with this cap it shortens
 * («…») instead. The input has its own line above and is never squeezed.
 */
export function modelChipMaxWidth(input: ChipBudgetInput): number {
  const scale = Math.min(Math.max(input.fontScale, 1), MAX_FONT_SCALE);
  // `+`, the pill and the flex spacer are always items.
  let items = 3;
  let used = PLUS_W;
  if (input.sendNow) {
    items += 1;
    used += Math.ceil(SEND_NOW_W * scale);
  }
  if (input.caption) {
    items += 1;
    used += CAPTION_W;
  }
  if (input.micShown) {
    items += 1;
    used += MIC_W;
  }
  if (input.slotShown) {
    items += 1;
    used += SLOT_W;
  }
  const room = input.windowWidth - ROW_CHROME - used - GAP * (items - 1);
  return Math.max(MIN_PILL, Math.floor(room));
}
