/**
 * The live-quality control's view-model (docs/feat/live-video-hd.md): pure, so
 * the labels are tested without a renderer. Meaning is carried by TEXT and a
 * glyph only (never colour alone). The language is the phone's (`chartLang`)
 * and has no default: a caller that forgets it does not compile.
 */
import type { LiveQuality } from "./live-quality-store.ts";

export type LiveQualityLang = "it" | "en";

const NAMES: Record<LiveQualityLang, Record<LiveQuality, string>> = {
  it: { auto: "Automatica", hd: "HD" },
  en: { auto: "Automatic", hd: "HD" },
};
const OPTION_NAMES: Record<LiveQualityLang, Record<LiveQuality, string>> = {
  it: { auto: "Automatica", hd: "Alta definizione" },
  en: { auto: "Automatic", hd: "High definition" },
};
const PREFIX: Record<LiveQualityLang, string> = { it: "Qualità", en: "Quality" };

export interface LiveQualityOption {
  readonly value: LiveQuality;
  /** «✓ Alta definizione» when selected. */
  readonly label: string;
  readonly selected: boolean;
}

export interface LiveQualityControl {
  /** «Qualità:» */
  readonly prefix: string;
  readonly options: readonly LiveQualityOption[];
}

export function liveQualityControl(
  selected: LiveQuality,
  lang: LiveQualityLang,
): LiveQualityControl {
  const option = (value: LiveQuality): LiveQualityOption => ({
    value,
    selected: value === selected,
    label: `${value === selected ? "✓ " : ""}${OPTION_NAMES[lang][value]}`,
  });
  return { prefix: `${PREFIX[lang]}:`, options: [option("auto"), option("hd")] };
}

/**
 * The line under the video: what the phone ACTUALLY got — the quality the Mac
 * applied (`applied`, from the start's result) and the decoded size. Before
 * the answer there is nothing to claim, so no line.
 */
export function liveQualityStatus(
  applied: LiveQuality | null,
  size: { readonly w: number; readonly h: number } | null,
  lang: LiveQualityLang,
): string | null {
  if (applied === null) return null;
  const name = NAMES[lang][applied];
  return size === null ? name : `${name} · ${size.w}×${size.h}`;
}
