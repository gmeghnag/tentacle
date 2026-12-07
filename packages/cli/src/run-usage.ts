/**
 * The one-shot run's spend, one stderr line at its end
 * (docs/feat/shell-wait-and-usage.md B5):
 *
 *   [usage] rounds=12 prompt=345678 cached=300000 completion=4321 wall=134.2s
 *
 * Stable `key=value` so a bench can grep it. Pure — the clock is injected —
 * and the arithmetic is `usageTotals`, the same as `tentacle logs --usage`.
 * An unmeasured value is said, never invented: `cached=—` when no round
 * reported a cache split, `cachedRounds=k/n` when only some did, and a run
 * with no usage at all says the provider reported none.
 *
 * Counted: the session's model rounds (the `usage` events of this loop) and its
 * sub-agents' rounds (`subagent_usage`). Not counted: tool-result summarizer
 * calls and background sub-agents still running after the turn — they yield
 * nothing into this loop.
 */
import type { AgentEvent } from "@tentacle/agent";
import type { KnownLogEntry } from "@tentacle/protocol";
import { type UsageRow, usageRows, usageTotals } from "./usage-report.ts";

export class RunUsage {
  private readonly rows: UsageRow[] = [];
  /** The saved log's `usage` rows (docs/feat/oneshot-session-log.md): they beat the live ones. */
  private readonly logRows: UsageRow[] = [];
  private readonly logIds = new Set<string>();
  private subagentRounds = 0;
  private subagentPrompt = 0;
  private subagentCompletion = 0;

  constructor(private readonly now: () => number = Date.now) {}

  push(event: AgentEvent): void {
    if (event.type === "usage") {
      const { promptTokens, completionTokens, cachedPromptTokens } = event.usage;
      this.rows.push({
        ...(event.round !== undefined ? { round: event.round } : {}),
        ...(event.final === true ? { final: true } : {}),
        promptTokens,
        completionTokens,
        ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
        ts: this.now(),
      });
    } else if (event.type === "subagent_usage") {
      this.subagentRounds += 1;
      this.subagentPrompt += event.promptTokens;
      this.subagentCompletion += event.completionTokens;
    }
  }

  /**
   * The `usage` entries of a saved log write. Each entry id counts ONCE (a
   * rewrite or a retry presents the same entry again). Once any is known, the
   * line is computed from these — the numbers `tentacle logs --usage` reads —
   * not from the live events (which lack the cache split).
   */
  pushLog(entries: readonly KnownLogEntry[]): void {
    for (const entry of entries) {
      if (entry.type !== "usage" || this.logIds.has(entry.id)) {
        continue;
      }
      this.logIds.add(entry.id);
      this.logRows.push(...usageRows([entry]));
    }
  }

  /** The summary line (no `\n`), `wallMs` being what the user waited. */
  line(wallMs: number): string {
    const wall = `wall=${(wallMs / 1000).toFixed(1)}s`;
    const t = usageTotals(this.logRows.length > 0 ? this.logRows : this.rows);
    const parts: string[] = [`rounds=${t.rounds}`];
    if (t.rounds === 0) {
      parts.push("(the provider reported no usage)", wall);
    } else {
      parts.push(
        `prompt=${t.promptTokens}`,
        `cached=${t.cachedRows === 0 ? "—" : t.cachedPromptTokens}`,
        `completion=${t.completionTokens}`,
        wall,
      );
      if (t.cachedRows > 0 && t.cachedRows < t.rounds) {
        parts.push(`cachedRounds=${t.cachedRows}/${t.rounds}`);
      }
    }
    if (this.subagentRounds > 0) {
      parts.push(
        `subagentRounds=${this.subagentRounds}`,
        `subagentPrompt=${this.subagentPrompt}`,
        `subagentCompletion=${this.subagentCompletion}`,
      );
    }
    return `[usage] ${parts.join(" ")}`;
  }
}
