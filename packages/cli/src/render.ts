/**
 * Pure renderer: turns an `AgentEvent` into the text to write to the terminal.
 * Kept side-effect-free so it is trivially testable; the main loop just writes
 * whatever it returns.
 */
import type { AgentEvent } from "@tentacle/agent";
import {
  NOTICE_GLYPH,
  type TurnNotice,
  describeNotice,
  describeRepairs,
  emptyTurnNotice,
  errorDetail,
  noticePlainText,
  toolLabel,
  warning,
} from "@tentacle/core";
import { type Voice, createVoice } from "./say.ts";

/** OD4: a stopped turn's reason, in words (the chat's interrupted row for Ctrl+C). */
const STOPPED: Readonly<Record<string, string>> = {
  max_iterations: "the round limit was reached",
  max_token_budget: "the token budget was spent",
};

/**
 * The one-shot / `--plain` trace speaks the chat's vocabulary drawn plain
 * (docs/feat/cli-voice-pod-daemon.md OD4): `● tool`, `  ⎿ result`, `○` notices.
 */
export function render(event: AgentEvent): string {
  switch (event.type) {
    case "text":
      return event.delta;
    case "reasoning":
      // Hidden by default in F1; a verbose mode will surface it later.
      return "";
    case "tool_start":
      return `\n● ${toolLabel(event.name)} ${event.arguments}\n`;
    case "tool_result": {
      // H1: a hook's intervention, as in the TUI; a block shows only its reason.
      const hook = event.result.hook;
      if (hook?.action === "blocked") {
        const reason = hook.reason ? `${hook.reason.replace(/\n+$/, "")}\n` : "";
        return `  ⎿ Hook ${hook.name} blocked it\n${reason}`;
      }
      const note = hook ? `  ⎿ Hook ${hook.name} changed the input\n` : "";
      const details = event.result.details;
      if (details?.kind === "diff") {
        return `${note}  ⎿ ${details.path} +${details.added} -${details.removed}\n`;
      }
      // A failed result keeps a WORD (Q5 forbids only a new glyph): this stream is often colourless.
      return `${note}  ⎿ ${event.result.isError ? "failed · " : ""}${firstLine(event.result.content)}\n`;
    }
    case "usage":
      return "";
    case "subagent_start":
      return `  └─ ${event.agentType}: ${event.description}\n`;
    case "subagent_tool":
      return `     ${event.label}\n`;
    case "subagent_usage":
    case "tool_phase":
      return "";
    case "subagent_end":
      return `  └─ done (${event.toolUses} tool ${event.toolUses === 1 ? "use" : "uses"})\n`;
    case "background_exit": {
      const code = event.exitCode !== null ? ` · exit ${event.exitCode}` : "";
      return `\n○ Job ${event.jobId} ${event.status}${code} · ${event.command}\n`;
    }
    case "steer":
      return `\n› ${event.text}\n`;
    case "history_commit":
      return "";
    case "context_reset":
      // The loop's own recovery compaction says what it was, not that the model
      // renewed its context (docs/feat/context-recovery-ladder.md).
      return event.cause === "auto_compact"
        ? "\n↻ context compacted\n"
        : "\n↻ context reset by the model\n";
    case "context_note":
      // A user hook's note is shown (R1); the loop's own notes are not.
      return event.reason === "hook" ? `\n${event.text}\n` : "";
    case "dsml_leak":
      // The reply was refused as a leaked tool call and the model re-asked: the
      // user must know why their answer was dropped (docs/fix/deepseek-dsml-leak.md).
      return `\n${event.text}\n`;
    case "privacy_notice":
      // A system privacy notice (docs/feat/mobile-sensors-tools.md D5): the word
      // says WHAT it is, as in the TUI.
      return `\n○ ${event.text}\n`;
    case "turn_notice":
      // A partial answer is never presented as a complete one. `AnswerSplit`
      // owns the per-turn dedupe and the "was anything shown?" fact, so this
      // arm (the raw per-event renderer) names the conservative case.
      return turnNoticeLine(event, true);
    case "empty_turn":
      // The turn produced nothing: on stderr with the rest of the trace, so
      // stdout stays clean data while the user still learns why.
      return `\n${noticePlainText(emptyTurnNotice())}\n`;
    case "history_repaired":
      // Once per session: the model was sent a repaired copy, the saved
      // session is unchanged (docs/feat/history-validity-invariant.md).
      return `\n${describeRepairs(event)}\n`;
    case "turn_end":
      return event.reason === "end_turn" ? "\n" : `\n${stoppedLine(event.reason)}`;
  }
}

/** A turn that did not end by itself: the chat's interrupted row, or a warning naming why. */
export function stoppedLine(reason: string): string {
  return reason === "cancelled"
    ? "○ Stopped · you pressed Ctrl+C\n"
    : `${NOTICE_GLYPH} ${noticePlainText(warning(`Stopped · ${STOPPED[reason] ?? reason}`))}\n`;
}

/**
 * The trace line for a `turn_notice`, with the ONE fact the renderer cannot
 * know: whether this turn's answer already reached stdout
 * (docs/feat/context-turn-notice.md). The words come from core's
 * `describeNotice`, the same source the TUI and the phone fold; its words
 * already name the family (no tag, OD4).
 */
export function turnNoticeLine(event: TurnNotice, answered: boolean): string {
  return `\n${describeNotice(event, { answered }).full}\n`;
}

/**
 * Tracks whether the cursor is at the start of a line after `chunk` was
 * written (an empty chunk changes nothing).
 */
export function atLineStartAfter(was: boolean, chunk: string): boolean {
  return chunk === "" ? was : chunk.endsWith("\n");
}

/**
 * The failure mid-stream, the one shell error of the run (it exits 1, Q2):
 * `Error · Couldn't finish the turn` / `  ⎿ <detail>`, on its own line, never
 * glued to streamed text, and no blank line when the cursor is already at a line start.
 */
export function errorLine(
  error: unknown,
  atLineStart: boolean,
  say: Voice = createVoice({ colour: false }),
): string {
  const failed = say.error("turn.failed", {
    what: "Couldn't finish the turn",
    why: errorDetail(error),
    exit: 1,
  });
  return `${atLineStart ? "" : "\n"}${failed}`;
}

/** What one event writes to each stream: `out` (stdout, the answer), `err` (stderr, the trace). */
export interface SplitChunk {
  readonly out: string;
  readonly err: string;
}

/**
 * A run's events split between the two streams (docs/fix/cli-output-streams.md
 * D5), for the one-shot and the plain REPL: the ANSWER — the model's text — on
 * stdout, everything else (`● tool`, `⎿ result`, tokens, hooks, diffs,
 * subagent lines, `○ Stopped`, `Error ·`) on stderr, always. Pure: `push` says
 * what to write (`out` first, then `err`); one instance per turn.
 *
 * stdout stays clean data: two answer parts separated by a trace never glue
 * (a `\n` when stdout is mid-line), the run's end terminates a mid-line answer,
 * and an answer-less run writes nothing there.
 */
export class AnswerSplit {
  /** The shared screen's cursor (both streams on one terminal): `errorLine`'s placement. */
  private atLineStart = true;
  /** stdout's own cursor. */
  private outAtLineStart = true;
  /** stderr's own cursor. */
  private errAtLineStart = true;
  /** A trace was written since the last answer text. */
  private traced = false;
  /**
   * The `history_repaired` notice was already shown. Once per session: the
   * one-shot CLI has no daemon-side dedup, and the Agent yields one notice per
   * repaired round (docs/feat/history-validity-invariant.md).
   */
  private repairNoticed = false;
  /**
   * The `turn_notice` already shown for THIS turn, keyed
   * `cause/action/outcome`. The reducer's own rule, one layer up
   * (docs/feat/context-turn-notice.md): a re-asked round cuts again and repeats
   * its cause, and the user needs the fact once — but when the re-ask budget is
   * spent the SECOND fact is a different one (`outcome: failed`), so it gets its
   * own line. Reset by `turn_end`, so the next turn may say it again.
   */
  private turnNoticed: string | null = null;
  /** Whether this turn's model text reached stdout (see `turnNoticed`). */
  private turnAnswered = false;

  /**
   * `shared`: stdout and stderr are the SAME terminal, so the answer moves the
   * cursor a trace starts from. Otherwise (stdout redirected) stderr's cursor
   * is its own and the answer never affects it.
   */
  constructor(private readonly shared = false) {}

  /** The cursor a stdout write starts from (a shared screen: a trace may have ended the line). */
  private get outCursorAtLineStart(): boolean {
    return this.shared ? this.atLineStart : this.outAtLineStart;
  }

  /** The cursor a stderr write starts from. */
  private get errCursorAtLineStart(): boolean {
    return this.shared ? this.atLineStart : this.errAtLineStart;
  }

  push(event: AgentEvent): SplitChunk {
    let out = "";
    let err = "";
    if (event.type === "text") {
      if (event.delta !== "") {
        out = `${this.traced && !this.outCursorAtLineStart ? "\n" : ""}${event.delta}`;
        this.traced = false;
        this.turnAnswered = true;
      }
    } else if (event.type === "turn_end") {
      out = this.outCursorAtLineStart ? "" : "\n";
      err = event.reason === "end_turn" ? "" : stoppedLine(event.reason);
      this.turnNoticed = null;
      this.turnAnswered = false;
    } else {
      if (event.type === "history_repaired") {
        // Once per session: a later repaired round of the same run stays quiet.
        if (this.repairNoticed) {
          return { out: "", err: "" };
        }
        this.repairNoticed = true;
      }
      if (event.type === "turn_notice") {
        // Once per TURN for the SAME fact, and honest about whether an answer
        // was on screen. The key is `(cause, action, outcome)`: a re-asked round
        // that cuts again is a NEW fact ("no further retry"), not a repeat of
        // the first one — so it must not be dropped.
        const key = `${event.cause}/${event.action}/${event.outcome}`;
        if (this.turnNoticed === key) {
          return { out: "", err: "" };
        }
        this.turnNoticed = key;
        err = this.freshLine(turnNoticeLine(event, this.turnAnswered));
        if (err !== "") {
          this.traced = true;
        }
        return { out, err };
      }
      err = this.freshLine(render(event));
      if (err !== "") {
        this.traced = true;
      }
    }
    this.outAtLineStart = atLineStartAfter(this.outAtLineStart, out);
    this.atLineStart = atLineStartAfter(atLineStartAfter(this.atLineStart, out), err);
    this.errAtLineStart = atLineStartAfter(this.errAtLineStart, err);
    return { out, err };
  }

  /**
   * A trace starts on a fresh line only when the cursor stderr writes from is
   * mid-line: `render`'s leading separator `\n` is dropped at a line start
   * (no stray blank line), and added when mid-line and absent (never glued).
   */
  private freshLine(text: string): string {
    if (text === "") {
      return text;
    }
    const lead = text.startsWith("\n");
    if (this.errCursorAtLineStart) {
      return lead ? text.slice(1) : text;
    }
    return lead ? text : `\n${text}`;
  }

  /**
   * A closing stderr line (the one-shot's `[usage]` summary), on its own line of
   * the stream's cursor — never glued to a mid-line answer or trace.
   */
  trailer(text: string): string {
    return this.freshLine(text);
  }

  /** The `[error]` line (stderr) for a failure mid-run, on its own line of the stream's cursor. */
  error(error: unknown): string {
    return errorLine(error, this.errCursorAtLineStart);
  }
}

function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  const line = newline === -1 ? text : text.slice(0, newline);
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}
