/**
 * Which permission request the user is asked about, and what goes back to the
 * daemon — pure, React-free (docs/feat/permission-events.md). The daemon streams
 * `permission_request` / `permission_resolved` to every attached client; this
 * reducer turns those events and the user's answers into actions for
 * `RemoteClient` to execute: show a prompt, withdraw one, send an answer.
 *
 * - One prompt at a time (the TUI has one dialog); the rest wait FIFO.
 * - A request already on screen, queued, or resolved is ignored: a replay
 *   after a re-attach never prompts twice.
 * - `permission_resolved` is DISPLAY-ONLY: it closes a dialog and nothing
 *   else. It never sends, never records an approval, never changes how a later
 *   request is handled — a pod daemon is not trusted (AGENTS §7), and there is
 *   no grant cache here at all ("allow always" is remembered daemon-side).
 * - A dismissed prompt (withdrawn, or the TUI went away) sends nothing: no
 *   human decided, so the request stays pending for another client.
 */
import {
  type AskView,
  BROWSER_ACTION_TOOL,
  FIELD_CHOICES_FEATURE,
  type PermissionRequest,
  type PermissionResponse,
  type ToolArgumentsNeed,
  fieldTakes,
  kindOfTool,
  omittedArgs,
  soundChoices,
  wireArgs,
} from "@tentacle/core";
import { type PermissionOption, type PermissionRequestUpdate, quickOf } from "@tentacle/protocol";
import { progressText } from "./mapping.ts";
import { normalizeAskReply } from "./permission-map.ts";

/**
 * An ask the router holds: a permission request — a remote agent's question
 * too (docs/feat/generic-ask-questions.md) — one queue, one prompt at a time.
 */
export type AskUpdate = PermissionRequestUpdate;

export type RouterAction =
  | {
      readonly kind: "prompt";
      readonly sessionId: string;
      readonly requestId: string;
      readonly request: PermissionRequest;
      /** The options a surface draws (docs/feat/generic-ask-phone.md OD1): display only. */
      readonly ask: AskView;
      /** The turn it was raised in (`request`'s `turnId`); absent when none. */
      readonly turnId?: string;
      /**
       * The call the ask is for — the asking call itself, or a sub-agent's
       * parent `agent_task` (the update's `toolCallId`, unchanged: it is the
       * row's own id). Display only, from a daemon that may be a pod: it picks
       * which row reads `waiting for you`, nothing more
       * (docs/feat/mobile-tool-group-live.md D5).
       */
      readonly toolCallId?: string;
      /**
       * The sub-agent that asked (the update's `agent`); absent: the call
       * itself. Display only, from a daemon that may be a pod: nothing here
       * decides on it.
       */
      readonly agent?: {
        readonly type: string;
        readonly description: string;
        /** A BACKGROUND child's `sa-N`. */
        readonly id?: string;
      };
      /**
       * The other devices this ask was raised to, by their declared labels
       * (`ClientInfo.host`, docs/feat/session-auto-accept.md D7). Display only,
       * bounded and sanitized here (a pod could forge one), and still each
       * surface's OWN label: `otherDevicesAsked` drops it.
       */
      readonly askedOn?: readonly string[];
      /** A thumbnail of the ask's window can be pulled (desktop-control-d4 O6). */
      readonly preview?: { readonly width: number; readonly height: number };
      /**
       * The workflow step / run / schedule approval it belongs to (the update's
       * `workflow`). Display only, bounded and sanitized here (a pod could forge
       * it); `askOrigin` turns it into the label.
       */
      readonly workflow?: {
        readonly name: string;
        readonly runId?: string;
        readonly stepId?: string;
        readonly index?: number;
        readonly count?: number;
      };
    }
  | { readonly kind: "abort"; readonly sessionId: string; readonly requestId: string }
  | {
      readonly kind: "send";
      readonly sessionId: string;
      readonly requestId: string;
      readonly optionId: string;
      /**
       * The words of the request's reply option, normalized (only if the
       * request offered `reply`): a refusal's reply, or a question's answer.
       */
      readonly message?: string;
      /**
       * The number the person picked (the lease's minutes, docs/feat/
       * desktop-control-d4c.md): present ONLY with a `field` option, inside its
       * bounds, and only where this daemon controls this laptop's desktop.
       * Absent = the field's default.
       */
      readonly value?: number;
    }
  /** The user's answer maps to an option the request did not offer: not sent (report it). */
  | {
      readonly kind: "unoffered";
      readonly sessionId: string;
      readonly requestId: string;
      readonly optionId: string;
    }
  /**
   * A refusal with a reply for a request that did not offer one (an older
   * daemon would strip it silently): not sent — never a bare No in its place.
   * Report it and hand the words back.
   */
  | { readonly kind: "unreplyable"; readonly sessionId: string; readonly requestId: string };

interface Entry {
  readonly sessionId: string;
  readonly update: AskUpdate;
  readonly turnId: string | null;
}

/** A `send` action (narrowed out for the callers that only send). */
export type PermissionSendAction = Extract<RouterAction, { kind: "send" }>;

/**
 * What a keyed `session/resolve_permission` came to (docs/feat/mobile-notifications.md
 * Design 5): `sent` (the daemon took it), `not-pending` (answered elsewhere, or
 * gone — first-wins, no effect), `session-lost` (the session was recreated
 * mid-send: it MAY have arrived), `failed` (not delivered).
 */
export type PermissionAnswerOutcome = "sent" | "not-pending" | "session-lost" | "failed";

/**
 * What a notification's answer came to: the outcome of the send, or the reason
 * nothing was sent — `unoffered` (the option is not one this request offers),
 * `unreplyable` (a reply for a request that takes none), `not-pending` (no such
 * ask is held: unknown, resolved, or already answered).
 */
export type NotificationAnswerOutcome = PermissionAnswerOutcome | "unoffered" | "unreplyable";

const is = (entry: Entry | null, sessionId: string, requestId: string): boolean =>
  entry !== null && entry.sessionId === sessionId && entry.update.requestId === requestId;

/**
 * The must-understand features this client knows (generic-ask D4): an option
 * that `requires` any other name is not drawn, and its id is never sent.
 */
const KNOWN_REQUIRES: ReadonlySet<string> = new Set([FIELD_CHOICES_FEATURE]);

const ROLES: ReadonlySet<string> = new Set(["allow", "deny", "reply"]);

/** Can this client draw (and so answer) this option? A known role, every `requires` known. */
export function drawable(option: PermissionOption): boolean {
  return ROLES.has(option.role) && (option.requires ?? []).every((r) => KNOWN_REQUIRES.has(r));
}

/** A field a person can type into (or pick from): integers, `0 <= min <= default <= max <= 9999`. */
function wellFormed(field: NonNullable<PermissionOption["field"]>): boolean {
  const { min, max } = field;
  const initial = field.default;
  return (
    [min, initial, max].every(Number.isInteger) &&
    min >= 0 &&
    min <= initial &&
    initial <= max &&
    max <= 9999 &&
    (field.choices === undefined || soundChoices(field))
  );
}

/**
 * What a surface draws this ask from (docs/feat/generic-ask-phone.md OD1, OD2):
 * the drawable options in the daemon's order, how many it cannot draw, and the
 * reply's words. `hostDesktop`: this
 * client's daemon controls the PERSON's own desktop, so an option's number may
 * be edited (never true for a pod).
 */
function askViewOf(update: AskUpdate, hostDesktop: boolean, trustedHostGuard: boolean): AskView {
  const options = update.options.filter(drawable);
  const { placeholder, send } = update.reply ?? {};
  const fields = options.flatMap((o) => (o.field === undefined ? [] : [o.field]));
  return {
    options,
    undrawn: update.options.length - options.length,
    ...(hostDesktop && fields.length > 0 && fields.every(wellFormed)
      ? { fieldEditable: true as const }
      : {}),
    // decision-guard D8: the host's guard held it — the person's on every host.
    // Its one bounded reason line only from a host trusted with the session's
    // switch: a pod's words never wear the «Guardrail» label (review F4).
    ...(update.guard !== undefined
      ? {
          guard:
            trustedHostGuard && update.guard.reason !== undefined
              ? { reason: update.guard.reason.slice(0, 200) }
              : {},
        }
      : {}),
    ...(placeholder !== undefined || send !== undefined
      ? {
          reply: {
            ...(placeholder !== undefined ? { placeholder } : {}),
            ...(send !== undefined ? { send } : {}),
          },
        }
      : {}),
  };
}

/**
 * Which offered option one answer means (generic-ask-wire Design 4), among the
 * options this client can draw; `undefined` = none (nothing is sent).
 *
 * - `response.optionId` (a surface chose explicitly): that option, if offered
 *   and drawable — the ONLY way to a `danger` option.
 * - Otherwise the answer of a surface that draws nothing (auto-accept, the
 *   relay, a notification's Reply, a broker default), never reaching a danger
 *   option: a refusal with words → the reply option; a refusal → the quick
 *   deny; an approval → the quick allow. A `choice` or `scope: "session"`
 *   without an id selects nothing: it is never turned into another approval.
 */
export function optionFor(
  options: readonly PermissionOption[],
  response: PermissionResponse,
  withWords: boolean,
): PermissionOption | undefined {
  const drawn = options.filter(drawable);
  if (response.optionId !== undefined) {
    return drawn.find((o) => o.optionId === response.optionId);
  }
  if (!response.allowed) {
    const reply = drawn.find((o) => o.danger === undefined && o.role === "reply");
    return withWords ? reply : quickOf(drawn, "deny");
  }
  if (response.choice !== undefined || response.scope === "session") {
    return undefined;
  }
  // THE quick allow (generic-ask D6): never by order, none when ambiguous.
  return quickOf(drawn, "allow");
}

/** What an answer that selected nothing asked for, by name (the `unoffered` report). */
function intentOf(response: PermissionResponse): string {
  return response.optionId ?? (response.allowed ? "allow" : "deny");
}

/** The local request the daemon's gate built, rebuilt from the event. */
export function toPermissionRequest(
  update: AskUpdate,
  /**
   * Whether a plain tool needs arguments, from the tool schemas this laptop
   * knows (`laptopToolArguments` in `@tentacle/tools`, injected by the CLI).
   * Not told (the default, e.g. the phone) → `"unknown"`: fail closed.
   */
  toolArguments: (tool: string) => ToolArgumentsNeed = () => "unknown",
): PermissionRequest {
  // The laptop's own floor (generic-ask D5): the kind is the TOOL's, never the
  // wire's `kind`, so auto-accept never answers these whatever a daemon says —
  // a remote agent's question is `question` by its fixed tool (OD1).
  const kind = kindOfTool(update.tool);
  return {
    ...(kind !== undefined ? { kind } : {}),
    // WHY a browser action always asks (docs/feat/browser-ask-switch.md D1):
    // display only, and only a browser ask may carry it — a pod cannot label an
    // ordinary ask, and no decision reads the value.
    ...(update.tool === BROWSER_ACTION_TOOL && typeof update.browserHard === "string"
      ? { browserHard: update.browserHard }
      : {}),
    tool: update.tool,
    level: "ask",
    title: update.title,
    ...(update.explanation ? { detail: update.explanation } : {}),
    input: {},
    // The daemon's bounded arguments, for the decision guard ONLY
    // (docs/fix/guard-sees-full-action.md D5): taken only for a plain tool ask
    // by THIS laptop's tool table (a pod's `args` on a kinded ask are ignored,
    // F2), re-bounded by the total `wireArgs` (F4). `input` stays `{}`: no rule
    // ever reads them.
    ...guardArgsField(kind, update.args, () => toolArguments(update.tool)),
    ...(update.suggestion ? { suggestion: { prefix: update.suggestion.prefix } } : {}),
    ...(update.reply ? { reply: { maxChars: update.reply.maxChars } } : {}),
    // Only a person answers (docs/feat/generic-ask-quick.md Design 5, OD4):
    // the daemon said so (a kind this build may not know), or there is no
    // drawable quick allow for auto-accept to send. Both only ask MORE, so a
    // pod's flag can never make the laptop answer (same rule as the kinds).
    ...(update.human === true || quickOf(update.options.filter(drawable), "allow") === undefined
      ? { human: true as const }
      : {}),
  };
}

/**
 * The guard-only arguments of a wire ask (D5, code review round 2):
 * - a kinded ask → none (its scope fills its own facts; a pod's `args` are
 *   ignored, F2 of the plan review);
 * - `args` present → re-bounded by `wireArgs`, which turns anything that
 *   cannot be carried whole into the marked placeholder (F2);
 * - `args` ABSENT (an older daemon) on a tool that needs arguments, or one
 *   this laptop does not know → the placeholder too: the guard would decide on
 *   the title alone, so the person decides. A tool whose schema accepts `{}`
 *   keeps no `guardArgs` and still reaches the guard.
 */
function guardArgsField(
  kind: string | undefined,
  args: unknown,
  need: () => ToolArgumentsNeed,
): { guardArgs?: unknown } {
  if (kind !== undefined) return {};
  if (args !== undefined) return { guardArgs: wireArgs(args) };
  return need() === "none" ? {} : { guardArgs: omittedArgs() };
}

export class PermissionRouter {
  private current: Entry | null = null;
  private queue: Entry[] = [];
  /**
   * This client's daemon controls the PERSON's own desktop (a §7 TRUST bit,
   * `RemoteClientOptions.hostDesktop`): the one place a field `value` may be
   * built. Defaults to false, so a pod's client never sends one.
   */
  private readonly hostDesktop: boolean;
  /**
   * This client's daemon shares the session's switch (a §7 TRUST bit,
   * `RemoteClientOptions.sharedAutoAccept`: the worker, `serve`): only then is a
   * host-held ask's reason shown (decision-guard D8). Defaults to false (a pod).
   */
  private readonly trustedHostGuard: boolean;
  /** `toPermissionRequest`'s `toolArguments` (default: every tool `"unknown"`). */
  private readonly toolArguments: (tool: string) => ToolArgumentsNeed = () => "unknown";

  constructor(
    options: {
      readonly hostDesktop?: boolean;
      readonly trustedHostGuard?: boolean;
      readonly toolArguments?: (tool: string) => ToolArgumentsNeed;
    } = {},
  ) {
    this.hostDesktop = options.hostDesktop === true;
    this.trustedHostGuard = options.trustedHostGuard === true;
    if (options.toolArguments !== undefined) this.toolArguments = options.toolArguments;
  }
  /** Per session: every request the daemon said is settled (replay dedupe). */
  private readonly resolvedIds = new Map<string, Set<string>>();
  /**
   * Per session: requests answered here whose `permission_resolved` has not
   * arrived yet (the answer may still be in flight, or held while the link is
   * down). A replay that re-offers one is not a second dialog.
   */
  private readonly answeredIds = new Map<string, Set<string>>();

  /**
   * A `permission_request` arrived (live or replayed). `turnId`: the turn the
   * stream raised it in; a background child's ask names its own `turnId`, which
   * wins. Kept until it is asked.
   */
  request(sessionId: string, update: AskUpdate, turnId: string | null = null): RouterAction[] {
    const id = update.requestId;
    // An ask the host answers itself in this same tick (docs/fix/ask-flash.md):
    // no approval UI — it would only flash. Not marked resolved: its own
    // `permission_resolved`, which follows at once, does that.
    if (update.autoAnswer !== undefined) {
      return [];
    }
    if (
      is(this.current, sessionId, id) ||
      this.queue.some((e) => is(e, sessionId, id)) ||
      this.resolvedIds.get(sessionId)?.has(id) ||
      this.answeredIds.get(sessionId)?.has(id)
    ) {
      return [];
    }
    // A background child's ask names its SPAWNING turn: it may arrive outside
    // any turn, or inside an unrelated one (the stream's would be wrong).
    this.queue.push({ sessionId, update, turnId: update.turnId ?? turnId });
    return this.next();
  }

  /** A `permission_resolved` arrived: close its dialog (display-only). */
  resolved(sessionId: string, requestId: string): RouterAction[] {
    let ids = this.resolvedIds.get(sessionId);
    if (!ids) {
      ids = new Set();
      this.resolvedIds.set(sessionId, ids);
    }
    ids.add(requestId);
    this.answeredIds.get(sessionId)?.delete(requestId);
    if (is(this.current, sessionId, requestId)) {
      this.current = null;
      return [{ kind: "abort", sessionId, requestId }, ...this.next()];
    }
    this.queue = this.queue.filter((e) => !is(e, sessionId, requestId));
    return [];
  }

  /** The local prompt for this request returned. */
  answered(sessionId: string, requestId: string, response: PermissionResponse): RouterAction[] {
    const entry = this.current;
    if (!entry || !is(entry, sessionId, requestId)) {
      return []; // withdrawn meanwhile: its answer must not be sent
    }
    this.current = null;
    return [...this.decide(entry, response), ...this.next()];
  }

  /**
   * The asks this router is HOLDING for a session: the one on screen and the
   * queued ones, oldest first. Read-only and display-only — a caller may look
   * (to name an ask it means to settle, or to show what is waiting), never
   * decide from it: `answerById` re-validates everything (N1).
   */
  heldIds(sessionId: string): readonly string[] {
    const ids: string[] = [];
    const current = this.current;
    if (current?.sessionId === sessionId) {
      ids.push(current.update.requestId);
    }
    for (const entry of this.queue) {
      if (entry.sessionId === sessionId) {
        ids.push(entry.update.requestId);
      }
    }
    return ids;
  }

  /**
   * An answer given OUTSIDE the prompt (docs/feat/mobile-notifications.md
   * Design 5, owner decision 8: Approve / Deny / Reply from a notification).
   * The ask is settled whether or not it is the one on screen, and no broker
   * requester is involved: the phone's notification path never shows a prompt,
   * so `answered` (which accepts only `current`) cannot serve it.
   *
   * - `current`: the same validation as `answered`, plus an `abort` for the
   *   open prompt — its late `DISMISSED` then finds nothing to settle (the
   *   "withdrawn meanwhile" branch of `answered`), so no second answer is sent.
   * - queued: dropped from the queue and settled the same way.
   * - unknown / already resolved / already answered here: `[]` (nothing is
   *   sent: a stale notification must never decide anything).
   */
  answerById(sessionId: string, requestId: string, response: PermissionResponse): RouterAction[] {
    const entry = this.current;
    const isCurrent = is(entry, sessionId, requestId);
    const queued = isCurrent ? undefined : this.queue.find((e) => is(e, sessionId, requestId));
    const held = isCurrent ? entry : queued;
    if (!held) {
      return [];
    }
    const decided = this.decide(held, response);
    if (!decided.some((a) => a.kind === "send")) {
      // Nothing was sent (an unoffered option, a reply the daemon takes
      // nowhere, a withdrawn/no decision): the ask stays HELD — still pending
      // daemon-side, so the sheet (or a later tap) must still be able to answer
      // it. A stale notification settles nothing.
      return decided;
    }
    if (isCurrent) {
      this.current = null;
      // The prompt on screen (if any) is withdrawn: its late `DISMISSED` then
      // finds nothing to settle (`answered`'s withdrawn branch), so no second
      // answer is sent.
      return [{ kind: "abort", sessionId, requestId }, ...decided, ...this.next()];
    }
    this.queue = this.queue.filter((e) => e !== queued);
    return decided;
  }

  /**
   * What one answer means for one held request: nothing (a withdrawn prompt, or
   * an outcome that is no decision), the refusal to send it (`unoffered`,
   * `unreplyable`), or the `send` — the person's reply only where the daemon
   * takes one. Shared by `answered` (the prompt) and `answerById` (a
   * notification), so both validate a decision the same way.
   */
  private decide(entry: Entry, response: PermissionResponse): RouterAction[] {
    const { sessionId } = entry;
    const requestId = entry.update.requestId;
    if (response.dismissed) {
      return [];
    }
    const update = entry.update;
    // A reply goes only with a refusal (an approval's is ignored). Blank once
    // normalized: a plain No (owner Q2). Clamped to the ask's own bound, never
    // above the wire's ceiling (a question's answer: 4000; a refusal's: 2000).
    const message =
      !response.allowed && response.message !== undefined
        ? normalizeAskReply(response.message, update.reply?.maxChars ?? Number.POSITIVE_INFINITY)
        : null;
    const target = optionFor(update.options, response, message !== null);
    if (target === undefined) {
      // Nothing this client can draw means this answer (D4 «nothing
      // drawable»): nothing is sent, the ask stays held and pending.
      if (message !== null && response.optionId === undefined) {
        return [{ kind: "unreplyable", sessionId, requestId }];
      }
      return [{ kind: "unoffered", sessionId, requestId, optionId: intentOf(response) }];
    }
    const optionId = target.optionId;
    // Words ride the reply option only, and only where the daemon takes them.
    if (message !== null && (target.role !== "reply" || !update.reply)) {
      return [{ kind: "unreplyable", sessionId, requestId }];
    }
    // The person's own number, and ONLY where this daemon controls this
    // laptop's desktop (d4c OD2): a pod-originated ask may never buy more than
    // the default, so without the bit the field is not even offered and a
    // surface that forged one changes nothing here. Sent only to a `field`
    // option; a non-integer, or one outside its bounds, is left off (= the
    // default) rather than sent and refused.
    const field = target.field;
    const picked = response.value;
    const value =
      this.hostDesktop &&
      field !== undefined &&
      wellFormed(field) &&
      picked !== undefined &&
      fieldTakes(field, picked)
        ? picked
        : undefined;
    const answeredIds = this.answeredIds.get(sessionId);
    if (answeredIds?.has(requestId)) {
      return []; // already answered here: a duplicate tap decides nothing
    }
    let answered = answeredIds;
    if (!answered) {
      answered = new Set();
      this.answeredIds.set(sessionId, answered);
    }
    answered.add(requestId);
    return [
      {
        kind: "send",
        sessionId,
        requestId,
        optionId,
        ...(message !== null ? { message } : {}),
        ...(value !== undefined ? { value } : {}),
      },
    ];
  }

  /**
   * An answer could not be delivered (not "answered elsewhere": a real
   * failure): the request may still be pending daemon-side, so a later replay
   * must offer it again.
   */
  answerFailed(sessionId: string, requestId: string): void {
    this.answeredIds.get(sessionId)?.delete(requestId);
  }

  /** The session ended (`session_closed`): its prompts can no longer be answered. */
  sessionClosed(sessionId: string): RouterAction[] {
    this.resolvedIds.delete(sessionId);
    this.answeredIds.delete(sessionId);
    this.queue = this.queue.filter((e) => e.sessionId !== sessionId);
    const entry = this.current;
    if (entry?.sessionId === sessionId) {
      this.current = null;
      return [{ kind: "abort", sessionId, requestId: entry.update.requestId }, ...this.next()];
    }
    return [];
  }

  /**
   * The session was resynced: keep only the requests the replay re-offers
   * (`ids`), withdraw the rest — answered or cancelled while this client was
   * away, or minted by a previous incarnation of the session (a `serve`
   * restart re-asks under a fresh id). The kept ones are deduped when the
   * replay re-offers them, so their dialog is not shown twice.
   */
  retainOnly(sessionId: string, ids: readonly string[]): RouterAction[] {
    const keep = (e: Entry): boolean =>
      e.sessionId !== sessionId || ids.includes(e.update.requestId);
    this.queue = this.queue.filter(keep);
    const answered = this.answeredIds.get(sessionId);
    for (const id of answered ?? []) {
      if (!ids.includes(id)) answered?.delete(id); // gone: nothing left to dedupe
    }
    const entry = this.current;
    if (entry && !keep(entry)) {
      this.current = null;
      return [{ kind: "abort", sessionId, requestId: entry.update.requestId }, ...this.next()];
    }
    return [];
  }

  /** The connection closed: nothing can be answered on it (a re-attach replays). */
  connectionClosed(): RouterAction[] {
    this.queue = [];
    this.answeredIds.clear();
    const entry = this.current;
    this.current = null;
    return entry
      ? [{ kind: "abort", sessionId: entry.sessionId, requestId: entry.update.requestId }]
      : [];
  }

  private next(): RouterAction[] {
    if (this.current !== null) {
      return [];
    }
    const entry = this.queue.shift();
    if (!entry) {
      return [];
    }
    this.current = entry;
    // A remote question raised inside a workflow step keeps its run
    // attribution (docs/fix/a2a-question-workflow-label.md).
    const workflow = entry.update.workflow;
    return [
      {
        kind: "prompt",
        sessionId: entry.sessionId,
        requestId: entry.update.requestId,
        request: toPermissionRequest(entry.update, this.toolArguments),
        ask: askViewOf(entry.update, this.hostDesktop, this.trustedHostGuard),
        ...(entry.turnId !== null ? { turnId: entry.turnId } : {}),
        toolCallId: entry.update.toolCallId,
        ...(entry.update.agent
          ? {
              // Forgeable by a pod: bounded, stripped, display only.
              agent: {
                type: progressText(entry.update.agent.type),
                description: progressText(entry.update.agent.description),
                ...(entry.update.agent.id !== undefined
                  ? { id: progressText(entry.update.agent.id) }
                  : {}),
              },
            }
          : {}),
        ...(workflow
          ? {
              workflow: {
                name: progressText(workflow.name),
                ...(workflow.runId !== undefined ? { runId: progressText(workflow.runId) } : {}),
                ...(workflow.stepId !== undefined ? { stepId: progressText(workflow.stepId) } : {}),
                // A pod's number: only finite ones go on (the wire may not bound them).
                ...(Number.isFinite(workflow.index) ? { index: workflow.index } : {}),
                ...(Number.isFinite(workflow.count) ? { count: workflow.count } : {}),
              },
            }
          : {}),
        ...(entry.update.askedOn !== undefined && entry.update.askedOn.length > 0
          ? {
              askedOn: entry.update.askedOn
                .map((label) => progressText(label))
                .filter((l) => l !== ""),
            }
          : {}),
        ...(entry.update.preview !== undefined ? { preview: entry.update.preview } : {}),
      },
    ];
  }
}
