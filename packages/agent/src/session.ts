/**
 * A multi-turn conversation.
 *
 * Owns the message history and feeds it back to the agent on every `send`, so
 * the model sees prior turns (and their tool results). This is what turns the
 * one-shot loop into an interactive assistant.
 */
import {
  type AttachmentRef,
  type ChatMessage,
  type DateStamp,
  type MessageMedia,
  NOTE_KIND,
  type ScheduledFire,
  type SteerWake,
  type VoiceTurn,
  checkAttachmentRefs,
} from "@tentacle/core";
import {
  type Agent,
  type AgentEvent,
  type BeforeResumedCall,
  type BeforeRun,
  type SteerItem,
  UnknownSkillError,
  type VoiceMark,
  asSteerItem,
} from "./agent.ts";
import { type CompactResult, stillRunningNote } from "./compact.ts";
import type { AskHooksTrust } from "./hooks.ts";
import type { SkillListing } from "./session-skills.ts";

/** A serialisable view of a session's durable state (for persistence/resume). */
export interface SessionSnapshot {
  readonly id: string;
  readonly messages: readonly ChatMessage[];
}

/** Per-turn options of `send`. */
export interface SendOptions {
  /** The user activates this skill (`/name`) with this turn (see `RunOptions.skill`). */
  readonly skill?: string;
  /** Asks the prompting client whether to run the project's hooks (see `RunOptions.askHooksTrust`). */
  readonly askHooksTrust?: AskHooksTrust;
  /**
   * The turn's steering queue at its start (copied), drained at its first
   * boundary like any steer: the daemon's send-now carries a cancelled turn's
   * undrained steers over (docs/feat/send-now-a.md). Absent → empty.
   */
  readonly steering?: readonly (string | SteerItem)[];
  /** Each `steering` text's caller key, by index (so `unqueue` can take it back). */
  readonly steeringIds?: readonly string[];
  /** Makes a parallel group's start durable before it runs (see `RunOptions.beforeRun`). */
  readonly beforeRun?: BeforeRun;
  /**
   * Image refs to send with this turn (docs/feat/attachments-core.md). Checked
   * BEFORE anything is pushed: an unsendable one throws and the history is
   * unchanged. With refs and no text, the turn still starts (an image-only
   * prompt is a prompt, not a continuation).
   */
  readonly attachments?: readonly AttachmentRef[];
  /**
   * The files attached to this turn's user message (docs/feat/pdf-read.md D4):
   * display chips only — their text is already in `text` as `<file>` blocks.
   * Ignored when nothing is pushed.
   */
  readonly media?: readonly MessageMedia[];
  /**
   * The scheduled wake that fires this turn, stamped with its fire instant
   * (docs/feat/scheduled-fire-row.md): stored on the user message for the row.
   * Display only. Ignored when nothing is pushed.
   */
  readonly scheduled?: ScheduledFire;
  /**
   * The model's "now" this turn must carry (docs/fix/prompt-current-date.md),
   * decided by the caller that owns the clock and the history
   * (`nextDateStamp`). Stored on the user message and rendered into the model's
   * copy only, never into `content`. Ignored when nothing is pushed.
   */
  readonly stamp?: DateStamp;
  /**
   * This turn came from voice mode (docs/feat/voice-conversation.md §4, C3);
   * see `RunOptions.voice`. A voice `enqueue` (`enqueueVoice`) marks the rest of
   * the turn too.
   */
  readonly voice?: VoiceTurn;
}

/** Per-turn options of `resume`. */
export interface ResumeOptions {
  /** As `SendOptions.beforeRun`. */
  readonly beforeRun?: BeforeRun;
  /** Awaited before the resumed round's first start of each group (see `RunOptions.beforeResumedCall`). */
  readonly beforeResumedCall?: BeforeResumedCall;
}

export interface SessionOptions {
  /** Seed the history (resume): used verbatim instead of a fresh system prompt. */
  readonly messages?: readonly ChatMessage[];
  /** Called after every turn and every compaction, with the current snapshot. */
  readonly onPersist?: (snapshot: SessionSnapshot) => void;
}

export class Session {
  readonly id: string;
  /** The running conversation history (read-only view for callers). */
  readonly messages: ChatMessage[];
  /** Read at call time only: `replaceAgent` swaps it between turns. */
  private agent: Agent;
  private readonly onPersist?: (snapshot: SessionSnapshot) => void;
  /** User messages queued mid-turn, drained into the loop at each boundary. */
  private steering: SteerItem[] = [];

  /**
   * Waits blocked in this turn's tools (`ToolContext.steer`, docs/feat/steer-wakes-wait.md):
   * every `enqueue` wakes them, so a queued message is answered at the next
   * round instead of after the tool's own timeout.
   */
  private readonly steerListeners = new Set<() => void>();
  private readonly steerWake: SteerWake = {
    pending: () => this.steering.length > 0,
    onSteer: (listener) => {
      this.steerListeners.add(listener);
      return () => {
        this.steerListeners.delete(listener);
      };
    },
  };
  /**
   * The voice profile a queued steer carries, if any (docs/feat/voice-conversation.md
   * §4): `null` = the steer is not a voice one, so it never re-marks the turn.
   * Drained in step with `steering` (the loop asks for it once per round).
   */
  private voiceMarks: (VoiceTurn | null)[] = [];
  /**
   * Each queued steer's caller key (`null` = none), in step with `steering`:
   * what `unqueue` takes a steer back by (docs/feat/queue-unqueue.md).
   */
  private steeringIds: (string | null)[] = [];
  /**
   * The voice mark handed to the loop at the next round: `taken` at the turn's
   * first round and again after every steer drain, then cleared by the loop's
   * own read (`takeVoice` is idempotent per round).
   */
  private pendingVoice: VoiceMark | null = null;
  /**
   * The live status line of every request this session's turns build
   * (`RunOptions.statusLine`, docs/feat/workflow-run-awareness.md). Held HERE,
   * not by the agent, so `replaceAgent` keeps it.
   */
  private statusLine: (() => string | undefined) | undefined;

  constructor(agent: Agent, id?: string, options: SessionOptions = {}) {
    this.agent = agent;
    this.id = id ?? crypto.randomUUID();
    // Resume seeds the full history; otherwise start a fresh conversation.
    this.messages =
      options.messages && options.messages.length > 0
        ? [...options.messages]
        : agent.startConversation();
    this.onPersist = options.onPersist;
  }

  /**
   * Run the next turns on `next` (docs/feat/session-settings-apply.md): the
   * caller swaps it BETWEEN turns, in one synchronous stretch, and hands over
   * what it owns (job exits: `Agent.retire` / `adoptExits`). The history is
   * kept; a system head is replaced IN PLACE by `next`'s prompt (same length:
   * no index of the history moves). A history whose head is not a system
   * message, or a `next` with no prompt, keeps its head. Returns the agent it
   * replaced (the caller retires it).
   */
  replaceAgent(next: Agent): Agent {
    const previous = this.agent;
    this.agent = next;
    const head = next.startConversation()[0];
    if (this.messages[0]?.role === "system" && head?.role === "system") {
      this.messages[0] = head;
    }
    return previous;
  }

  /**
   * The agent driving the next turn (read at call time: `replaceAgent` swaps it
   * between turns). For facts about the CURRENT model — e.g. whether a child
   * runs a different one (docs/feat/subagent-panel.md, M2).
   */
  currentAgent(): Agent {
    return this.agent;
  }

  /**
   * Give every request of this session's turns a live status line (`fn`,
   * read once per request built; `undefined` → none), or stop (`undefined`).
   * The line is on the request only, never in the history.
   */
  setStatusLine(fn: (() => string | undefined) | undefined): void {
    this.statusLine = fn;
  }

  /** A snapshot of durable state, for persisting or inspecting the session. */
  snapshot(): SessionSnapshot {
    return { id: this.id, messages: [...this.messages] };
  }

  private persist(): void {
    this.onPersist?.(this.snapshot());
  }

  /**
   * Append a user turn and drive the agent over the full history.
   *
   * An EMPTY `text` is a continuation: no user message is appended and the agent
   * runs over the existing history, reacting to whatever was injected at turn
   * start (e.g. a background-job exit note). This is how an autonomous wake
   * resumes the conversation without a synthetic user prompt.
   *
   * `opts.skill` activates a skill for the user (`/name`) right after `text`;
   * one the agent cannot activate for the user, or with an empty `text`,
   * rejects (`UnknownSkillError`) before anything is pushed.
   */
  async *send(
    text: string,
    signal?: AbortSignal,
    opts: SendOptions = {},
  ): AsyncGenerator<AgentEvent> {
    if (opts.skill !== undefined && (text === "" || !this.canActivateSkill(opts.skill))) {
      throw new UnknownSkillError(opts.skill);
    }
    const refs = opts.attachments ?? [];
    if (refs.length > 0) {
      // Before anything is pushed: a refused image leaves no half-written turn.
      checkAttachmentRefs(refs);
    }
    const pushed = text !== "" || refs.length > 0;
    // A fresh turn starts with its seed only (abort may have left undrained
    // items from a previous turn; a caller that keeps them passes them).
    this.steering = (opts.steering ?? []).map(asSteerItem);
    this.voiceMarks = this.steering.map(() => null);
    this.steeringIds = this.steering.map((_, i) => opts.steeringIds?.[i] ?? null);
    this.pendingVoice = null;
    // What this turn adds starts here (its context line may ride on it).
    const newFrom = this.messages.length;
    if (pushed) {
      this.messages.push({
        role: "user",
        content: text,
        ...(refs.length > 0 ? { attachments: [...refs] } : {}),
        ...(opts.media !== undefined && opts.media.length > 0 ? { media: [...opts.media] } : {}),
        ...(opts.scheduled !== undefined ? { scheduled: opts.scheduled } : {}),
        ...(opts.stamp !== undefined ? { dateStamp: opts.stamp } : {}),
      });
    }
    try {
      yield* this.agent.runMessages(this.messages, this.id, signal, () => this.drainSteering(), {
        newFrom,
        userMessage: pushed,
        ...(opts.skill !== undefined ? { skill: opts.skill } : {}),
        ...(opts.askHooksTrust !== undefined ? { askHooksTrust: opts.askHooksTrust } : {}),
        ...(opts.beforeRun !== undefined ? { beforeRun: opts.beforeRun } : {}),
        ...(opts.voice !== undefined ? { voice: opts.voice } : {}),
        voiceMark: () => this.takeVoice(),
        ...(this.statusLine !== undefined ? { statusLine: this.statusLine } : {}),
        steer: this.steerWake,
      });
    } finally {
      // Persist once the turn settles (normal end, error, or abort), so a
      // crash/exit mid-session still leaves the latest history on disk.
      this.persist();
    }
  }

  /** Job exits no turn has flushed yet (the current agent's; `replaceAgent` carries them over). */
  get pendingExitCount(): number {
    return this.agent.pendingExitCount;
  }

  /**
   * The user wrote to a background child (`session/subagent_message`,
   * docs/feat/subagent-panel.md): the parent's note, on the CURRENT agent (a
   * replacement carries it over like any pending exit).
   */
  noteWorkflowEnd(runId: string, text: string): void {
    this.agent.noteWorkflowEnd(runId, text);
  }

  /** A workflow step waits for the user, unattended (S6): told at the next turn's start, on the CURRENT agent. */
  noteWorkflowWait(runId: string, text: string): void {
    this.agent.noteWorkflowWait(runId, text);
  }

  noteUserToSubagent(agentId: string, text: string): void {
    this.agent.noteUserToSubagent(agentId, text);
  }

  /** Whether the user may activate `name` (`/name`) in this session — synchronous, for a pre-ack check. */
  canActivateSkill(name: string): boolean {
    return this.agent.canActivateForUser(name);
  }

  /**
   * This session's skills read again from disk (`session/skills`,
   * docs/feat/skills-hot-reload.md): what `/name` may activate now and who
   * else may. Rejects when the scan fails (nothing changes).
   */
  refreshSkills(): Promise<SkillListing> {
    return this.agent.refreshUserSkills();
  }

  /**
   * The context this session would send now, counted by the provider when it
   * can (exact) or estimated (`Agent.contextUsage`): never throws, bounded.
   */
  contextUsage(signal?: AbortSignal, timeoutMs?: number): ReturnType<Agent["contextUsage"]> {
    return this.agent.contextUsage(this.messages, signal, timeoutMs);
  }

  /**
   * Continue the turn the history is suspended in, before tool call
   * `toolCallId` (a `serve` restart rebuilt it): that call and the rest of its
   * round go through the permission gate again, then the loop goes on as
   * usual. Unlike `send`, it appends nothing and KEEPS the steering queue —
   * the caller seeds it (`enqueue`) with the steers the suspended turn had
   * accepted. A history not suspended there rejects (`ResumeShapeError`)
   * before anything runs.
   */
  async *resume(
    toolCallId: string,
    signal?: AbortSignal,
    opts: ResumeOptions = {},
  ): AsyncGenerator<AgentEvent> {
    try {
      // As `send`: the steers a suspended turn had accepted come back through
      // `enqueue`, so their voice marks must be drained in step with them. The
      // TURN's own profile is not restored — nothing transient is stored
      // (AGENTS §7), so a turn cut by a restart resumes as an ordinary one
      // unless a voice steer re-marks it.
      yield* this.agent.runMessages(this.messages, this.id, signal, () => this.drainSteering(), {
        resumeFrom: toolCallId,
        ...(opts.beforeRun !== undefined ? { beforeRun: opts.beforeRun } : {}),
        ...(opts.beforeResumedCall !== undefined
          ? { beforeResumedCall: opts.beforeResumedCall }
          : {}),
        voiceMark: () => this.takeVoice(),
        ...(this.statusLine !== undefined ? { statusLine: this.statusLine } : {}),
        steer: this.steerWake,
      });
    } finally {
      this.persist();
    }
  }

  /**
   * Queue a user message to be injected into the turn currently running, at the
   * next model-round boundary ("steering"). A no-op shape when nothing is
   * running — the message simply waits in the queue until the next `send`.
   *
   * `voice` (docs/feat/voice-conversation.md §4): a voice STEER, which marks the
   * rest of its turn a voice turn with its own `reasoning`.
   */
  enqueue(steer: string | SteerItem, voice?: VoiceTurn, id?: string): void {
    const item = asSteerItem(steer);
    if (item.attachments !== undefined && item.attachments.length > 0) {
      // Before anything is queued: a refused image is never half-queued (as `send`).
      checkAttachmentRefs(item.attachments);
    }
    this.steering.push(item);
    this.voiceMarks.push(voice ?? null);
    this.steeringIds.push(id ?? null);
    // A queued steer wakes every blocking tool wait at once
    // (docs/feat/steer-wakes-wait.md). A listener must never make this throw:
    // the caller has already recorded the steer as accepted.
    for (const listener of [...this.steerListeners]) {
      try {
        listener();
      } catch {
        // A broken listener is not the steer's problem; the others still run.
      }
    }
  }

  /**
   * Take back the queued steer keyed `id` (docs/feat/queue-unqueue.md):
   * `true` iff it was still queued — then the model never reads it in this
   * turn (the loop takes steers only through the drain's synchronous splice).
   * Its voice mark goes with it. `false`: drained already, or unknown.
   */
  unqueue(id: string): boolean {
    const at = this.steeringIds.indexOf(id);
    if (at < 0) {
      return false;
    }
    this.steering.splice(at, 1);
    this.voiceMarks.splice(at, 1);
    this.steeringIds.splice(at, 1);
    return true;
  }

  /** The messages queued and not yet drained, in order (a copy, for persisting). */
  pendingSteering(): readonly string[] {
    return this.steering.map((s) => s.text);
  }

  /**
   * The loop's drain: takes the queued texts AND their voice marks, in order, so
   * a mark can never be applied to a round that did not carry its steer. The
   * mark in force is a voice steer's `reasoning` (the last one wins, as the
   * history order does), and it REOPENS the reasoning-off window: the steer is
   * the next thing the person said, out loud.
   */
  private drainSteering(): readonly SteerItem[] {
    const marks = this.voiceMarks.splice(0);
    this.steeringIds.splice(0);
    const texts = this.steering.splice(0);
    for (const mark of marks) {
      if (mark !== null) {
        this.pendingVoice = { reasoning: mark.reasoning, restarted: true };
      }
    }
    return texts;
  }

  /**
   * The voice mark the loop consumes at a round: what it must apply to THIS
   * round's request, then forget. `undefined` → nothing changed since the last
   * round (the loop keeps what it has).
   */
  private takeVoice(): VoiceMark | undefined {
    const mark = this.pendingVoice;
    this.pendingVoice = null;
    return mark ?? undefined;
  }

  /**
   * Compact the conversation: summarise it (bounded by the window, keeping the
   * most recent exchanges verbatim — docs/feat/context-bounded-compaction.md),
   * then replace the history with the system prompt + that summary + the skills
   * that were active in the summarised head, read again (docs/feat/skills-compaction.md)
   * + the verbatim tail. Returns the summary and the message counts.
   *
   * Everything is read before the history is replaced; an abort wins over a
   * read or a summary that lands after it (a provider may ignore the signal):
   * the history is then left untouched and the call rejects.
   *
   * `onReplaced` runs synchronously right after the replacement — no microtask
   * where the history is new and an observer's view of it still old (the
   * daemon's stream barrier). It must not throw.
   */
  async compact(
    signal?: AbortSignal,
    onReplaced?: () => void,
    /** `fromTokens`: the context size the caller already measured (the last real prompt). */
    opts: { readonly fromTokens?: number } = {},
  ): Promise<CompactResult> {
    const before = this.messages.length;
    const prepared = await this.agent.prepareCompaction(this.id, this.messages, signal);
    signal?.throwIfAborted();
    // The sizes (docs/feat/harness-notices.md S1), counted together AFTER the
    // summary calls so a compaction's first model call is not delayed: BEFORE on
    // the old history (still untouched here) unless the caller knows it, AFTER
    // on the new one. Bounded, never throw (an estimate when the provider
    // cannot count). Stamped on the summary ONLY (the one user message
    // `compactedHistory` writes): display only, persisted with it so every
    // replay draws the separator with figures. A tail user message must NOT
    // carry the stamp, or it would read as a compaction of its own.
    const [fromTokens, to] = await Promise.all([
      opts.fromTokens ?? this.contextUsage(signal).then((u) => u.used),
      this.agent.contextUsage(prepared.history, signal),
    ]);
    signal?.throwIfAborted();
    const compacted = {
      fromTokens,
      toTokens: to.used,
      ...(to.exact ? { toExact: true as const } : {}),
    };
    const next = prepared.history.map((m, i) =>
      i === prepared.summaryIndex ? { ...m, compacted } : m,
    );
    this.messages.length = 0;
    this.messages.push(...next);
    this.agent.forgetModelRequestBaseline(this.id);
    this.agent.forgetPrune(this.messages);
    onReplaced?.();
    this.persist();
    return {
      summary: prepared.summary,
      before,
      after: this.messages.length,
      fromTokens,
      toTokens: to.used,
      ...(to.exact ? { toExact: true } : {}),
    };
  }

  /**
   * Reset the conversation in place (`/clear`, docs/feat/clear-keeps-jobs.md):
   * the system prompt, plus ONE note naming the background work still running
   * (none when nothing runs). SYNCHRONOUS, like the replacement in `compact`:
   * `onReplaced` runs right after it (the daemon's barrier) and must not throw.
   * Skills active in the old chat are not carried over: a cleared chat starts
   * like a new session.
   */
  clearConversation(onReplaced?: () => void): { before: number; after: number } {
    const before = this.messages.length;
    const running = this.agent.runningBackground();
    const text = stillRunningNote(running.jobs, running.agents);
    const next: ChatMessage[] = this.agent.startConversation();
    if (text !== "") {
      next.push({ role: "user", content: text, note: { kind: NOTE_KIND.stillRunning } });
    }
    this.messages.length = 0;
    this.messages.push(...next);
    this.agent.forgetModelRequestBaseline(this.id);
    this.agent.forgetPrune(this.messages);
    onReplaced?.();
    // The daemon's `HostedSession.clear` persists again after its own changes
    // (title, approvals): this one serves every other caller (nit9).
    this.persist();
    return { before, after: this.messages.length };
  }
}
