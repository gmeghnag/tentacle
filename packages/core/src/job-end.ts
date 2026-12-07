/**
 * How a background job or sub-agent ENDED, as the one line a person reads
 * (docs/fix/job-end-parity.md): live and after a resume, on the Mac and on the
 * phone. The live exit frame and the stored note both reduce to `JobEnd`, and
 * `jobEndNotice` is the ONLY place the words live.
 */
import { jobNaming } from "./job-reads.ts";
import type { ChatMessage, JobEndFacts } from "./model.ts";
import { NOTE_KIND } from "./model.ts";
import { type Notice, info, warning } from "./notice.ts";
import { displayLine } from "./shell-intent.ts";

export type JobEnd = JobEndFacts & { readonly id: string };

/** The cap of a failure's «why», on the frame, the note and the screen. */
export const JOB_END_WHY_MAX = 2000;

/** The bounds of `note.end`'s strings: the writers cut, the wire schema refuses past them. */
const BOUNDS = {
  status: 32,
  stopReason: 64,
  name: 64,
  description: 512,
  command: 1000,
  why: JOB_END_WHY_MAX,
} as const;

function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  // Never end on half a surrogate pair.
  return `${value.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "")}…`;
}

/** The facts as a note may hold them: each string cut to its bound, empty ones left out. */
export function boundJobEnd(facts: JobEndFacts): JobEndFacts {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(BOUNDS) as (keyof typeof BOUNDS)[]) {
    const value = facts[key];
    if (value !== undefined && value !== "") out[key] = cut(value, BOUNDS[key]);
  }
  if (facts.exitCode !== undefined) out.exitCode = facts.exitCode;
  if (facts.lost !== undefined) out.lost = facts.lost;
  return out as JobEndFacts;
}

const FAILURE_HEAD = /^the sub-agent failed(?: after \d+ tool uses?)?: /;
const PARTIAL_SEPARATOR = "\n\nPartial output before the failure:\n";

/**
 * Why a child that THREW failed: its report (`subagentFailureResult`) without
 * the head and without the partial output. `undefined` for any other text.
 */
export function failureWhy(report: string): string | undefined {
  const head = FAILURE_HEAD.exec(report);
  if (head === null) return undefined;
  const rest = report.slice(head[0].length);
  const at = rest.indexOf(PARTIAL_SEPARATOR);
  const message = at < 0 ? rest : rest.slice(0, at);
  return message.trim() === "" ? undefined : cut(message, JOB_END_WHY_MAX);
}

function agentDetail(end: JobEnd): string {
  if (end.lost) return "lost: the session restarted before it finished";
  switch (end.stopReason) {
    case "error":
      return displayLine(end.why ?? "", JOB_END_WHY_MAX) ?? "no error message";
    case "max_iterations":
      return "reached its step limit";
    case "max_token_budget":
      return "reached its token budget";
    default:
      return `stopped early (${displayLine(end.stopReason ?? "", 32) ?? ""})`;
  }
}

/** The line (D11). Every string is cleaned HERE, so both carriers give the same bytes. */
export function jobEndNotice(end: JobEnd): Notice {
  const who = jobNaming(end.name === undefined ? {} : { name: end.name }, end.id).label;
  const what = displayLine(end.description ?? "") ?? displayLine(end.command ?? "") ?? "";
  const joined = (head: string) => (what === "" ? head : `${head} · ${what}`);
  const failed = (why: string) => warning(`${who} failed`, joined(why));
  if (end.lost || end.stopReason !== undefined) {
    if (!end.lost && end.stopReason === "end_turn") return info(joined(`${who} finished`));
    if (!end.lost && end.stopReason === "cancelled") return info(joined(`${who} stopped`));
    return failed(agentDetail(end));
  }
  if (end.status === "killed") return info(joined(`${who} stopped`));
  if (end.exitCode !== undefined && end.exitCode !== 0) return failed(`exit code ${end.exitCode}`);
  return info(joined(`${who} finished`));
}

// The notes older builds wrote (no `end`): the model's prose, read back. Anchored
// on the fixed words after the free text (a command or a description may hold
// newlines, backticks and parentheses).
const SHELL_NOTE =
  /^\[background\] job \S+ \(`([\s\S]*)`\) (\S+?)(?: with exit code (-?\d+))?\. Read its output with shell_output\(\{ job_id: "[^"]*" \}\) if relevant\.$/;
const SUBJECT = String.raw`^\[background\] sub-agent \S+(?: \(name: ([^)\s]+)\))?(?: \(([\s\S]*?)\))?`;
const REPORTED = new RegExp(
  `${SUBJECT} (?:(failed)|finished(?: \\(([^)\\n]*)\\))?)(?: before the session restarted)?:\\n([\\s\\S]*)$`,
);
const UNREPORTED = new RegExp(
  `${SUBJECT} ended(?: \\(([^)\\n]*)\\))? before the session restarted; it left no report\\.$`,
);
const LOST = new RegExp(`${SUBJECT} was lost: the session restarted before it finished\\.`);

interface Parsed {
  readonly facts: JobEndFacts;
  readonly report?: string;
}

function named(name: string | undefined, description: string | undefined): JobEndFacts {
  return { ...(name ? { name } : {}), ...(description ? { description } : {}) };
}

function parseShell(content: string): Parsed | null {
  const m = SHELL_NOTE.exec(content);
  if (m === null) return null;
  const [, command = "", status = "", code] = m;
  return { facts: { command, status, ...(code === undefined ? {} : { exitCode: Number(code) }) } };
}

function parseReport(content: string): Parsed | null {
  const reported = REPORTED.exec(content);
  if (reported !== null) {
    const [, name, description, failed, reason, report = ""] = reported;
    const stopReason = failed ? "error" : reason;
    if (stopReason === undefined) return null;
    const why = stopReason === "error" ? failureWhy(report) : undefined;
    return {
      facts: { ...named(name, description), stopReason, ...(why === undefined ? {} : { why }) },
      report,
    };
  }
  const bare = UNREPORTED.exec(content);
  if (bare === null) return null;
  const [, name, description, stopReason] = bare;
  return stopReason === undefined ? null : { facts: { ...named(name, description), stopReason } };
}

function parseLost(content: string): Parsed | null {
  const m = LOST.exec(content);
  return m === null ? null : { facts: { ...named(m[1], m[2]), lost: true } };
}

/**
 * A stored note of a job's or sub-agent's end, as the notice a frontend draws;
 * `body` is a sub-agent's report. `note.end` when it says enough for the kind,
 * else the legacy `content`. `null`: another kind, or a shape this build cannot
 * read (the caller keeps showing the note's own text: never a dropped row).
 */
export function jobEndOfNote(
  message: Pick<ChatMessage, "content" | "note">,
): { readonly notice: Notice; readonly body?: string } | null {
  const { note, content } = message;
  const id = note?.id;
  if (note === undefined || id === undefined) return null;
  const end = note.end;
  let parsed: Parsed | null;
  let stored: boolean;
  if (note.kind === NOTE_KIND.backgroundExit) {
    parsed = parseShell(content);
    stored = end?.status !== undefined;
  } else if (note.kind === NOTE_KIND.subagentReport) {
    parsed = parseReport(content);
    stored = end?.stopReason !== undefined;
  } else if (note.kind === NOTE_KIND.subagentLost) {
    parsed = parseLost(content);
    stored = end?.lost === true;
  } else {
    return null;
  }
  const facts = stored ? end : parsed?.facts;
  if (facts === undefined) return null;
  let body: string | undefined;
  if (note.kind === NOTE_KIND.subagentReport) {
    const newline = content.indexOf("\n");
    body = parsed?.report ?? (newline < 0 ? undefined : content.slice(newline + 1));
  }
  const notice = jobEndNotice({ ...facts, id });
  return body === undefined || body.trim() === "" ? { notice } : { notice, body: body.trim() };
}
