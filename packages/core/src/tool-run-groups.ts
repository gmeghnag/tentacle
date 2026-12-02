/**
 * Consecutive tool calls collapse into ONE group row (docs/feat/tool-group.md).
 * The ONE rule both clients project from: what is a run, where it ends, what
 * its summary says. Pure, on a minimal structural input — the TUI and the
 * phone each map their own rows to `GroupInput` and draw the result.
 *
 * Everything counted here (names, statuses) is model-/pod-supplied, display
 * only: never an input to a permission, allowlist or laptop effect.
 */

export type GroupStatus = "queued" | "running" | "ok" | "error" | "denied";

export type GroupInput =
  | {
      readonly id: string;
      readonly name: string;
      readonly status: GroupStatus;
      /** Drawn alone and ends the run (sub-agent, self-drawing block, pending ask). */
      readonly solo: boolean;
    }
  /** Ends a run (text, user, notice, context…). */
  | "gap"
  /** Thinking between calls: does not end a run. */
  | "transparent";

export interface ToolRunGroup {
  /** Indices into the input, at least `minRun` of them (2 unless asked otherwise). */
  readonly members: readonly number[];
  readonly tools: number;
  readonly commands: number;
  readonly errors: number;
  /** The live tail of a running turn. */
  readonly open: boolean;
  /** Index of the step the open row shows. */
  readonly current: number;
  /** Members settled (ok | error | denied). */
  readonly done: number;
}

export const DONE_AFTER_MS = 5000;

/** The shortest run that becomes a group: 2 on the TUI, 1 on the phone (docs/feat/mobile-tool-group-live.md D1). */
const DEFAULT_MIN_RUN = 2;

const isTool = (r: GroupInput): r is Exclude<GroupInput, string> => typeof r !== "string";
const isLive = (s: GroupStatus): boolean => s === "running" || s === "queued";

/**
 * `opts.minRun`: the shortest run that groups (default 2). The phone passes 1,
 * so a lone call closes into `Ran 1 command` too; the TUI passes nothing, so
 * its rule is unchanged (docs/feat/mobile-tool-group-live.md D1).
 */
export function toolRunGroups(
  rows: readonly GroupInput[],
  running: boolean,
  opts?: { readonly minRun?: number },
): ToolRunGroup[] {
  const minRun = opts?.minRun ?? DEFAULT_MIN_RUN;
  const out: ToolRunGroup[] = [];
  let run: number[] = [];
  // A run is open only when it is the tail of a running turn (flushed last).
  const flush = (open: boolean): void => {
    if (run.length >= minRun) out.push(summarize(rows, run, open));
    run = [];
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r === undefined || r === "transparent") continue;
    if (r === "gap" || r.solo) {
      flush(false);
      continue;
    }
    run.push(i);
  }
  flush(running);
  return out;
}

function summarize(rows: readonly GroupInput[], members: number[], open: boolean): ToolRunGroup {
  let tools = 0;
  let commands = 0;
  let errors = 0;
  let done = 0;
  let current = members[members.length - 1] ?? 0;
  let live = -1;
  for (const i of members) {
    const r = rows[i];
    if (r === undefined || !isTool(r)) continue;
    if (r.name === "shell") commands++;
    else tools++;
    if (r.status === "error" || r.status === "denied") errors++;
    if (isLive(r.status)) live = i;
    else done++;
  }
  if (live >= 0) current = live;
  return { members, tools, commands, errors, open, current, done };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Ran 7 tools · 2 commands · 1 error"; a zero part disappears. */
export function groupSummary(g: Pick<ToolRunGroup, "tools" | "commands" | "errors">): string {
  const parts: string[] = [];
  if (g.tools > 0) parts.push(plural(g.tools, "tool"));
  if (g.commands > 0) parts.push(plural(g.commands, "command"));
  const head = `Ran ${parts.join(" · ")}`;
  return g.errors > 0 ? `${head} · ${plural(g.errors, "error")}` : head;
}

/**
 * `· N done` — only while the open row's SAME step has run > 5 s and at least
 * one step finished. `stepSince` unknown → "" (never a guessed number).
 */
export function doneNote(g: ToolRunGroup, stepSince: number | undefined, now: number): string {
  if (!g.open || g.done <= 0 || stepSince === undefined) return "";
  return now - stepSince > DONE_AFTER_MS ? `· ${g.done} done` : "";
}
