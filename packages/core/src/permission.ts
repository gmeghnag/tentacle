/**
 * Permission contract.
 *
 * Tools declare a `PermissionLevel` (see `tool.ts`); an `"ask"` tool must be
 * authorized before it runs. The authorization is produced by a
 * `PermissionRequester` — in the interactive TUI that is a prompt to the user;
 * headless callers use `allowAll`/`denyAll`.
 *
 * `PermissionBroker` lets the requester be swapped at runtime: the agent is wired
 * to the broker up front, and the TUI attaches its interactive requester once it
 * has mounted (restoring the default on unmount). On the RPC path the broker is
 * built with `holdUntilSet`, so "no requester yet" queues instead of approving.
 */
import { type PermissionOption, PermissionReplyTextSchema } from "@tentacle/protocol";
import type { AskChoice } from "./ask-choices.ts";
import type { PermissionLevel } from "./tool.ts";

/**
 * A valid reply text (docs/feat/permission-reply.md), by the wire's own
 * `PermissionReplyTextSchema` — the one source of its bounds, so a store that
 * mirrors the wire (the laptop's session store) never restates them.
 */
export function isPermissionReplyText(value: unknown): value is string {
  return PermissionReplyTextSchema.safeParse(value).success;
}

/**
 * The wire `tool` of a `workflow_approve` ask (docs/feat/agent-workflows.md D2/D3):
 * the daemon raises it, the client maps it back to `kind: "workflow_approve"`.
 */
export const WORKFLOW_APPROVE_TOOL = "workflow_approve";

/**
 * The wire `tool` of a browser action ask (docs/feat/browser-inspect.md B5 §5):
 * a `browser_*` tool raises it from inside its call, after the extension
 * reported what the click / typing / navigation would do; the client maps it
 * back to `kind: "browser_action"`.
 */
export const BROWSER_ACTION_TOOL = "browser_action";

/**
 * The wire `tool` of a desktop action ask (docs/feat/desktop-control.md,
 * slice D0): a keystroke, click, capture or window action on the user's OWN
 * desktop; the client maps it back to `kind: "desktop_action"`. Never
 * auto-accepted and never answered by an external caller: a wrong one acts on
 * the machine the person is sitting at.
 */
export const DESKTOP_ACTION_TOOL = "desktop_action";

/**
 * The wire `tool` of the ask to use a remote agent the MODEL proposed
 * (docs/feat/a2a-client.md C11): the client maps it back to `kind:
 * "agent_add"`, which auto-accept never answers (a model-supplied URL may come
 * from injected text).
 */
export const A2A_ADD_AGENT_TOOL = "a2a_add_agent";

/**
 * The wire `tool` of a remote agent's QUESTION to the person
 * (docs/feat/generic-ask-questions.md OD1): one fixed name, so the laptop's kind
 * table (`kindOfTool`) maps it back to `kind: "question"` — never auto-accepted,
 * and `owner-only` for an external caller. The agent's name rides `title`/`agent`.
 */
export const REMOTE_QUESTION_TOOL = "a2a_question";

export interface PermissionRequest {
  /**
   * What is asked (laptop-internal, never on the wire): a tool call (absent =
   * `"tool"`), whether to trust a project's hooks (`"hooks_trust"`,
   * docs/feat/hooks-project-trust.md) — or whether to move this session to
   * another target (`"session_hop"`, docs/feat/session-hop.md D6/D9). A
   * `hooks_trust` is never answered by auto-accept. A `session_hop` is answered
   * ONLY when `hopAuto` is set (docs/feat/session-hop-ux OD4). A
   * `workflow_approve` (a workflow's hash approval, or its `approve` step —
   * docs/feat/agent-workflows.md D2/D3) is NEVER answered by auto-accept.
   * A `browser_action` (acting AS the user on the web) IS answered by it unless
   * the browser scope marked it `human` — its hard set: payment clicks and
   * secret fields (docs/feat/browser-asks-simplify.md D1, owner 2026-12-22).
   * A `question` is a remote agent asking the PERSON (docs/feat/a2a-client.md
   * C6): its answer is `{allowed: true, message: <text>}`, `allowed: false` =
   * skipped — a human's text, never auto-accepted. An `agent_add` approves a
   * remote agent the model proposed (C11): once-only, never auto-accepted. An
   * `app_publish` puts a page on the PUBLIC internet
   * (docs/feat/session-apps-publish.md D3): once-only, never auto-accepted. A
   * `container_preview` makes a container's port viewable by the paired devices
   * (docs/feat/container-apps-devices.md OD2): once-only, never auto-accepted.
   * A `container_share` puts a container's port on the INTERNET
   * (docs/feat/session-apps-container-ports.md OD1): once-only, never
   * auto-accepted; its two approvals are a secret link and public.
   * A `desktop_action` (a keystroke, click, capture or window action on the
   * person's own desktop, docs/feat/desktop-control.md) is once-only and never
   * auto-accepted either.
   */
  readonly kind?:
    | "tool"
    | "hooks_trust"
    | "session_hop"
    | "workflow_approve"
    | "browser_action"
    | "question"
    | "agent_add"
    | "app_publish"
    | "container_preview"
    | "container_share"
    | "desktop_action";
  /**
   * Slack (laptop-internal, never on the wire): this `session_hop` is one
   * auto-accept MAY answer, because the LAPTOP's own rule said so
   * (`hopAutoAcceptable`: anything but a move toward local proposed from a
   * workload). Set by `hopPromptRequest` and by nothing else — the mount gate's
   * `ask` (`mountAsk`) never sets it, so a typed hop still asks.
   *
   * It is the whole reason the single-broker invariant carries this feature: a
   * daemon cannot set it (`toPermissionRequest` rebuilds a request from an
   * allowlist), so whether a pod-originated move is waved through is decided by
   * facts only the laptop holds (AGENTS §7, "a pod is not trusted").
   */
  readonly hopAuto?: true;
  /**
   * Only a person answers this ask (process-internal, set by the client router
   * from the wire's `human`, or when no quick allow is drawable —
   * docs/feat/generic-ask-quick.md OD4): auto-accept never answers it. It only
   * ever asks MORE, so a pod setting it cannot make the laptop answer.
   */
  readonly human?: true;
  /**
   * Slack (laptop-internal, never on the wire): the ASKING SCOPE's own rule
   * already allows this ask (docs/feat/browser-asks-simplify.md R1-2) — today
   * the browser tools, for an act on a site the person allowed for this session.
   * Generic: the hosting daemon learns no site and holds no scope state; after
   * its WHO rule (an untrusted web principal's turn is never answered by it) it
   * honours the verdict with its quick allow (`autoRule` → `"scope"`). Never
   * with `human`. Set ONLY by the requesting tool: `toPermissionRequest`
   * never yields it and the daemon's outbound map never emits it, so a peer
   * can never set it (AGENTS §7, a pod is not trusted).
   */
  readonly scopeAllowed?: true;
  /**
   * Display only (docs/feat/browser-ask-switch.md D1): WHY this
   * `browser_action` always asks — `"payment"` (a payment-word click) or
   * `"secret"` (typing into a password / card field), any other string a newer
   * gate invents, absent when the ask is eligible. Read by NO decision, and it
   * MAY come from a pod: it only picks the words a surface shows
   * (`browserHardWords`), so a lying pod changes a label, never an answer
   * (AGENTS §7 — a pod-requested effect is gated on the laptop).
   */
  readonly browserHard?: string;
  /**
   * Slack (laptop-internal, never on the wire): this `desktop_action` ask
   * offers the 10-minute lease as a SECOND answer, so a surface shows «Allow
   * once» and «Allow 10 min» beside «Deny» (docs/feat/desktop-control-d4b.md).
   * Set iff the decision `grants` and `remember`s nothing (the daemon's
   * `desktopAskRequest`); read where the ask is built (`standardOptions`).
   */
  readonly desktopLease?: true;
  /**
   * Slack (laptop-internal, never on the wire): this `desktop_action` ask also
   * offers the session's GRANT — auto-accept's first contact with the app, or a
   * once-per-session disclosure — as its own lasting option
   * (`DESKTOP_SESSION_OPTION`, response `scope: "session"`); `allow_once` stays
   * this action only (docs/fix/desktop-ask-buttons.md). Set iff the decision
   * `remember`s. A client never derives it.
   */
  readonly desktopSession?: true;
  /**
   * Slack (laptop-internal, never on the wire): `desktopSession` is the PRESELECTED
   * option (feat/desktop-whole-pc P4 a): auto-accept's one question about an ordinary
   * app. Preselected is not quick: `y` and a lock screen's Approve stay once.
   */
  readonly desktopSessionFirst?: true;
  /**
   * Slack (laptop-internal, never on the wire): this ask also offers the
   * whole-PC consent (`choice: "whole_pc"`, feat/desktop-whole-pc D6). Set only
   * on an app's first contact, and only while the person is at this computer.
   */
  readonly desktopWholePc?: true;
  /**
   * An `app_publish` CREATE ask offers a second approval, «Allow & keep
   * updated» (`choice: "sync"`, docs/fix/apps-down-on-exit.md S4): later
   * versions of the same artifact republish themselves, in this session only.
   */
  readonly appSync?: true;
  readonly tool: string;
  readonly level: PermissionLevel;
  /** Human-readable action, e.g. "Run a shell command". */
  readonly title: string;
  /** The concrete subject, e.g. the command or file path. */
  readonly detail?: string;
  /** The validated (or best-effort parsed) tool input. */
  readonly input: unknown;
  /**
   * The arguments the decision guard is shown when `input` is not one a rule
   * may read: an ask rebuilt off the wire keeps `input: {}`, and the daemon's
   * bounded `args` land HERE (docs/fix/guard-sees-full-action.md D5). Read by
   * `askGuardQuestion` ONLY — never by auto-accept, a grant or a suggestion.
   */
  readonly guardArgs?: unknown;
  /**
   * A narrower "don't ask again" rule a session-scoped approval should create,
   * instead of whitelisting the whole tool. For shell this is a command prefix
   * (e.g. `git commit`) — only matching future commands auto-run.
   */
  readonly suggestion?: PermissionSuggestion;
  /**
   * The asker takes a reply with a refusal, up to `maxChars` (a daemon's
   * `permission_request.reply`, docs/feat/permission-reply.md). Absent: a
   * refusal carries no `message` — a frontend does not offer one.
   */
  readonly reply?: {
    readonly maxChars: number;
    /** The reply field's words, when not a refusal's (`REPLY_COPY`): a question's. */
    readonly placeholder?: string;
    readonly send?: string;
  };
  /**
   * The options this ask is answered with, each with the response it means
   * (docs/feat/generic-ask.md D2). Absent: the standard set for the request's
   * flags (`standardOptions`). The daemon checks a declared set at raise time
   * (`validateAskChoices`) and refuses the call on a bad one.
   */
  readonly options?: readonly AskChoice[];
  /**
   * A picture of what this ask acts on (a `desktop_action`'s window, captured
   * at ask time — docs/feat/desktop-control-d4.md O6). PROCESS-INTERNAL, never
   * on the wire, in the log or in the sidecar: the daemon keeps it beside the
   * pending ask, the `permission_request` frame carries only its dimensions.
   */
  readonly preview?: {
    readonly mimeType: string;
    readonly data: Uint8Array;
    readonly width: number;
    readonly height: number;
    readonly capturedAt: number;
  };
}

/** What an ask is about (`PermissionRequest.kind`; absent there = `"tool"`). */
export type PermissionKind = NonNullable<PermissionRequest["kind"]>;

/**
 * The NAME of a remembering `desktop_action` ask's LASTING option
 * (`DESKTOP_SESSION_OPTION`, `PermissionRequest.desktopSession`): the app, or
 * the disclosure, for the rest of the session. Never quick, so neither a lock
 * screen's Approve nor `y` sends it (docs/fix/desktop-ask-buttons.md).
 */
export const DESKTOP_SESSION_ALLOW_NAME = "Allow for this session";

/**
 * Which asks an EXTERNAL caller (an A2A / MCP client given a task, not the
 * owner) may ever answer, by kind (docs/feat/a2a.md, "Asks answered by the
 * caller"). `once`: its allow lasts one call — a caller may answer it, with a
 * `*_once` option only. `owner-only`: its allow lasts (a workflow file's hash
 * approval is stored for good even when the option says once; a hop moves the
 * session; hooks trust runs the repo's code) — only the owner answers, in
 * every mode. Exhaustive on purpose: a new kind does not compile until it is
 * classified here (a remote is not trusted, AGENTS §7).
 */
export const EXTERNAL_ANSWER: { readonly [K in PermissionKind]: "once" | "owner-only" } = {
  tool: "once",
  hooks_trust: "owner-only",
  session_hop: "owner-only",
  workflow_approve: "owner-only",
  // A click/type in the owner's own Chrome: only the owner ever answers it
  // (docs/feat/browser-inspect.md Q3; a remote is not trusted).
  browser_action: "owner-only",
  // A remote agent's question to the PERSON, and a new destination the model
  // proposed (docs/feat/a2a-client.md C6/C11): the owner's, in every mode.
  question: "owner-only",
  agent_add: "owner-only",
  // A public disclosure of the owner's content (session apps D3).
  app_publish: "owner-only",
  // Exposing a running container's port (container-apps-devices OD2).
  container_preview: "owner-only",
  // Putting it on the internet (session-apps-container-ports OD1).
  container_share: "owner-only",
  // A keystroke/click on the owner's own desktop (desktop-control D0): the
  // owner's alone, in every mode (a remote is not trusted, AGENTS §7).
  desktop_action: "owner-only",
};

/** May an external caller answer an ask of this kind? `undefined` = not known = never (fail-closed). */
export function externalMayAnswer(kind: PermissionKind | undefined): boolean {
  return kind !== undefined && EXTERNAL_ANSWER[kind] === "once";
}

export interface PermissionSuggestion {
  /** A shell command prefix, e.g. `npm run` — future commands with it auto-run. */
  readonly prefix: string;
}

/** How long an approval lasts. `session` is remembered; `once` is not. */
export type PermissionScope = "once" | "session";

export interface PermissionResponse {
  readonly allowed: boolean;
  /**
   * The option id a surface chose explicitly (process-internal: the router
   * sends it as is, if the ask offered it and the client can draw it). Absent:
   * a bare allow / deny means the quick one, a refusal with words the reply one;
   * a bare `choice` or `scope: "session"` approval selects nothing.
   */
  readonly optionId?: string;
  readonly scope?: PermissionScope;
  /**
   * The person's explicit choice among approvals that differ in more than
   * `scope`. `public`: a `container_share` meant for anyone with the address —
   * an approval without it is the secret link
   * (docs/feat/session-apps-container-ports.md, owner answer 2). `lease`: a
   * `desktop_action` grant ask's «Allow 10 min» — the only approval that opens
   * the control lease; an approval without it is «Allow once», this action
   * only (docs/feat/desktop-control-d4b.md). `whole_pc`: every app, while the
   * person is at this computer, for 30 min (feat/desktop-whole-pc D6). `site`:
   * a `browser_action`'s «Allow on <site> for this session» — the browser
   * tools remember the ask's sites (docs/feat/browser-asks-simplify.md D2).
   */
  readonly choice?: "public" | "lease" | "sync" | "whole_pc" | "site";
  /**
   * The number the person picked with a `field` option (the desktop lease's
   * minutes, `choice: "lease"`; docs/feat/desktop-control-d4c.md). Absent = the
   * field's default. A surface sets it only where its view says
   * `fieldEditable`; the client drops it otherwise, and core clamps it again
   * (`leaseDurationMs`).
   */
  readonly value?: number;
  /**
   * No human decision was made: the prompt was withdrawn (its signal aborted)
   * or torn down (the TUI unmounted). A gate treats it as `allowed: false`; an
   * RPC client sends NOTHING for it — the request stays pending daemon-side.
   */
  readonly dismissed?: true;
  /**
   * No human could be asked, and why (e.g. the client cannot show a
   * permission request): a refusal the model is told about, never a decision
   * the user made (docs/feat/protocol-v10-forward-compat.md).
   */
  readonly reason?: string;
  /**
   * The person's reply with a refusal (only with `allowed: false`, only for a
   * request with `reply`): the model gets it with the denial
   * (docs/feat/permission-reply.md). Ignored on an approval — except for a
   * `question` ask, whose ANSWER it is, with `allowed: true`
   * (docs/feat/a2a-client.md C6).
   */
  readonly message?: string;
  /**
   * Set by a requester whose answer carries `message` (process-internal,
   * never on the wire): the runtime calls it once if that answer did NOT
   * reach the asker (settled elsewhere first, the session lost, a failed
   * send) — so the person's words are handed back, never lost silently.
   * `cause` says why, so the person is told the truth (`AnswerLostCause`).
   */
  readonly onAnswerLost?: (cause: AnswerLostCause) => void;
  /**
   * Answered by AUTO-ACCEPT, not by a human (process-internal, never on the wire):
   * no prompt was shown, so the outcome line must say so — that is OD4's "logged
   * allow-once". Only the TUI's own requester sets it
   * (`permission-ui.ts`), and only on the branch that skipped the dialog.
   */
  readonly auto?: true;
}

/**
 * Why an answer with a reply did not reach the asker:
 * - `settled`: the request was no longer pending (answered elsewhere, or
 *   withdrawn) — the agent got another answer, not this one;
 * - `unreplyable`: the asker takes no reply (an older daemon) — nothing sent;
 * - `session-lost`: the session was lost mid-send — it MAY have arrived;
 * - `failed`: the send failed — not delivered.
 */
export type AnswerLostCause = "settled" | "unreplyable" | "session-lost" | "failed";

/**
 * What a surface draws an ask from (docs/feat/generic-ask-phone.md OD1): the
 * options the client can draw, in the daemon's order. Display only, and
 * process-internal: the answer is re-checked against the held update by the
 * router, so nothing here is an authorization.
 */
export interface AskView {
  readonly options: readonly PermissionOption[];
  /** Options this build cannot draw (generic-ask D4). */
  readonly undrawn: number;
  /** The reply field's words, when the update carries them. */
  readonly reply?: { readonly placeholder?: string; readonly send?: string };
  /**
   * This laptop lets the person change an option's number: its daemon controls
   * this laptop's desktop (`hostDesktop`) and every offered field is well
   * formed. Never set for a pod (AGENTS §7).
   */
  readonly fieldEditable?: true;
  /**
   * The HOST's decision guard already held this ask for the person
   * (docs/feat/decision-guard.md D3, D8): a surface shows the reason line and
   * never guards it again. Display only.
   */
  readonly guard?: { readonly reason?: string };
}

export interface PermissionRequestOptions {
  /**
   * The ask's options, for a surface to draw (generic-ask-phone OD1). Absent: a
   * local request, drawn from its own `askOptions`. Never on the wire.
   */
  readonly ask?: AskView;
  /** Aborted when the request is withdrawn (answered elsewhere, its turn cancelled). */
  readonly signal?: AbortSignal;
  /**
   * Aborted when the ASKER withdraws the prompt itself, to ask it again
   * (docs/feat/subagent-detach.md: a foreground child's open ask is withdrawn
   * and re-asked as `sa-N` when the child moves to the background). It settles
   * the request like `signal` does, but the difference matters to the asker:
   * a `cancelled` outcome caused by THIS one is `dismissed`, never a decision.
   * Process-internal, like `signal`: never on the wire.
   */
  readonly withdraw?: AbortSignal;
  /**
   * The OTHER devices this ask was also raised to, by their declared labels
   * (`ClientInfo.host`, docs/feat/session-auto-accept.md D7). Display only —
   * nothing decides on it — and it still names THIS device: a surface drops its
   * own label (see `otherDevicesAsked`). Absent: the daemon named nobody.
   */
  readonly askedOn?: readonly string[];
  /**
   * A remote ask has a picture of its window, pulled by `requestId` with
   * `session/desktop_thumbnail` while it is pending (desktop-control-d4 O6).
   * The dimensions only.
   */
  readonly preview?: { readonly width: number; readonly height: number };
  /**
   * The remote turn the request was raised in, by the stream's brackets
   * (laptop-internal, never on the wire, like `signal`). A frontend tells its
   * own turns from another device's with it (auto-accept answers only its
   * own: docs/feat/tui-foreign-turns.md). Absent: a local request.
   */
  readonly turnId?: string;
  /**
   * The call the ask is for: the asking call itself, or the parent
   * `agent_task` call of a sub-agent. DISPLAY-ONLY: the daemon projects it onto
   * the wire's `toolCallId` and a remote requester passes it back, only so a
   * frontend can draw the waiting row; never a decision input
   * (mobile-tool-group-live D5).
   */
  readonly toolCallId?: string;
  /**
   * The session the ask was raised in (process-internal routing, never on the
   * wire, like `signal`/`turnId`): a frontend holding MANY sessions on one
   * broker tells them apart with it (acp-adapter-daemon F2, OD1).
   */
  readonly sessionId?: string;
  /** `call`: the call asked for itself. `subagent`: a sub-agent inside call `toolCallId` asked. */
  readonly origin?: "call" | "subagent";
  /**
   * The first call of the asking call's group: the calls authorized together
   * and then run together (docs/feat/round-groups-persistence.md). A call
   * alone is its own group. Absent: the call itself. Process-internal.
   */
  readonly groupStart?: string;
  /** Which sub-agent asked (display only; set with `origin: "subagent"`). */
  readonly agent?: { readonly type: string; readonly description: string; readonly id?: string };
  /**
   * The workflow step (or run / schedule approval) the ask belongs to
   * (display only; `index` 0-based of `count` steps).
   */
  readonly workflow?: {
    readonly name: string;
    readonly runId?: string;
    readonly stepId?: string;
    readonly index?: number;
    readonly count?: number;
  };
  /**
   * The daemon's id for this ask (process-internal, never on the wire — the
   * requester is handed it with the update it came from). A surface that
   * carries the prompt across a navigation uses it to tell one ask from the
   * next (mobile: the sheet's route param, docs/feat/mobile-native-sheets.md).
   * Absent: the requester did not say (a local request).
   */
  readonly requestId?: string;
}

export type PermissionRequester = (
  req: PermissionRequest,
  options?: PermissionRequestOptions,
) => Promise<PermissionResponse>;

/** Approve everything (headless default: the caller launched the run). */
export const allowAll: PermissionRequester = async () => ({ allowed: true });

/** Refuse everything that needs approval. */
export const denyAll: PermissionRequester = async () => ({ allowed: false });

/** What a withdrawn prompt resolves to. */
export const DISMISSED: PermissionResponse = { allowed: false, dismissed: true };

/**
 * `AbortSignal.any` (Bun has it; the repo's TS lib does not declare it):
 * one signal that aborts when ANY of them does.
 */
export const anySignal = (signals: AbortSignal[]): AbortSignal =>
  (AbortSignal as unknown as { any(signals: AbortSignal[]): AbortSignal }).any(signals);

export interface PermissionBrokerOptions {
  /**
   * While no requester is set (before the first `setRequester`, or after
   * `reset()`), QUEUE requests instead of approving them with `allowAll`; the
   * next `setRequester` receives them in order. For every broker on the RPC
   * path: a daemon's request can arrive before the TUI has mounted its prompt,
   * and approving it there would be the silent auto-approve AGENTS §7 warns of.
   */
  readonly holdUntilSet?: boolean;
}

interface Held {
  readonly req: PermissionRequest;
  readonly options: PermissionRequestOptions | undefined;
  readonly resolve: (response: PermissionResponse) => void;
  readonly reject: (error: unknown) => void;
  readonly detach: () => void;
}

export class PermissionBroker {
  private requester: PermissionRequester | null;
  private readonly holdUntilSet: boolean;
  private held: Held[] = [];

  constructor(initial?: PermissionRequester, options: PermissionBrokerOptions = {}) {
    this.holdUntilSet = options.holdUntilSet === true;
    this.requester = initial ?? (this.holdUntilSet ? null : allowAll);
  }

  setRequester(requester: PermissionRequester): void {
    this.requester = requester;
    const held = this.held;
    this.held = [];
    for (const entry of held) {
      entry.detach();
      requester(entry.req, entry.options).then(entry.resolve, entry.reject);
    }
  }

  /**
   * Withdraw the requester. With `only`, withdraw ONLY that requester: a caller
   * whose release arrives late (a screen whose `session/detach` settled after a
   * NEWER screen mounted its own) must not clear the one that replaced it —
   * that is the "single broker" invariant's silent failure (every ask is held,
   * no prompt, the turn hangs). With no argument: unconditional, as the single
   * TUI prompt's unmount needs.
   */
  reset(only?: PermissionRequester): void {
    if (only !== undefined && this.requester !== only) {
      return;
    }
    this.requester = this.holdUntilSet ? null : allowAll;
  }

  request(req: PermissionRequest, options?: PermissionRequestOptions): Promise<PermissionResponse> {
    if (this.requester) {
      return this.requester(req, options);
    }
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.resolve(DISMISSED);
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        this.held = this.held.filter((h) => h !== entry);
        resolve(DISMISSED);
      };
      const entry: Held = {
        req,
        options,
        resolve,
        reject,
        detach: () => signal?.removeEventListener("abort", onAbort),
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.held.push(entry);
    });
  }
}

/**
 * Whether auto-accept may answer `req` (docs/feat/session-auto-accept.md D4).
 * Lives HERE, in `@tentacle/core`, because every surface that decides shares
 * it and they cannot share a UI: a terminal (`@tentacle/tui`), the phone
 * (`apps/mobile`, React 19 vs the TUI's 18, AGENTS §6) and the detached run's
 * relay (`@tentacle/cli`) must answer with ONE rule, or a switch would grant
 * more on one device than another.
 *
 * Never a project-hooks trust request (docs/feat/hooks-project-trust.md):
 * trusting a repo's code is a human decision, not a tool call to wave through.
 * Never a request of a turn that is not `own` — another device's turn, or (on
 * a trusted daemon) the session's own wake turn, which the session's widest
 * test accepts (docs/fix/autoaccept-wake-turns.md).
 *
 * A session-hop request: ONLY when the laptop's own rule marked it `hopAuto`
 * (docs/feat/session-hop-ux OD4, which supersedes session-hop D9). The marker is
 * set by `hopPromptRequest` from `hopAutoAcceptable` — never by a daemon (the
 * wire mapping `toPermissionRequest` never yields it, so the phone and the
 * relay can never see it set), and never for the mount gate's own `ask` — so
 * the ONE exception (a move TOWARD LOCAL proposed from a pod/container,
 * AGENTS §7) still reaches a human.
 */
export function autoApproves(req: PermissionRequest, own = true): boolean {
  return (
    own &&
    // A kind this build may not know, marked `human` by the daemon, or an ask
    // with no quick allow: a person answers (generic-ask-quick Design 4).
    req.human !== true &&
    req.kind !== "hooks_trust" &&
    // A workflow's hash approval authorises a whole sequence, and its approve
    // step is a merge/push: a human decision (docs/feat/agent-workflows.md D3).
    req.kind !== "workflow_approve" &&
    // A browser action acts AS the user on the web: answered unless the
    // browser scope marked it `human` above (its hard set, browser-asks-simplify D1).
    // A remote agent's question needs a human's text; a model-proposed remote
    // agent is a new destination (docs/feat/a2a-client.md C6/C11).
    req.kind !== "question" &&
    req.kind !== "agent_add" &&
    // Publishing a page is a public disclosure, asked every time (session apps D3).
    req.kind !== "app_publish" &&
    // Exposing a container port is asked every time (container-apps-devices OD2),
    // and the internet likewise (session-apps-container-ports OD1).
    req.kind !== "container_preview" &&
    req.kind !== "container_share" &&
    // A desktop action acts on the machine the person is sitting at, so the
    // session's auto-accept never answers it (desktop-control D0).
    req.kind !== "desktop_action" &&
    (req.kind !== "session_hop" || req.hopAuto === true)
  );
}

/**
 * The session's auto-accept switch (docs/feat/decision-guard.md D7): `off`, `on`
 * (plain auto-accept), or `guarded` — auto-accept whose every automatic yes is
 * first put to the decision guard, which may only let it through or hand it to
 * the person (D1).
 */
export type AutoAcceptMode = "off" | "on" | "guarded";

export const AUTO_ACCEPT_MODES: readonly AutoAcceptMode[] = ["off", "on", "guarded"];

/** `true` for a mode under which auto-accept answers at all (`on`, `guarded`). */
export function autoAcceptOn(mode: AutoAcceptMode): boolean {
  return mode !== "off";
}

/**
 * Who answers an ask (docs/feat/decision-guard.md D1): `"person"` — the
 * decider's prompt path; `"auto"` — its quick allow, as plain auto-accept does;
 * `"guard"` — the quick allow ONLY after the decision guard lets it through,
 * else the person (a decider with no guard client reads it as `"person"`).
 *
 * The monotonic property: eligibility is decided FIRST, by the same rules plain
 * auto-accept uses, and `guarded` only turns an `"auto"` into a `"guard"`. So
 * the guard is never consulted for an ask auto-accept would not answer, and an
 * always-`allow` guard leaves every `"person"` as it is (decision-guard.test.ts).
 *
 * `scopeAllowed`: the asking scope's own yes, already filtered by the decider's
 * WHO rule (today `autoRule`'s «not a web principal's turn»). It answers with
 * the switch off too, so it is the only path where `off` is not `"person"`.
 */
export function autoVerdict(
  req: PermissionRequest,
  own: boolean,
  mode: AutoAcceptMode,
  scopeAllowed = false,
): AutoVerdict {
  if (scopeAllowed && req.human !== true) {
    return mode === "guarded" ? "guard" : "auto";
  }
  if (mode === "off" || !autoApproves(req, own)) {
    return "person";
  }
  return mode === "guarded" ? "guard" : "auto";
}

export type AutoVerdict = "person" | "auto" | "guard";

/**
 * Shift+Tab's cycle (docs/feat/decision-guard.md D10): `off → on → guarded → off`
 * where this client can offer the guard, else `off ↔ on` (a `guarded` it cannot
 * guard goes to `off`, never to `on`).
 */
export function nextAutoAcceptMode(mode: AutoAcceptMode, canGuard: boolean): AutoAcceptMode {
  if (mode === "off") return "on";
  if (mode === "on") return canGuard ? "guarded" : "off";
  return "off";
}

/**
 * The wire's `human` marker (`daemon/src/permission-map.ts`): an ask no
 * auto-accept may answer — the same eligibility `autoVerdict` applies first.
 */
export function wireHuman(req: PermissionRequest): boolean {
  return !autoApproves(req);
}

/**
 * The words a hard browser ask's reason shows (docs/feat/browser-ask-switch.md
 * D1): «payment» / «password or card» for the reasons this build knows and
 * «a sensitive action» for any other — a newer (or older) daemon's word is
 * never shown raw and never refuses. `null` = not a hard ask: the caller
 * renders no row.
 */
export function browserHardWords(reason: string | undefined | null): string | null {
  if (reason === "payment") return "payment";
  if (reason === "secret") return "password or card";
  if (typeof reason === "string" && reason !== "") return "a sensitive action";
  return null;
}

/**
 * An ask answered allow-once or deny only, on every surface: a workflow's
 * approval (a merge) is one human decision, as is a model-proposed remote agent (session-only,
 * docs/feat/a2a-client.md C11), and every publish of a public page (session
 * apps D3). The daemon offers exactly these options (`permissionOptions`), so a
 * surface offering "always" would be refused.
 */
export function onceOnlyAsk(req: PermissionRequest): boolean {
  return (
    req.kind === "workflow_approve" ||
    req.kind === "agent_add" ||
    req.kind === "app_publish" ||
    req.kind === "container_preview" ||
    req.kind === "container_share" ||
    req.kind === "desktop_action"
  );
}

/**
 * Is a request of MY turn? `owns`: the session's own-vs-foreign test, absent
 * when no session decides (a local one: every request is mine). Under a
 * session that decides, a request with no turn is not known to be mine.
 *
 * Feed it the WIDEST test the session offers — `autoAcceptTest` picks
 * `autoAcceptsTurn` over `ownsTurn` when both exist
 * (docs/fix/autoaccept-wake-turns.md A5).
 */
export function ownRequest(
  turnId: string | undefined,
  owns: ((turnId: string) => boolean) | undefined,
): boolean {
  if (!owns) {
    return true;
  }
  return turnId !== undefined && owns(turnId);
}

/**
 * The OTHER devices an ask was also raised to ("Also asked on <computer>",
 * docs/feat/session-auto-accept.md D7): the daemon's `askedOn` with ONE copy of
 * this device's own label removed — a surface says what its siblings are asked,
 * never what it is itself. `own`: this device's own `ClientInfo.host`, absent
 * when it did not name itself (a pod-side client), and then nothing is dropped.
 * Display only, and still untrusted text: the caller bounds and sanitizes each
 * label before it shows one.
 */
export function otherDevicesAsked(
  askedOn: readonly string[] | undefined,
  own: string | undefined,
): readonly string[] {
  if (askedOn === undefined) {
    return [];
  }
  if (own === undefined) {
    return askedOn;
  }
  let dropped = false;
  return askedOn.filter((label) => {
    if (!dropped && label === own) {
      dropped = true;
      return false;
    }
    return true;
  });
}
