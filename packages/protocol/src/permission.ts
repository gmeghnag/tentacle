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
 * The `*_always` kinds ask the daemon to remember a session-scoped rule.
 *
 * A reply with a refusal (docs/feat/permission-reply.md): a request carrying
 * `reply` accepts a `message` with a `reject_*` answer; the daemon hands it to
 * the model with the denial. A message on any other answer, or for a request
 * that did not offer `reply`, is `InvalidParams` (the request stays pending).
 * A client sends one only when the request offered it — an older daemon would
 * strip it silently. `permission_resolved` never carries the text.
 */
import { z } from "zod";
import { PermissionReplyTextSchema } from "./permission-reply.ts";
import { SessionIdSchema } from "./session.ts";

export const PermissionOptionKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
export type PermissionOptionKind = z.infer<typeof PermissionOptionKindSchema>;

export const PermissionOptionSchema = z.object({
  optionId: z.string().min(1),
  name: z.string(),
  kind: PermissionOptionKindSchema,
});
export type PermissionOption = z.infer<typeof PermissionOptionSchema>;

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
 * ONE schema for both ask updates (`permission_request`, and a remote agent's
 * `question_request`): the two wire types cannot drift
 * (docs/fix/a2a-question-workflow-label.md D1).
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
   * clamps it to `MAX_PERMISSION_REPLY_CHARS`: a pod may advertise anything).
   * Absent: no reply (an older daemon) — the client does not offer one.
   */
  reply: z.object({ maxChars: z.number().int().min(1) }).optional(),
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
   * answers (`browser.autoApprove`, `browser.auto`, `autoAccept`): display and
   * diagnostics only — a client acts on presence. No enum and no `.max()`, as
   * `agent`: this update is blocking, so an unknown value must never make it
   * unparseable. It can only SUPPRESS a prompt, never answer one (AGENTS §7).
   */
  autoAnswer: z.string().optional(),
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
  /** The person's reply with a `reject_*` answer (only if the request offered `reply`). */
  message: PermissionReplyTextSchema.optional(),
  /**
   * The lease duration the person chose, in MINUTES, with the `desktop_lease`
   * option only (docs/feat/desktop-control-d4c.md): 1..240, absent = the
   * default 10. With any other option it is `InvalidParams` and the ask stays
   * pending — never a silent drop of the person's choice (which is why the
   * older peer fails at `initialize`, `protocol.d/desktop-control-d4c.md`).
   */
  leaseMinutes: z.number().int().min(1).max(240).optional(),
});
export type ResolvePermissionParams = z.infer<typeof ResolvePermissionParamsSchema>;

export const ResolvePermissionResultSchema = z.object({});
export type ResolvePermissionResult = z.infer<typeof ResolvePermissionResultSchema>;
