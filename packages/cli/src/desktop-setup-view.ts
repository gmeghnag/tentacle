/**
 * `tentacle desktop setup` output, as pure functions (no child, no clock, no I/O):
 * the frame of what is still missing, the lines to APPEND when a probe changes it,
 * and the timeout line. Append-only on purpose (docs/fix/desktop-setup-concise.md
 * OD3): no cursor or escape codes, so it is identical piped, in CI and in a TTY.
 */

export interface SetupGrants {
  readonly screenRecording: boolean;
  readonly accessibility: boolean;
  /** Absent = an older helper that does not report it: counts as granted. */
  readonly inputMonitoring?: boolean;
}

/** 3 min, 1.5 s poll (OD5). */
export const SETUP_TIMEOUT_MS = 3 * 60_000;
export const SETUP_POLL_MS = 1_500;

export const SETUP_READY_LINE = "tentacle-desktop: ready — restart `tentacle daemon` to use it";

const SETTINGS_LINE =
  "System Settings is open — switch tentacle-desktop ON (if it is already on, switch it off and on: a rebuilt helper is a new binary)";

const missingNames = (grants: SetupGrants): string[] => [
  ...(grants.screenRecording ? [] : ["Screen Recording"]),
  ...(grants.accessibility ? [] : ["Accessibility"]),
  ...(grants.inputMonitoring === false ? ["Input Monitoring"] : []),
];

/** The waiting frame: a header, one line per missing grant, one Settings line. */
export function setupFrame(grants: SetupGrants): string[] {
  const missing = missingNames(grants);
  if (missing.length === 0) return [SETUP_READY_LINE];
  return [
    `tentacle-desktop: waiting for ${missing.length} grant${missing.length === 1 ? "" : "s"}`,
    ...missing.map((name) => `  ${name}: missing`),
    SETTINGS_LINE,
  ];
}

/**
 * The lines to append now, given the previous observation (`undefined` = first
 * probe) and the new one. Nothing when nothing changed.
 */
export function setupStep(
  prev: SetupGrants | undefined,
  grants: SetupGrants,
  pickerNote: string,
): string[] {
  if (prev === undefined) return setupFrame(grants);
  if (
    prev.screenRecording === grants.screenRecording &&
    prev.accessibility === grants.accessibility &&
    prev.inputMonitoring === grants.inputMonitoring
  )
    return [];
  if (missingNames(grants).length === 0) {
    const im = prev.inputMonitoring === false ? ["  Input Monitoring: granted"] : [];
    return !prev.screenRecording
      ? [...im, pickerNote, SETUP_READY_LINE]
      : [...im, SETUP_READY_LINE];
  }
  const lines: string[] = [];
  if (!prev.screenRecording && grants.screenRecording) {
    // The picker prompt follows a screen-capture grant: only on this observed edge.
    lines.push("  Screen Recording: granted", pickerNote);
  }
  if (!prev.accessibility && grants.accessibility) lines.push("  Accessibility: granted");
  if (prev.inputMonitoring === false && grants.inputMonitoring !== false)
    lines.push("  Input Monitoring: granted");
  return [...lines, ...setupFrame(grants)];
}

export function setupTimeoutLines(grants: SetupGrants, minutes: number): string[] {
  return [
    `tentacle-desktop: timed out after ${minutes} min — still missing: ${missingNames(grants).join(", ")}. Run this command again when ready`,
  ];
}

export const SETUP_INTERRUPTED_LINE = "tentacle-desktop: interrupted";
