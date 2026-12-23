/**
 * The decision guard's words in the TUI (docs/feat/decision-guard.md D10), pure:
 * the one reason line an ask the guard held for the person carries, and the
 * status bar's mode words. No ◆ glyph, no ✗ (owner answers, 2026-12-23).
 */
import { type AutoAcceptMode, GUARD_UNAVAILABLE } from "@tentacle/core";

/** «Guardrail: <reason>», one row of `columns` (the dialog's indent included), or null. */
export function guardNoteLine(reason: string | null | undefined, columns: number): string | null {
  if (reason === null || reason === undefined || reason === "") return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal must never receive one
  const line = `Guardrail: ${reason.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")}`;
  const room = Math.max(8, columns - 2);
  return line.length > room ? `${line.slice(0, room - 1)}…` : line;
}

/** Why a `guarded` session's guard cannot run here (the status bar's suffix), if it cannot. */
export type GuardAvailability = "ok" | "unavailable" | "foreign";

/** The status bar's auto-accept words for a mode (the `⏵⏵` glyph is the bar's own). */
export function autoAcceptWords(mode: AutoAcceptMode, guard: GuardAvailability): string {
  if (mode === "off") return "";
  if (mode === "on") return "auto-accept on";
  if (guard === "ok") return "auto-accept guarded";
  return `auto-accept guarded · ${GUARD_UNAVAILABLE}${guard === "foreign" ? " (config not your own)" : ""}`;
}

/**
 * What the status bar says of a `guarded` session's guard (D3, D10): the
 * laptop's own guard when it has one, else the host's (`connect`: the `serve`
 * guards), else unavailable — and why, when the person's config is not theirs.
 * `undefined` when the mode is not `guarded`.
 */
export function guardedState(
  mode: AutoAcceptMode,
  laptop: GuardAvailability | undefined,
  hostGuards: boolean,
): GuardAvailability | undefined {
  if (mode !== "guarded") return undefined;
  if (laptop === "ok" || hostGuards) return "ok";
  return laptop === "foreign" ? "foreign" : "unavailable";
}
