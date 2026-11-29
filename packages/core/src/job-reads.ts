import { wakeTimeText } from "./scheduled-fire.ts";
import { displayLine, shellCommand, shellIntent } from "./shell-intent.ts";

/**
 * How a transcript shows the calls that READ a background job (docs/feat/
 * job-rows-s2.md): named by the job's INTENT (never its `bg-N` / `sa-N`
 * handle), consecutive reads folded into one. Pure, on a minimal structural row,
 * so either client can project from this ONE module.
 *
 * Everything read here (labels, states, result texts) is model- or pod-supplied:
 * display only, never an input to a permission, allowlist or laptop effect.
 */

/** A transcript's tool call, as much of it as the projection reads. */
export interface JobReadRow {
  readonly id: string;
  readonly name: string;
  readonly args: string;
  readonly status: string;
  readonly resultText?: string;
}

export type JobKind = "job" | "agent";

/** What a client learnt about one job from the wire (`JobRow`, a sub-agent row, an exit). */
export interface JobMetaRow {
  readonly id: string;
  readonly description?: string;
  readonly command?: string;
  readonly startedAt?: number;
}

export interface JobMetaEntry extends Omit<JobMetaRow, "id"> {
  readonly kind: JobKind;
}

/** By job id (`bg-N` and `sa-N` never collide). */
export type JobLedger = ReadonlyMap<string, JobMetaEntry>;

export type JobReadVerb = "Read output" | "Status";

export interface JobTarget {
  readonly verb: JobReadVerb | "control";
  readonly kind: JobKind;
  /** Absent: an `agent_control status` of every child. */
  readonly id?: string;
}

/** One folded read's output; `source` is its index in the projected input. */
export interface JobReadBody {
  readonly source: number;
  readonly text: string;
}

export type JobRowView =
  | {
      readonly kind: "read";
      readonly verb: JobReadVerb;
      /** `""`: nothing is known (the row shows the bare verb). */
      readonly label: string;
      /** The last state read; `""` when unknown. */
      readonly state: string;
      readonly count: number;
      readonly bodies: readonly JobReadBody[];
    }
  | { readonly kind: "control"; readonly subtitle: string };

/**
 * One transcript item: a tool call, something that SEPARATES two reads, or
 * something that does not (an assistant item with no text).
 */
export type JobReadInput = JobReadRow | "gap" | "transparent";

const META_FIELDS = ["description", "command", "startedAt"] as const;

/**
 * `prev` with `rows` merged by id, field-wise: a later defined value wins, an
 * absent one erases nothing, no id is ever dropped. `prev` ITSELF when nothing
 * changed (its identity is a memo key).
 */
export function ledgerWith(prev: JobLedger, kind: JobKind, rows: readonly JobMetaRow[]): JobLedger {
  let next: Map<string, JobMetaEntry> | undefined;
  for (const row of rows) {
    const old = (next ?? prev).get(row.id);
    const news = META_FIELDS.filter(
      (f) => row[f] !== undefined && row[f] !== "" && row[f] !== old?.[f],
    );
    if (news.length === 0) {
      continue;
    }
    next ??= new Map(prev);
    next.set(row.id, {
      ...old,
      ...Object.fromEntries(news.map((f) => [f, row[f]])),
      kind,
    });
  }
  return next ?? prev;
}

function argsOf(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// The two tools' own result texts (`tools/src/builtins.ts`, `tools/src/task.ts`),
// pinned by `tools/test/job-reads-contract.test.ts`.
const SHELL_LAUNCH = /^started background job ([\w-]{1,64})(?: \(pid \d+\))?: /;
const AGENT_LAUNCH = /^(?:started|moved to) (?:in )?background as ([\w-]{1,64}): /;

/** The job a call LAUNCHED, read from its result; `null` for any other call. */
export function launchedId(row: JobReadRow): { kind: JobKind; id: string } | null {
  const pattern =
    row.name === "shell" ? SHELL_LAUNCH : row.name === "agent_task" ? AGENT_LAUNCH : null;
  const id = pattern?.exec(row.resultText ?? "")?.[1];
  return id === undefined ? null : { kind: row.name === "shell" ? "job" : "agent", id };
}

/** The job a call reads or controls; `null` for any other call. */
export function readTarget(row: JobReadRow): JobTarget | null {
  const target = (verb: JobTarget["verb"], kind: JobKind, id: unknown): JobTarget => ({
    verb,
    kind,
    ...(typeof id === "string" && id !== "" ? { id } : {}),
  });
  switch (row.name) {
    case "shell_output":
      return target("Read output", "job", argsOf(row.args).job_id);
    case "shell_kill":
      return target("control", "job", argsOf(row.args).job_id);
    case "agent_status":
      return target("Status", "agent", argsOf(row.args).agent_id);
    case "agent_kill":
    case "agent_message":
      return target("control", "agent", argsOf(row.args).agent_id);
    case "agent_control": {
      const { action, agent_id } = argsOf(row.args);
      if (action === "status") return target("Status", "agent", agent_id);
      return action === "kill" || action === "message"
        ? target("control", "agent", agent_id)
        : null;
    }
    default:
      return null;
  }
}

/** A job's status word + exit code as the rows write it: `exited (code 0)`. */
export function exitStateText(status: string, exitCode: number | null): string {
  const word = displayLine(status, 32) ?? "";
  return exitCode === null ? word : `${word} (code ${exitCode})`;
}

/** `exited (exit=0)` (the tool's wording) → `exited (code 0)`. */
function statusWord(text: string): string {
  const match = /^(.*) \(exit=(-?\d+)\)$/.exec(text);
  return match ? exitStateText(match[1] ?? "", Number(match[2])) : (displayLine(text, 32) ?? "");
}

function firstLine(text: string): string {
  const end = text.indexOf("\n");
  return end < 0 ? text : text.slice(0, end);
}

/** The `[a · b · c]` fields of a `shell_output` result's first line. */
function bracket(text: string): string[] | null {
  const match = /^\[(.*)\]$/.exec(firstLine(text));
  return match ? (match[1] ?? "").split(" · ") : null;
}

/** The state word a settled read reported; `""` when it says none (never a guess). */
export function readState(row: JobReadRow): string {
  const target = readTarget(row);
  const text = row.resultText;
  if (target === null || target.verb === "control" || text === undefined) {
    return row.status === "error" ? "error" : "";
  }
  const { id } = target;
  if (target.verb === "Status") {
    if (row.status === "error") {
      return text.startsWith("no such background sub-agent") ? "not found" : "error";
    }
    if (id === undefined) return "";
    // A live answer opens with a count line: the child's facts line follows it.
    const facts = text.split("\n").find((l) => l.startsWith(`${id} · `));
    if (facts !== undefined) {
      return / · running \d[^·]* · \S+ tools? · /.test(facts) ? "running" : "";
    }
    const line = firstLine(text);
    if (!line.startsWith(`${id} ended (`)) return "";
    const reason = /^[^(]*\(([^)]*)\)/.exec(line)?.[1] ?? "";
    return reason === "error" ? "failed" : `ended (${displayLine(reason, 32) ?? ""})`;
  }
  if (row.status === "error") return "error";
  const fields = bracket(text);
  return fields !== null && fields[0] === id ? statusWord(fields[1] ?? "") : "";
}

/**
 * A read's output with the id removed from its STRUCTURED head: a
 * `shell_output`'s `[<id> · …]` first line, or (`status`) a child's `<id> · …`
 * facts line and an ended child's leading `<id> ended (…)`. `id` absent: every
 * child's facts line. A job's own output is never searched.
 */
export function stripReadHead(text: string, verb: JobReadVerb, id: string | undefined): string {
  if (verb === "Read output") {
    const fields = bracket(text);
    if (fields === null || fields[0] !== id) return text;
    const [, status, ...notes] = fields;
    const head = [statusWord(status ?? ""), ...notes].join(" · ");
    return `[${head}]${text.slice(firstLine(text).length)}`;
  }
  const facts = /^sa-\d+ · (?=.* · running \d)/;
  const lines = text.split("\n").map((line) => {
    if (id === undefined) return line.replace(facts, "");
    return line.startsWith(`${id} · `) ? line.slice(id.length + 3) : line;
  });
  const out = lines.join("\n");
  return id !== undefined && out.startsWith(`${id} ended (`) ? out.slice(id.length + 1) : out;
}

/** A command as a label: its first line, cleaned and cut. */
function commandLabel(command: string | undefined): string {
  return displayLine(firstLine((command ?? "").trim())) ?? "";
}

/** A job's label from its own metadata (an exit notice): intent, else the command. */
export function jobLabel(job: {
  readonly description?: string;
  readonly command?: string;
}): string {
  return displayLine(job.description ?? "") ?? commandLabel(job.command);
}

interface Launch {
  readonly intent: string | null;
  readonly command: string;
}

function launchOf(row: JobReadRow, kind: JobKind): Launch {
  if (kind === "job") {
    return { intent: shellIntent(row.args), command: shellCommand(row.args) };
  }
  const description = argsOf(row.args).description;
  return {
    intent: typeof description === "string" ? displayLine(description) : null,
    command: "",
  };
}

/** D3: the ledger, then the launch row, then a command; else `""` — never the id. */
function resolveLabel(entry: JobMetaEntry | undefined, launch: Launch | undefined): string {
  return (
    displayLine(entry?.description ?? "") ??
    launch?.intent ??
    commandLabel(entry?.command ?? launch?.command)
  );
}

interface Found {
  readonly index: number;
  readonly row: JobReadRow;
  readonly target: JobTarget;
  readonly label: string;
}

/**
 * The projection, aligned to `rows`: `null` for a row that is not about a job,
 * `"folded"` for a read a LATER one draws, else what the row shows. A read folds
 * into the next one iff both read the same target and only `"transparent"` items
 * lie between them (D4); the group is drawn at the last read (D5).
 */
export function jobReadViews(
  rows: readonly JobReadInput[],
  ledger: JobLedger,
): (JobRowView | "folded" | null)[] {
  const out: (JobRowView | "folded" | null)[] = rows.map(() => null);
  // One forward pass: a read always follows the launch it names.
  const launches = new Map<string, Launch>();
  const found: Found[] = [];
  const groups: Found[][] = [];
  let open = null as { key: string; reads: Found[] } | null;
  for (const [index, row] of rows.entries()) {
    if (row === "transparent") continue;
    const target = row === "gap" ? null : readTarget(row);
    if (row === "gap" || target === null) {
      open = null;
      if (row !== "gap") {
        const launched = launchedId(row);
        if (launched) launches.set(launched.id, launchOf(row, launched.kind));
      }
      continue;
    }
    const entry = target.id === undefined ? undefined : ledger.get(target.id);
    const label = resolveLabel(
      entry?.kind === target.kind ? entry : undefined,
      target.id === undefined ? undefined : launches.get(target.id),
    );
    const hit: Found = { index, row, target, label };
    found.push(hit);
    if (target.verb === "control") {
      open = null;
      continue;
    }
    const key = `${target.verb}|${target.id ?? ""}`;
    if (open?.key === key) {
      open.reads.push(hit);
    } else {
      open = { key, reads: [hit] };
      groups.push(open.reads);
    }
  }

  const named = disambiguator(found, ledger);
  for (const hit of found) {
    if (hit.target.verb !== "control") continue;
    const label = named(hit);
    const action = hit.row.name === "agent_control" ? String(argsOf(hit.row.args).action) : "";
    out[hit.index] = { kind: "control", subtitle: [action, label].filter(Boolean).join(" ") };
  }
  for (const reads of groups) {
    const last = reads.at(-1);
    if (last === undefined || last.target.verb === "control") continue;
    let state = "";
    const bodies: JobReadBody[] = [];
    for (const read of reads) {
      out[read.index] = "folded";
      const pending = read.row.status === "running" || read.row.status === "queued";
      if (!pending) state = readState(read.row);
      if (read.row.resultText !== undefined) {
        bodies.push({
          source: read.index,
          text: stripReadHead(read.row.resultText, last.target.verb, read.target.id),
        });
      }
    }
    out[last.index] = {
      kind: "read",
      verb: last.target.verb,
      label: named(last),
      state,
      count: reads.length,
      bodies,
    };
  }
  return out;
}

/**
 * D10: two different targets of one kind with the same label each get their
 * start time (`HH:MM`), when it is known.
 */
function disambiguator(found: readonly Found[], ledger: JobLedger): (hit: Found) => string {
  const owners = new Map<string, Set<string>>();
  const key = (hit: Found) => `${hit.target.kind}|${hit.label}`;
  for (const hit of found) {
    if (hit.label === "" || hit.target.id === undefined) continue;
    const ids = owners.get(key(hit)) ?? new Set<string>();
    owners.set(key(hit), ids.add(hit.target.id));
  }
  return (hit) => {
    const startedAt =
      hit.target.id === undefined ? undefined : ledger.get(hit.target.id)?.startedAt;
    return (owners.get(key(hit))?.size ?? 0) > 1 && startedAt !== undefined
      ? `${hit.label} · ${wakeTimeText(startedAt, startedAt)}`
      : hit.label;
  };
}
