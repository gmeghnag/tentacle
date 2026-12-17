/**
 * `tentacle status` and `tentacle <integration> status|remove`: the pure side
 * (docs/feat/tentacle-doctor.md). Facts in, rows / strings / exit codes out; no
 * IO here (`runRemove` takes its effects injected). The gatherers live next to
 * each integration's existing code, so `tentacle status` and `tentacle <x>
 * status` read the SAME facts.
 */
import { DESKTOP_HELPER_PROTOCOL, offerVerdict } from "@tentacle/tools";
import { isYes, padColumns } from "./cli-text.ts";
import type { ProbeReport } from "./desktop-cmd.ts";
import { EXIT } from "./exit-code.ts";
import { type Voice, createVoice } from "./say.ts";

export type Health = "ready" | "missing" | "absent" | "unsupported" | "broken";

export interface StatusRow {
  readonly name: string;
  readonly health: Health;
  readonly state: string;
  readonly next?: string;
}

const row = (name: string, health: Health, state: string, next?: string): StatusRow => ({
  name,
  health,
  state,
  ...(next === undefined ? {} : { next }),
});

const UNSUPPORTED = "not supported on this OS";

/** The installer line per platform (desktop helper). */
export const DESKTOP_INSTALL_UNIX = "curl -fsSL tentacle.so/install | sh";
export const DESKTOP_INSTALL_WIN = "irm https://tentacle.so/install.ps1 | iex";
export const VOICE_INSTALL = "curl -fsSL tentacle.so/install | sh";
export const MIC_PANE =
  "System Settings › Privacy & Security › Microphone → allow your terminal app";

// ---- table / exit rules ------------------------------------------------------

/** `NAME STATE NEXT`, padded. */
export function statusTable(rows: readonly StatusRow[]): string[] {
  return padColumns([
    ["NAME", "STATE", "NEXT"],
    ...rows.map((r) => [r.name, r.state, r.next ?? "-"]),
  ]);
}

/** `tentacle status`: 1 iff something SET UP is broken (missing/absent/off are no failure). */
export function statusExit(rows: readonly StatusRow[]): 0 | 1 {
  return rows.some((r) => r.health === "broken") ? 1 : 0;
}

/** `tentacle <x> status`: 0 iff THIS integration is ready. */
export function rowExit(r: StatusRow): 0 | 1 {
  return r.health === "ready" ? 0 : 1;
}

/** The line every `<x> status` ends with when the row is not ready. */
export function nextLine(r: StatusRow): string | undefined {
  return r.health !== "ready" && r.next !== undefined ? `next: ${r.next}` : undefined;
}

// ---- desktop -----------------------------------------------------------------

export type DesktopFacts =
  | { readonly kind: "unsupported" }
  | { readonly kind: "absent"; readonly platform: string }
  | {
      readonly kind: "probed";
      readonly platform: string;
      readonly report: ProbeReport;
    };

export function desktopRow(f: DesktopFacts): StatusRow {
  const name = "desktop";
  if (f.kind === "unsupported") return row(name, "unsupported", UNSUPPORTED);
  const win = f.platform === "win32";
  const install = win ? DESKTOP_INSTALL_WIN : DESKTOP_INSTALL_UNIX;
  if (f.kind === "absent") return row(name, "absent", "not installed", install);
  const { report } = f;
  if (report.kind === "timeout") {
    return row(name, "broken", "broken: helper did not answer", install);
  }
  if (report.kind === "error") {
    return row(name, "broken", "broken: helper error", install);
  }
  const { probe } = report;
  if (probe.protocol !== DESKTOP_HELPER_PROTOCOL) {
    return row(name, "broken", "broken: version mismatch", install);
  }
  const verdict = offerVerdict({ kind: "probe", probe });
  if (verdict.offered) {
    if (verdict.actions) return row(name, "ready", "ready");
    // fix/desktop-input-monitoring OD3: read-only is NOT «ready». Input Monitoring
    // is the one cause `setup` can fix; any other reason has no setup step.
    if (!win && probe.grants?.inputMonitoring === false) {
      return row(name, "missing", "missing: Input Monitoring", "tentacle desktop setup");
    }
    return row(name, "missing", `missing: ${verdict.actionsReason ?? "kill switch unavailable"}`);
  }
  if (probe.state === "no_permission" && !win) {
    const g = probe.grants;
    const missing =
      g === undefined
        ? ["Screen Recording", "Accessibility"]
        : [
            ...(g.screenRecording ? [] : ["Screen Recording"]),
            ...(g.accessibility ? [] : ["Accessibility"]),
          ];
    const list = missing.length === 0 ? ["permission"] : missing;
    return row(name, "missing", `missing: ${list.join(", ")}`, "tentacle desktop setup");
  }
  if (probe.state === "locked") {
    return row(name, "missing", "missing: unlocked screen", "unlock the screen and run this again");
  }
  if (probe.state === "no_desktop") {
    return row(
      name,
      "missing",
      "missing: desktop session",
      win
        ? "run `tentacle daemon` in a desktop session on the PC itself"
        : "run this in a graphical login session on the Mac itself (not over ssh)",
    );
  }
  return row(name, "broken", `broken: ${verdict.reason}`, install);
}

// ---- voice -------------------------------------------------------------------

export type VoiceMic = "granted" | "denied" | "restricted" | "not_asked" | "unknown";

export interface VoiceStatus {
  readonly recogniser: boolean;
  readonly mic: VoiceMic;
}

/** Parse the helper's own `status` lines (TentacleVoice.swift runStatus); null = unreadable. */
export function parseVoiceStatus(stdout: string): VoiceStatus | null {
  const lines = stdout.split("\n").map((l) => l.trim());
  if (lines.some((l) => l.startsWith("speech recogniser: NOT available"))) {
    return { recogniser: false, mic: "unknown" };
  }
  const mic = lines.find((l) => l.startsWith("microphone: "));
  if (mic === undefined) return null;
  const v = mic.slice("microphone: ".length);
  if (v === "granted") return { recogniser: true, mic: "granted" };
  if (v.startsWith("DENIED")) return { recogniser: true, mic: "denied" };
  if (v.startsWith("restricted")) return { recogniser: true, mic: "restricted" };
  if (v.startsWith("not asked yet")) return { recogniser: true, mic: "not_asked" };
  if (v === "unknown") return { recogniser: true, mic: "unknown" };
  return null;
}

export type VoiceFacts =
  | { readonly kind: "unsupported" }
  | { readonly kind: "absent" }
  | {
      readonly kind: "helper";
      readonly enabled: boolean;
      /** The captured `status` run: `null` = it timed out / could not start. */
      readonly run: { readonly code: number; readonly stdout: string } | null;
    };

export function voiceRow(f: VoiceFacts): StatusRow {
  const name = "voice";
  if (f.kind === "unsupported") return row(name, "unsupported", UNSUPPORTED);
  if (f.kind === "absent") return row(name, "absent", "not installed", VOICE_INSTALL);
  if (!f.enabled) {
    return row(name, "absent", "off", "tentacle config set voice.enabled true");
  }
  const unreadable = row(name, "broken", "broken: voice helper status unreadable", VOICE_INSTALL);
  if (f.run === null) return unreadable;
  const parsed = parseVoiceStatus(f.run.stdout);
  if (parsed === null) return unreadable;
  if (!parsed.recogniser) {
    return row(name, "broken", "broken: no speech recogniser on this Mac");
  }
  if (f.run.code !== 0) return unreadable;
  switch (parsed.mic) {
    case "denied":
    case "restricted":
      return row(name, "missing", "missing: Microphone", MIC_PANE);
    case "not_asked":
      return row(name, "ready", "ready (microphone asked on first Ctrl+R)");
    default:
      return row(name, "ready", "ready");
  }
}

// ---- browser -----------------------------------------------------------------

export type BrowserHostState = "unsupported" | "no_browser" | "absent" | "stale" | "installed";

export interface BrowserFacts {
  readonly host: BrowserHostState;
  readonly linked: boolean;
}

export function browserRow(f: BrowserFacts): StatusRow {
  const name = "browser";
  switch (f.host) {
    case "unsupported":
      return row(name, "unsupported", UNSUPPORTED);
    case "no_browser":
      return row(
        name,
        "absent",
        "not installed (no Chrome found)",
        "start Chrome once, then tentacle browser setup",
      );
    case "absent":
      return row(name, "absent", "not installed", "tentacle browser setup");
    case "stale":
      return row(name, "broken", "broken: stale host manifest", "tentacle browser setup");
    case "installed":
      return f.linked
        ? row(name, "ready", "ready")
        : row(name, "ready", "ready (extension not connected — open Chrome)");
  }
}

// ---- remove ------------------------------------------------------------------

export interface RemovePlan {
  /** What tentacle's own `setup` wrote (only those that exist). */
  readonly paths: readonly string[];
  /** What the person revokes by hand. */
  readonly byHand: readonly string[];
}

export const DESKTOP_BY_HAND_MAC = [
  "revoke by hand: System Settings › Privacy & Security › Screen Recording and › Accessibility → remove `tentacle-desktop`",
];
export const DESKTOP_BY_HAND_WIN = [
  "if you created it, remove the logon task: Unregister-ScheduledTask -TaskName 'tentacle-daemon'",
  "and the Startup-folder shortcut (Win+R → shell:startup)",
];
export const VOICE_BY_HAND = [
  `revoke by hand: Microphone entry of your terminal app (${MIC_PANE.split(" → ")[0]})`,
  "Apple's speech assets are system-managed (tentacle does not remove them)",
  "to turn voice off: tentacle config unset voice.enabled",
];
export const BROWSER_BY_HAND = [
  "remove the tentacle extension by hand in chrome://extensions (and a Chrome Web Store copy)",
  "a running browser host ends at Chrome's next reconnect",
];

export interface RemoveIo {
  readonly out: (t: string) => void;
  readonly err: (t: string) => void;
  /** The voice of the `err` lines. Default: no colour. */
  readonly voice?: Voice;
  /** Delete one path (injected). */
  readonly remove: (path: string) => void;
  readonly yes?: boolean;
  /** No terminal → undefined. */
  readonly ask?: (q: string) => Promise<string>;
}

/**
 * Shared `remove` flow: nothing to delete → say so (no prompt); else list,
 * `--yes` deletes, no terminal refuses (exit 2), else `[y/N]`. Always ends by
 * naming what the person revokes by hand.
 */
export async function runRemove(label: string, plan: RemovePlan, io: RemoveIo): Promise<number> {
  const hand = plan.byHand.map((l) => `${l}\n`).join("");
  if (plan.paths.length === 0) {
    io.out(`${label}: nothing tentacle installed to remove\n${hand}`);
    return 0;
  }
  io.out(`${label}: will remove\n${plan.paths.map((p) => `  ${p}\n`).join("")}`);
  if (io.yes !== true) {
    if (io.ask === undefined) {
      io.err(
        (io.voice ?? createVoice({ colour: false })).error("confirm.needs_yes", {
          what: `Couldn't remove ${label}`,
          why: "`remove` needs a terminal to confirm it (or --yes)",
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    const answer = await io.ask("Remove these? [y/N] ");
    if (!isYes(answer)) {
      io.err("Not removed.\n");
      return EXIT.interrupted;
    }
  }
  for (const p of plan.paths) {
    io.remove(p);
    io.out(`removed ${p}\n`);
  }
  io.out(hand);
  return 0;
}
