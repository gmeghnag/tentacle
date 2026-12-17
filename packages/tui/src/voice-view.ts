/**
 * The voice strip's view-model (docs/feat/voice-dictation.md §5): everything the
 * one-line strip says, computed as DATA so it is unit-testable and the component
 * only draws. Presentation lives here only as far as "which glyphs, how wide";
 * the decisions (is it listening, what is the level, is there a partial) are the
 * reducer's.
 *
 * §6 gotcha respected by the component, not here: a blank row is rendered `" "`.
 */

/**
 * Rows the strip occupies when it is drawn (`App` sizes the viewport). One: the
 * live partial is no longer a second strip row, it is previewed in the input
 * itself, after the cursor (`voiceGhost`, docs/feat/voice-live-transcript.md).
 */
export const VOICE_STRIP_ROWS = 1;

/** The meter's glyph ladder, quiet → loud. */
const BARS = ["", "▁", "▁▃", "▁▃▅", "▁▃▅▇"] as const;

/** The width in cells of `s` as the strip measures it (code points, not bytes). */
function cells(s: string): number {
  return [...s].length;
}

/** Cut `s` to `width` cells, ending in an ellipsis when it had to be cut. */
function clip(s: string, width: number): string {
  if (width <= 0) return "";
  if (cells(s) <= width) return s;
  const kept = [...s].slice(0, Math.max(0, width - 1)).join("");
  return `${kept}…`;
}

/** `mm:ss`, truncated (never rounded up: no `0:01` before a second has passed). */
export function elapsedLabel(audioMs: number): string {
  const total = Math.max(0, Math.floor(audioMs / 1000));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins)}:${String(secs).padStart(2, "0")}`;
}

/**
 * dBFS → the meter's ladder. The thresholds are the ones V0's smoke logs showed
 * for speech (−35…−15 dBFS peaks) over a −74 dBFS ambient floor, so the meter
 * moves across the range a real voice actually occupies.
 */
export function meterFor(dbfs: number | null): string {
  if (dbfs === null) return "";
  if (dbfs < -60) return BARS[0];
  if (dbfs < -45) return BARS[1];
  if (dbfs < -30) return BARS[2];
  if (dbfs < -15) return BARS[3];
  return BARS[4];
}

/** What the strip shows, or null when it draws nothing at all. */
export interface VoiceStripView {
  /** The one status line, already clipped to the terminal width. */
  readonly text: string;
  /** The meter's bars; `""` outside `listening`. */
  readonly meter: string;
  /** The language tag incl. brackets, e.g. `[it]`; `""` when unknown. */
  readonly langTag: string;
}

/**
 * The strip, or `null` when there is nothing to say. Null — not an empty text —
 * because the App must NOT reserve rows for a strip that is not drawn, or every
 * frame while idle would carry two blank lines (AGENTS §6's Ink gotcha).
 */
export function voiceStripView(
  model: {
    readonly phase: "idle" | "starting" | "listening" | "transcribing" | "off";
    readonly audioMs: number;
    readonly dbfs: number | null;
    readonly partial: string;
    readonly lang: string | null;
  },
  { columns }: { readonly columns: number; readonly appName?: string },
): VoiceStripView | null {
  if (model.phase === "idle" || model.phase === "off") return null;

  const meter = model.phase === "listening" ? meterFor(model.dbfs) : "";
  const langTag = model.lang === null ? "" : `[${model.lang}]`;
  const word =
    model.phase === "starting"
      ? "starting"
      : model.phase === "transcribing"
        ? "transcribing"
        : "listening";

  const parts = [`● ${word}`];
  if (model.phase !== "starting") parts.push(elapsedLabel(model.audioMs));
  if (meter !== "") parts.push(meter);
  if (langTag !== "") parts.push(langTag);

  const text = clip(parts.join(" "), columns);
  return { text, meter, langTag };
}

/**
 * The conversation mode's bar (docs/feat/voice-tui-conversation.md, decision 5):
 * the state in WORDS, and what to do about it. `null` while the mode is off (no
 * row reserved). Speaking says how to interrupt on THIS route: by voice on a
 * full-duplex one, with Esc on a half-duplex one.
 */
export function conversationBarView(
  adapter: {
    readonly model: { readonly state: string };
    readonly duplex: "half" | "full" | null;
    readonly dbfs: number | null;
    readonly settings: { readonly bargeIn: boolean };
  },
  { columns }: { readonly columns: number },
): VoiceStripView | null {
  const state = adapter.model.state;
  if (state === "off") return null;
  const meter = state === "listening" || state === "capturing" ? meterFor(adapter.dbfs) : "";
  const interrupt =
    adapter.duplex === "full" && adapter.settings.bargeIn
      ? "speak to interrupt · Esc stops"
      : "Esc stops";
  const words: Record<string, string> = {
    listening: "● voice · listening",
    capturing: "● voice · hearing you",
    transcribing: "● voice · transcribing",
    speaking: `● voice · speaking (${interrupt})`,
    askPending: "● voice · approval pending — answer it with a key",
    paused: "● voice · paused (connection down)",
  };
  const parts = [words[state] ?? `● voice · ${state}`];
  if (meter !== "") parts.push(meter);
  return { text: clip(parts.join(" "), columns), meter, langTag: "" };
}

/**
 * The one LOCAL `/settings` line the voice mode adds (docs/feat/voice-tui-conversation.md,
 * decision 6): shown only while the mode is enabled, never a session setting,
 * never synced. `null` = nothing to say (voice off).
 */
export function voiceSettingsLine(config: {
  readonly enabled: boolean;
  readonly reasoningOff: boolean;
}): { readonly text: string } | null {
  if (!config.enabled) return null;
  return {
    text: `voice: reasoning ${config.reasoningOff ? "off" : "on"} for spoken replies (voice.reasoningOff)`,
  };
}

/**
 * The live partial to preview greyed after the input's cursor, or `""`
 * (docs/feat/voice-live-transcript.md). Shown while the dictation listens AND
 * while its final is computed — the final then replaces it in one frame, so
 * the words never blink out between the stop and the insert. Never shown idle:
 * a preview of a dictation that ended (final, error, cancel) is gone.
 */
export function voiceGhost(model: {
  readonly phase: "idle" | "starting" | "listening" | "transcribing" | "off";
  readonly partial: string;
}): string {
  if (model.phase !== "listening" && model.phase !== "starting" && model.phase !== "transcribing") {
    return "";
  }
  return model.partial;
}
