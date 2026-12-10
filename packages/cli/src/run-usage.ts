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
import { type UsageRow, usageRows, usageSummary, usageTotals } from "./usage-report.ts";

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

  /**
   * The summary text (no `\n`; the caller writes it as `say.info`), `wallMs`
   * being what the user waited: `Usage · rounds=… wall=1.5s` (OD5).
   */
  line(wallMs: number): string {
    const t = usageTotals(this.logRows.length > 0 ? this.logRows : this.rows);
    return `Usage · ${usageSummary(t, {
      wallMs,
      subagent: {
        rounds: this.subagentRounds,
        prompt: this.subagentPrompt,
        completion: this.subagentCompletion,
      },
    })}`;
  }
}
