/**
 * Permissions as session state (docs/feat/permission-events.md).
 *
 * When a tool call requires approval, the daemon SUSPENDS the turn and streams
 * a `permission_request` update to every attached client (replayed on attach
 * while it is pending). Any client that opened the session answers with
 * `session/resolve_permission`; the first valid answer wins and every client
 * gets `permission_resolved`, which closes its dialog. There is no timeout: a
 * request ends only by an answer or by its turn being cancelled/closed
 * (`cancelled`) — never by a socket or a clock.
 *
 * - `requestId` is a fresh nonce per ask (never derived from the tool call,
 *   the turn or a counter): a late answer to an old request can never bind to
 *   a new one. Clients treat it as opaque.
 * - `PermissionNotPending`: the session exists but the request is not pending
 *   (answered elsewhere, cancelled, never issued, or from before a restart).
 *   No side effect; the winning outcome arrives as `permission_resolved`. An
 *   option that was not offered is `InvalidParams`, and the request STAYS
 *   pending — a malformed answer is never a denial.
 * - `permission_resolved` is display-only for a client: it never answers,
 *   records or pre-approves anything (a pod daemon is not trusted).
 *
 * An option says what it MEANS in typed fields (docs/feat/generic-ask.md D1):
 * `role` (`allow` / `deny` / `reply`), `lasting` (the daemon remembers a rule),
 * `quick` (THE narrow answer of its role), `danger`, `field`. Its `optionId`
 * is opaque to a client: the DAEMON maps the chosen id back to a decision.
 *
 * **Must-understand rule (D4).** Payloads are strip schemas, so an option field
 * an older client does not know is silently DROPPED — harmless for display,
 * fail-open for a safety flag. So any new option field that changes what an
 * answer DOES must also be named in that option's `requires`; a client that
 * does not know a name there never draws (never sends) that option. The key
 * set below is pinned by a test (`permission.test.ts`, the tripwire).
 *
 * A reply with a refusal (docs/feat/permission-reply.md): a request carrying
 * `reply` accepts a `message` with its `reply`-role option only; the daemon
 * hands it to the model with the denial. A message on any other option is
 * `InvalidParams` (the request stays pending). `permission_resolved` never
 * carries the text. Likewise `value` comes only with a `field` option, inside
 * that field's bounds.
 *
 * A remote agent's question to the person is an ORDINARY ask
 * (docs/feat/generic-ask-questions.md): `kind: "question"` under the fixed
 * tool `a2a_question`, with a quick-deny Skip and a reply-role Answer…; the
 * answer is the `message` that comes with that reply option.
 */
import { z } from "zod";
import { AskReplyTextSchema } from "./permission-reply.ts";
import { SessionIdSchema } from "./session.ts";

/**
 * One option of an ask (see the module comment). No `.max()` and no enum
 * anywhere: this rides a BLOCKING update, so an unknown `role` or a long value
 * must never make it unparseable — a client does not draw what it does not know.
 */
export const PermissionOptionSchema = z.object({
  optionId: z.string().min(1),
  /** The label, written by the daemon; a client bounds and sanitizes it. */
  name: z.string(),
  /** `allow` | `deny` | `reply`; anything else is not drawn. */
  role: z.string(),
  /** Remembered beyond this ask (a session rule, «keep updated»). */
  lasting: z.boolean().optional(),
  /** THE narrow answer of its role: lock screen, notification, caller, auto-accept. */
  quick: z.boolean().optional(),
  /** The accent / preselected one (ignored on deny, lasting, danger). */
  primary: z.boolean().optional(),
  /** Chosen only through an explicit confirmation step. */
  danger: z.object({ risk: z.string(), confirm: z.string().optional() }).optional(),
  /**
   * A number the person picks with this option (`value` on the answer).
   * `choices`: the only values it takes, picked and never typed; the `name` then
   * says the scope without the number, so such an option `requires` "field-choices".
   */
  field: z
    .object({
      kind: z.string(),
      min: z.number(),
      max: z.number(),
      default: z.number(),
      unit: z.string(),
      choices: z.array(z.number()).optional(),
    })
    .optional(),
  /** Must-understand features (D4): an unknown name → the option is not drawn. */
  requires: z.array(z.string()).optional(),
});
export type PermissionOption = z.infer<typeof PermissionOptionSchema>;
/** The generic-ask name of the same shape (docs/feat/generic-ask.md D1). */
export type AskOption = PermissionOption;

/**
 * The flags `isQuickAnswer` / `quickOf` read: a wire option (`danger` / `field`
 * objects) or a push / Live Activity payload option (booleans).
 */
export interface QuickFlags {
  readonly role: string;
  readonly quick?: boolean | undefined;
  readonly lasting?: boolean | undefined;
  readonly danger?: unknown;
  readonly field?: unknown;
}

/** A flag counts as present unless it is absent or `false`. */
function present(flag: unknown): boolean {
  return flag !== undefined && flag !== false;
}

/**
 * A valid quick answer of `role` (generic-ask D6): marked `quick`, never
 * lasting, danger or with a field — the narrow answer a lock screen, a
 * notification, a remote caller or auto-accept may send.
 */
export function isQuickAnswer(option: QuickFlags, role: "allow" | "deny"): boolean {
  return (
    option.role === role &&
    option.quick === true &&
    option.lasting !== true &&
    !present(option.danger) &&
    !present(option.field)
  );
}

/**
 * THE quick option of `role`, or `undefined` when there is none OR more than
 * one (never "the first": the options' order never picks an answer).
 */
export function quickOf<T extends QuickFlags>(
  options: readonly T[],
  role: "allow" | "deny",
): T | undefined {
  const found = options.filter((option) => isQuickAnswer(option, role));
  return found.length === 1 ? found[0] : undefined;
}

/** A permission request's nonce (see the module comment). */
export const PermissionRequestIdSchema = z.string().min(1).max(128);

/** A client selected an option, or the request's turn was cancelled/closed. */
export const PermissionOutcomeSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("selected"), optionId: z.string().min(1) }),
  z.object({ outcome: z.literal("cancelled") }),
]);
export type PermissionOutcome = z.infer<typeof PermissionOutcomeSchema>;

/**
 * The workflow step (or run / schedule approval) an ask belongs to: its name,
 * run, step and position (`index` 0-based, of `count` steps). Display only,
 * from a daemon that may be a pod: no `.max()`, no `.int()`, so a bad value
 * never makes the carrying (blocking) update unparseable — a client validates
 * and bounds it. Absent (an older daemon, or not a workflow's ask) → none.
 *
 * A remote agent's question is an ordinary `permission_request` too
 * (docs/feat/generic-ask-questions.md), so it carries this same schema.
 */
export const AskWorkflowSchema = z.object({
  name: z.string(),
  runId: z.string().optional(),
  stepId: z.string().optional(),
  index: z.number().optional(),
  count: z.number().optional(),
});
export type AskWorkflow = z.infer<typeof AskWorkflowSchema>;

/** The turn is suspended until this request is answered (or the turn ends). */
export const PermissionRequestUpdateSchema = z.object({
  type: z.literal("permission_request"),
  requestId: PermissionRequestIdSchema,
  toolCallId: z.string().min(1),
  /** The tool's name, so a client rebuilds the request the daemon's gate built. */
  tool: z.string(),
  title: z.string(),
  explanation: z.string().optional(),
  /** The narrower rule an `allow_always` creates (a shell command prefix). */
  suggestion: z.object({ prefix: z.string() }).optional(),
  options: z.array(PermissionOptionSchema).min(1),
  /**
   * What is asked (`container_share`, `desktop_action`, …): icon, telemetry
   * and a11y ONLY — no client decision reads it. Opaque, no enum.
   */
  kind: z.string().optional(),
  /** Never answered by any automatic rule, on any client. */
  human: z.boolean().optional(),
  /** A rendering hint for `explanation` (`command` | `diff` | `text`); unknown → text. */
  format: z.string().optional(),
  /**
   * The effective input the gate asked on, bounded by the daemon (`wireArgs`),
   * for a plain tool ask, sent only by a host whose asks the LAPTOP guards (the
   * worker, a pod daemon; never `serve`) — docs/fix/guard-sees-full-action.md
   * D1. DATA for the laptop's decision guard only, never read by a rule. No
   * `.max()`, as `agent`: this update is blocking; the client bounds it again.
   */
  args: z.unknown().optional(),
  /**
   * The sub-agent that asked, inside call `toolCallId` (absent: the call asked
   * for itself). Display only, from a daemon that may be a pod: no `.max()`, so
   * an over-long value never makes this blocking update unparseable — the
   * laptop bounds it when it renders it.
   */
  agent: z
    .object({ type: z.string(), description: z.string(), id: z.string().optional() })
    .optional(),
  /** The workflow step this ask belongs to (see `AskWorkflowSchema`). */
  workflow: AskWorkflowSchema.optional(),
  /**
   * The turn that spawned a BACKGROUND child, whose ask may arrive outside any
   * turn (the client attributes it to this one). No `.max()`, as `agent`: this
   * update is blocking, and only an equality test reads it.
   */
  turnId: z.string().optional(),
  /**
   * The daemon accepts a reply with a refusal, up to `maxChars` (a client
   * clamps it to `MAX_ASK_REPLY_CHARS`: a pod may advertise anything).
   * Absent: no reply (an older daemon) — the client does not offer one.
   */
  reply: z
    .object({
      maxChars: z.number().int().min(1),
      /** The reply field's placeholder words (display only). */
      placeholder: z.string().optional(),
      /** The send button's words (display only). */
      send: z.string().optional(),
    })
    .optional(),
  /**
   * The `ClientInfo.host` labels of the attachments that had this ask raised to
   * them (docs/feat/session-auto-accept.md D7): the SAME list for every
   * recipient, so a device can say "also asked on <computer>" for each sibling
   * and stop pretending it alone was asked. Display only, and no `.max()` per
   * entry for the same reason as `agent`: this update is blocking, so a bad
   * label must never make it unparseable — a surface bounds and sanitizes what
   * it shows. Absent (an older daemon, or no attachment named a host) → nothing.
   */
  askedOn: z.array(z.string()).optional(),
  /**
   * A thumbnail of the window this ask is about can be pulled with
   * `session/desktop_thumbnail {of: {kind: "ask", id: requestId}}`
   * (docs/feat/desktop-control-d4.md O6). A marker only: never the bytes. No
   * bounds, as `agent`: this update is blocking.
   */
  preview: z.object({ width: z.number(), height: z.number() }).optional(),
  /**
   * WHY this `browser_action` always asks (docs/feat/browser-ask-switch.md D1):
   * a word the surface turns into «always asks: <words>». Display only, from a
   * daemon that may be a pod, and read by no decision — the switch never
   * answers a hard ask, whatever this says. No enum and no `.max()`, as `agent`:
   * this update is blocking, so an unknown or long value must never make it
   * unparseable (the surface picks the words, `browserHardWords`).
   */
  browserHard: z.string().optional(),
  /**
   * This host answers this ask ITSELF, in the same tick it streams it
   * (docs/fix/ask-flash.md): a client draws no approval UI for it, and the
   * `permission_resolved` that follows at once is the record. The rule that
   * answers (`scope` — an asking scope's own «allowed for this session»,
   * docs/feat/browser-asks-simplify.md — or `autoAccept`): display and
   * diagnostics only — a client acts on presence. No enum and no `.max()`, as
   * `agent`: this update is blocking, so an unknown value must never make it
   * unparseable. It can only SUPPRESS a prompt, never answer one (AGENTS §7).
   * `guard`: the host's decision guard let it through (docs/feat/decision-guard.md D8).
   */
  autoAnswer: z.string().optional(),
  /**
   * The host's decision guard held this ask for a person (docs/feat/decision-guard.md
   * D3, D8): every client reads an ask that carries it as the person's, never
   * auto-answered. `reason`: one short line, display only and untrusted text (a
   * pod may send it, which can only make a client ask MORE). No `.max()` on the
   * reason, as `agent`: this update is blocking.
   */
  guard: z.object({ blocked: z.literal(true), reason: z.string().optional() }).optional(),
});
export type PermissionRequestUpdate = z.infer<typeof PermissionRequestUpdateSchema>;

/** The request was settled — by the first answer, or by its turn's cancel. */
export const PermissionResolvedUpdateSchema = z.object({
  type: z.literal("permission_resolved"),
  requestId: PermissionRequestIdSchema,
  outcome: PermissionOutcomeSchema,
});
export type PermissionResolvedUpdate = z.infer<typeof PermissionResolvedUpdateSchema>;

// --- session/resolve_permission ------------------------------------------
// Answer a pending request with one of its offered options. Needs an `open`
// of the session on this connection, like every session command.

export const ResolvePermissionParamsSchema = z.object({
  sessionId: SessionIdSchema,
  requestId: PermissionRequestIdSchema,
  optionId: z.string().min(1),
  /** The person's words, with the request's `reply`-role option only. */
  message: AskReplyTextSchema.optional(),
  /**
   * The number the person picked, with a `field` option only (e.g. the desktop
   * lease's minutes): an integer inside that option's `field.min..max`, absent
   * = its `default`. The DAEMON checks it against the option it offered; with
   * any other option, or out of bounds, it is `InvalidParams` and the ask stays
   * pending — never a silent drop of the person's choice.
   */
  value: z.number().optional(),
});
export type ResolvePermissionParams = z.infer<typeof ResolvePermissionParamsSchema>;

export const ResolvePermissionResultSchema = z.object({});
export type ResolvePermissionResult = z.infer<typeof ResolvePermissionResultSchema>;
