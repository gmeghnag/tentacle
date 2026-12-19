/**
 * docs/feat/cli-voice.md — the ONE voice of everything the CLI says outside the
 * chat. Pure: no I/O, no `process`. Two layers, so a second renderer (JSON,
 * `feat/cli-voice-json`) never touches a call site:
 *
 * - `msg.*` builds a {@link Message} — data, with a `level` and a STABLE `code`;
 * - a {@link Voice} renders data to text; the call site writes what it returns.
 *
 * Text (D2): `Error · <what>` / `  ⎿ <why> (<errno>)` / dim `usage: …` / dim
 * `<next>`; `Warning · …` likewise; info, progress and a command are a dim
 * line. Colour only when the caller's stream takes it (`colour`): the WORD
 * carries the kind, the hue only reinforces it. Every field is cleaned of
 * C0/C1 controls (D5), so no field can inject an escape or forge a line.
 */

import { splitError } from "@tentacle/core";
import type { EXIT, ExitCode } from "./exit-code.ts";

/** Every message's stable code,`<area>.<snake_case>`. Closed: a typo is a type error. */
export const SAY_CODES = [
  "usage.invalid",
  "detach.daemon",
  "detach.workload",
  "run.kept",
  "session.not_saved",
  "local.worker_failed",
  "mcp.connect_failed",
  "resume.invalid_id",
  "resume.not_found",
  "resume.failed",
  "resume.unreadable",
  "resume.other_project",
  "resume.skipped",
  "resume.none_saved",
  "resume.short_ref",
  "resume.ambiguous",
  "resume.no_match",
  "resume.resuming",
  "resume.hosted",
  "resume.no_picker",
  "resume.picker_failed",
  "session.saving",
  "resume.hosted_failed",
  "attach.peer_error",
  "attach.tls_unverified",
  "attach.way_back",
  "attach.queued",
  "config.read_failed",
  "attach.key_store",
  "pair.compare",
  "launch.path_failed",
  "attach.failed",
  "attach.refused",
  "attach.ambiguous",
  "attach.elsewhere",
  "attach.closing",
  "pair.paste",
  "pair.failed",
  "pair.forget_failed",
  "config.load_failed",
  "config.profile_failed",
  "config.diagnostic",
  "usage.model_alias",
  "usage.network_kubernetes",
  "usage.image_missing",
  "model.unknown",
  "daemon.start_failed",
  "run.mount_refused",
  "run.mount",
  "run.not_confirmed",
  "run.not_recorded",
  "remote.phase",
  "remote.on_daemon",
  "resume.way_back",
  "mcp.tool_name",
  "output.unknown_format",
  "cli.text",
  "config.unknown_key",
  "explain.not_found",
  "config.bad_key",
  "config.secret_on_argv",
  "config.unreadable",
  "config.not_a_file",
  "config.write_failed",
  "config.plan_refused",
  "config.no_stdin",
  "config.needs_object",
  "config.bad_value",
  "config.not_set",
  "confirm.needs_yes",
  "confirm.declined",
  "config.changed_meanwhile",
  "config.world_readable",
  "config.no_file",
  "config.no_settings",
  "config.no_profile",
  "config.not_object",
  "config.ignored_key",
  "config.migrate_refused",
  "rm.not_found",
  "rm.ambiguous",
  "rm.unreachable",
  "rm.in_use",
  "rm.stop_failed",
  "rm.index_not_dropped",
  "rm.failed",
  "rm.not_kept",
  "devices.registry_unreadable",
  "devices.not_found",
  "devices.ambiguous",
  "devices.write_failed",
  "devices.disconnect_failed",
  "pair.refused",
  "pair.identity_unreadable",
  "pair.name_ignored",
  "pair.bad_address",
  "pair.window_failed",
  "pair.offline",
  "pair.expired",
  "pair.no_terminal",
  "pair.daemon_not_told",
  "update.source_build",
  "update.not_writable",
  "update.failed",
  "update.helper_skipped",
  "update.helper_replaced",
  "voice.helper_missing",
  "desktop.helper_missing",
  "desktop.setup_unconfirmed",
  "package.bad_source",
  "package.git_failed",
  "package.invalid",
  "package.installed",
  "package.disabled",
  "package.failed",
  "package.not_found",
  "package.not_git",
  "package.now_invalid",
  "package.none",
  "hooks.none",
  "hooks.not_found",
  "logs.bad_id",
  "logs.no_session",
  "logs.run_refused",
  "logs.needs_id",
  "logs.file_only",
  "logs.file",
  "logs.older_segments",
  "logs.segment",
  "logs.following",
  "logs.turn_running",
  "logs.unreachable",
  "logs.refused",
  "logs.no_engine",
  "logs.unsupported_update",
  "logs.daemon_newer",
  "logs.closed",
  "logs.overflow",
  "logs.evicted",
  "daemon.log",
  "relay.log",
  "pod.log",
  "daemon.local_session",
  "daemon.no_session",
  "run.phase",
  "run.daemon_stopped",
  "run.stays_up",
  "attach.moved",
  "run.failed",
  "attach.not_listed",
  "engine.setup_failed",
  "run.detach_failed",
  "run.relay_slow",
  "attach.waiting",
  "attach.session_ended",
  "run.not_removed",
  "run.removed",
  "daemon.stop_failed",
  "daemon.none",
  "attach.deprecated",
  "turn.failed",
  "run.usage",
  "logs.no_usage",
] as const;
export type SayCode = (typeof SAY_CODES)[number];

/** The exit code an error message goes with (never 0: that is not an error). */
export type ErrorExit = Exclude<ExitCode, 0>;

/** The fields every error carries; `ErrorParts` adds the exit (a usage synopsis pins it to 2). */
interface ErrorBase {
  /** What did not happen: `Couldn't <verb> <what>`, or the usage problem. */
  readonly what: string;
  /** Why, human; may be several lines. */
  readonly why?: string;
  /** The system error code (`EEXIST`), shown in parentheses after `why`. */
  readonly errno?: string;
  /** The ONE command that moves the reader on. */
  readonly next?: string;
}

/** A usage error (it prints the synopsis) is exit 2, forever (docs/fix/exit-codes.md O8). */
export type ErrorParts =
  | (ErrorBase & {
      /** The command's usage synopsis (a usage error). */
      readonly usage: string;
      readonly exit: typeof EXIT.usage;
    })
  | (ErrorBase & { readonly usage?: undefined; readonly exit: ErrorExit });

export interface WarningParts {
  readonly what: string;
  readonly why?: string;
  readonly errno?: string;
  readonly next?: string;
}

export type LogFields = Readonly<Record<string, string | number>>;

export type Message =
  | ({ readonly level: "error"; readonly code: SayCode } & ErrorParts)
  | ({ readonly level: "warning"; readonly code: SayCode } & WarningParts)
  | { readonly level: "info"; readonly code: SayCode; readonly text: string }
  | { readonly level: "command"; readonly code: SayCode; readonly command: string }
  | { readonly level: "progress"; readonly code: SayCode; readonly text: string }
  | {
      readonly level: "log";
      readonly code: SayCode;
      readonly event: string;
      readonly fields: LogFields;
      readonly at: Date;
    };

/** Builders: data, for the pure modules that hand messages to their caller. */
export const msg = {
  error: (code: SayCode, parts: ErrorParts): Message => ({ level: "error", code, ...parts }),
  warning: (code: SayCode, parts: WarningParts): Message => ({ level: "warning", code, ...parts }),
  info: (code: SayCode, text: string): Message => ({ level: "info", code, text }),
  command: (code: SayCode, command: string): Message => ({ level: "command", code, command }),
  progress: (code: SayCode, text: string): Message => ({ level: "progress", code, text }),
  log: (code: SayCode, event: string, fields: LogFields, at: Date): Message => ({
    level: "log",
    code,
    event,
    fields,
    at,
  }),
};

export interface Voice {
  render(m: Message | readonly Message[]): string;
  error(code: SayCode, parts: ErrorParts): string;
  warning(code: SayCode, parts: WarningParts): string;
  info(code: SayCode, text: string): string;
  command(code: SayCode, command: string): string;
  progress(code: SayCode, text: string): string;
  log(code: SayCode, event: string, fields: LogFields, at: Date): string;
}

// C0 and C1 controls, DEL included; `\n` and `\t` are handled before.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point (D5)
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;

/** A one-line field: controls gone, a newline (or tab) is a space. */
function field(text: string): string {
  return text.replace(/[\r\n\t]+/g, (run) => (/[\n\t]/.test(run) ? " " : "")).replace(CONTROLS, "");
}

/** The lines of a multi-line field: controls gone, blank lines dropped. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\t/g, " ").replace(CONTROLS, "").trim())
    .filter((line) => line !== "");
}

/** OD2: a log value in JSON quotes when empty or holding a space, `=` or `"`, so a line splits on spaces. */
function logValue(value: string | number): string {
  const shown = field(String(value));
  return shown === "" || /[\s="]/.test(shown) ? JSON.stringify(shown) : shown;
}

function two(n: number): string {
  return String(n).padStart(2, "0");
}

/** The machine-readable object of a message (docs/feat/cli-voice-json.md D2); keys in this order. */
export function toJson(m: Message): Record<string, unknown> {
  const joined = (text: string | undefined): string | null => {
    const shown = lines(text ?? "");
    return shown.length === 0 ? null : shown.join("\n");
  };
  const one = (text: string | undefined): string | null => {
    const shown = field(text ?? "");
    return shown === "" ? null : shown;
  };
  switch (m.level) {
    case "error":
    case "warning": {
      const errno = m.errno === undefined ? "" : field(m.errno);
      return {
        level: m.level,
        code: m.code,
        what: field(m.what),
        why: joined(m.why),
        ...(errno === "" ? {} : { errno }),
        next: one(m.next),
        exit: m.level === "error" ? m.exit : null,
      };
    }
    case "info":
    case "progress":
      return {
        level: m.level,
        code: m.code,
        what: field(m.text),
        why: null,
        next: null,
        exit: null,
      };
    case "command":
      return {
        level: m.level,
        code: m.code,
        what: null,
        why: null,
        next: one(m.command),
        exit: null,
      };
    case "log": {
      const fields: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(m.fields)) {
        fields[field(k)] = typeof v === "number" ? v : field(v);
      }
      return {
        level: m.level,
        code: m.code,
        what: field(m.event),
        why: null,
        next: null,
        exit: null,
        at: m.at.toISOString(),
        fields,
      };
    }
  }
}

/** A Voice that renders text (or, `format: "json"`, one JSON object per message). */
export function createVoice(opts: { colour: boolean; format?: "text" | "json" }): Voice {
  const { colour } = opts;
  const json = opts.format === "json";
  const dim = (text: string): string => (colour ? `\x1b[2m${text}\x1b[22m` : text);
  const word = (text: string, hue: 31 | 33): string =>
    colour ? `\x1b[1;${hue}m${text}\x1b[22;39m` : text;

  const why = (text: string | undefined, errno: string | undefined): string => {
    const shown = lines(text ?? "");
    const code = errno === undefined ? "" : field(errno);
    if (code !== "") {
      if (shown.length === 0) shown.push(`(${code})`);
      else shown[shown.length - 1] = `${shown[shown.length - 1]} (${code})`;
    }
    return shown.map((line, i) => `${i === 0 ? "  ⎿ " : "    "}${line}\n`).join("");
  };
  const dimLine = (text: string | undefined, prefix = ""): string => {
    const shown = field(text ?? "");
    return shown === "" ? "" : `${dim(`${prefix}${shown}`)}\n`;
  };

  const render = (m: Message): string => {
    if (json) return `${JSON.stringify(toJson(m))}\n`;
    switch (m.level) {
      case "error":
        return `${word("Error", 31)} · ${field(m.what)}\n${why(m.why, m.errno)}${dimLine(m.usage, "usage: ")}${dimLine(m.next)}`;
      case "warning":
        return `${word("Warning", 33)} · ${field(m.what)}\n${why(m.why, m.errno)}${dimLine(m.next)}`;
      case "info":
      case "progress":
        return `${dim(field(m.text))}\n`;
      case "command":
        return `${dim(field(m.command))}\n`;
      case "log": {
        const at = `${two(m.at.getHours())}:${two(m.at.getMinutes())}:${two(m.at.getSeconds())}`;
        const pairs = Object.entries(m.fields).map(([k, v]) => ` ${field(k)}=${logValue(v)}`);
        return `${at} ${field(m.event)}${pairs.join("")}\n`;
      }
    }
  };

  return {
    render: (m) =>
      Array.isArray(m) ? (m as readonly Message[]).map(render).join("") : render(m as Message),
    error: (code, parts) => render(msg.error(code, parts)),
    warning: (code, parts) => render(msg.warning(code, parts)),
    info: (code, text) => render(msg.info(code, text)),
    command: (code, command) => render(msg.command(code, command)),
    progress: (code, text) => render(msg.progress(code, text)),
    log: (code, event, fields, at) => render(msg.log(code, event, fields, at)),
  };
}

/**
 * A multi-line refusal written elsewhere (a list of candidates under a sentence):
 * its first line is the `what` (a closing `:` dropped), the rest the `why`.
 */
export function splitWhat(text: string): { what: string; why?: string } {
  const [first = "", ...rest] = text.split("\n");
  return rest.length === 0
    ? { what: first }
    : { what: first.replace(/:$/, ""), why: rest.join("\n") };
}

/**
 * A diagnostic line that names its subject in the sentence (D6): kept, capital
 * first, when it already says it (`skipped skill at …`), else `Skills · <line>`.
 */
export function withSubject(subject: string, line: string): string {
  const word = subject.toLowerCase().replace(/s$/, "");
  if (!line.toLowerCase().includes(word)) return `${subject} · ${line}`;
  // A first word that is a key path (`subagents.types.x:`) keeps its case.
  return /^[a-z]+\s/.test(line) ? `${line.charAt(0).toUpperCase()}${line.slice(1)}` : line;
}

/**
 * D3: the `why` of a thrown value, with a system error's code split out — so
 * `EEXIST: file already exists, mkdir '…'` reads `file already exists, mkdir
 * '…' (EEXIST)`.
 */
export function whyOf(error: unknown): { why: string; errno?: string } {
  return splitError(error);
}
