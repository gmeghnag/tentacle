/**
 * The phone's one voice (docs/fix/phone-wording.md): facts joined with «·»,
 * failures as «Couldn't <verb> · <why>», ONE offline string, no full stop.
 * Pure and React-free; screens and controllers only import from here.
 */

/** The ONE offline string, wherever the phone says the link is down. */
export const OFFLINE = "Offline · reconnecting…";

const SEP = " · ";

function stripStop(text: string): string {
  return text.trim().replace(/\.$/, "").trim();
}

/** Join the non-empty facts with « · », each without a trailing full stop. */
export function joinFacts(...facts: readonly string[]): string {
  return facts
    .map(stripStop)
    .filter((f) => f !== "")
    .join(SEP);
}

/** «Couldn't <verb> · <why>» (no `why`: «Couldn't <verb>»). */
export function couldnt(verb: string, why?: string): string {
  return joinFacts(`Couldn't ${verb}`, why ?? "");
}

/** «Can't <verb> · <why>» (a fatal banner, a needs-update line). */
export function cant(verb: string, why?: string): string {
  return joinFacts(`Can't ${verb}`, why ?? "");
}
