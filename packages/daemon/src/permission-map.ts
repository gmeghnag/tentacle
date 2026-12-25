/**
 * Bridge between the local permission vocabulary (`PermissionRequest` with its
 * `AskChoice` options, `PermissionResponse`) and the wire vocabulary
 * (`PermissionOption`/`PermissionOutcome`). The daemon serves the request's
 * options — its own, or core's `standardOptions` — and the chosen id maps back
 * to the response THAT option declared (docs/feat/generic-ask-wire.md). Pure.
 */
import {
  type AskChoice,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  REPLY_COPY,
  askOptions,
  wireArgs,
  wireHuman,
  wireOption,
} from "@tentacle/core";
import {
  type ActivityAskOption,
  MAX_ASK_REPLY_CHARS,
  MAX_PERMISSION_REPLY_CHARS,
  type PermissionOption,
  type PermissionOutcome,
  type PermissionRequestUpdate,
  type PushAskOption,
  isQuickAnswer,
} from "@tentacle/protocol";

/** The options the daemon offers for an approval, as the wire carries them. */
export function permissionOptions(req: PermissionRequest): PermissionOption[] {
  return askOptions(req).map(wireOption);
}

/**
 * The stream event for one ask; `requestId` is its nonce (fresh per ask).
 * `agent`: the sub-agent that asked (the requester's `options.agent`).
 * `workflow`: the workflow step (or run / schedule approval) it belongs to
 * (the requester's `options.workflow`, docs/fix/mobile-ask-surfaces.md D1) —
 * display only, and dropped unless its `name` is a string.
 */
export function toPermissionRequestUpdate(
  requestId: string,
  toolCallId: string,
  req: PermissionRequest,
  agent?: PermissionRequestOptions["agent"],
  workflow?: PermissionRequestOptions["workflow"],
  /**
   * Send the bounded effective input (`args`, docs/fix/guard-sees-full-action.md
   * D2): only a host whose asks the laptop guards (`!answersAutoAccept`: the
   * worker, a pod daemon), and only for a plain tool ask (no `kind`).
   */
  withArgs = false,
): PermissionRequestUpdate {
  const choices = askOptions(req);
  const args = withArgs && req.kind === undefined ? wireArgs(req.input) : undefined;
  return {
    type: "permission_request",
    requestId,
    toolCallId,
    tool: req.tool,
    title: req.title,
    ...(req.detail ? { explanation: req.detail } : {}),
    ...(req.suggestion ? { suggestion: { prefix: req.suggestion.prefix } } : {}),
    options: choices.map(wireOption),
    // `wireArgs` is total: on any problem it is `undefined` and the ask goes
    // out exactly as before (F4).
    ...(args !== undefined ? { args } : {}),
    // What is asked, for an icon and a11y only (generic-ask D1): no client
    // decision reads it.
    ...(req.kind !== undefined ? { kind: req.kind } : {}),
    // Never answered by an automatic rule (generic-ask D5): the same table
    // auto-accept reads today. Emitted now, read by clients from S2 (OD6).
    ...(wireHuman(req) ? { human: true } : {}),
    ...(agent
      ? {
          agent: {
            type: agent.type,
            description: agent.description,
            ...(agent.id !== undefined ? { id: agent.id } : {}),
          },
        }
      : {}),
    // Field by field, never by spread: the wire carries the five known keys and
    // nothing a requester may have put beside them.
    ...workflowOrigin(workflow),
    // This daemon carries the words of the set's reply-role option to the
    // asker (docs/feat/permission-reply.md): a refusal's reply, or a remote
    // agent's answer (docs/feat/generic-ask-questions.md OD3). The bound and the
    // words are the request's own when it names them, else a refusal's; the
    // bound never above the wire's ceiling. `resolvePermission` checks it.
    ...(choices.some((c) => c.role === "reply") ? { reply: replyOf(req) } : {}),
    // The marker only (desktop-control-d4 O6): the bytes stay here, pulled by
    // `session/desktop_thumbnail` while the ask is pending.
    ...(req.preview ? { preview: { width: req.preview.width, height: req.preview.height } } : {}),
    // Field by field, for a browser ask only (docs/feat/browser-ask-switch.md
    // D1): the reason it is hard, for a surface's words. `scopeAllowed` is never
    // emitted — the asking scope's verdict stays laptop-internal
    // (docs/feat/browser-asks-simplify.md, AGENTS §7).
    ...(req.kind === "browser_action" && typeof req.browserHard === "string"
      ? { browserHard: req.browserHard }
      : {}),
  };
}

/** The update's `reply`: the request's bound and words, or a refusal's (see above). */
function replyOf(req: PermissionRequest): NonNullable<PermissionRequestUpdate["reply"]> {
  return {
    maxChars: Math.min(req.reply?.maxChars ?? MAX_PERMISSION_REPLY_CHARS, MAX_ASK_REPLY_CHARS),
    placeholder: req.reply?.placeholder ?? REPLY_COPY.placeholder,
    send: req.reply?.send ?? REPLY_COPY.send,
  };
}

/**
 * The `workflow` attribution of an ask, field by field, never by spread: the
 * wire carries the five known keys and nothing a requester may have put
 * beside them. Absent unless `name` is a string.
 */
function workflowOrigin(workflow: PermissionRequestOptions["workflow"]): {
  workflow?: NonNullable<PermissionRequestUpdate["workflow"]>;
} {
  if (workflow === undefined || typeof workflow.name !== "string") {
    return {};
  }
  return {
    workflow: {
      name: workflow.name,
      ...(workflow.runId !== undefined ? { runId: workflow.runId } : {}),
      ...(workflow.stepId !== undefined ? { stepId: workflow.stepId } : {}),
      ...(workflow.index !== undefined ? { index: workflow.index } : {}),
      ...(workflow.count !== undefined ? { count: workflow.count } : {}),
    },
  };
}

/** The options an ask settles with, by id: the request's own, or the standard set. */
export function choicesOf(req: PermissionRequest): ReadonlyMap<string, AskChoice> {
  const choices = askOptions(req);
  return new Map(choices.map((c) => [c.id, c]));
}

/**
 * The gate's answer for one settled ask: the response the chosen option
 * declared (a lookup, never a switch on ids). `cancelled`, or an id the ask
 * did not offer, → a refusal. `value`: the number the person picked with a
 * `field` option (the desktop lease's minutes); absent = the field's default.
 */
export function responseFor(
  choices: ReadonlyMap<string, AskChoice>,
  outcome: PermissionOutcome,
  value?: number,
): PermissionResponse {
  if (outcome.outcome === "cancelled") {
    return { allowed: false };
  }
  const choice = choices.get(outcome.optionId);
  if (choice === undefined) {
    return { allowed: false };
  }
  return {
    ...choice.response,
    ...(choice.field !== undefined && value !== undefined ? { value } : {}),
  };
}

/**
 * The ask's options a Live Activity may offer (Owner Q6, generic-ask D6): the
 * quick allow and the quick deny only — a valid quick answer each, at most one
 * per role (two of a role = none: the phone draws by flag, never by order).
 */
export function liveActivityAskOptions(options: readonly PermissionOption[]): ActivityAskOption[] {
  return (["allow", "deny"] as const).flatMap((role) => {
    const quick = options.filter((option) => isQuickAnswer(option, role));
    return quick.length === 1 && quick[0] !== undefined
      ? [{ optionId: quick[0].optionId, role, quick: true }]
      : [];
  });
}

/**
 * The ask's options a push payload carries: every allow / deny that is not a
 * danger option (a lock screen never reaches one), with its flags — the phone
 * picks Approve / Deny by `quickOf`, never by position. Reply options are not
 * carried (the push has its own `reply` bound).
 */
export function pushAskOptions(options: readonly PermissionOption[]): PushAskOption[] {
  return options.flatMap((option): PushAskOption[] => {
    if ((option.role !== "allow" && option.role !== "deny") || option.danger !== undefined) {
      return [];
    }
    return [
      {
        optionId: option.optionId,
        role: option.role,
        ...(option.quick === true ? { quick: true } : {}),
        ...(option.lasting === true ? { lasting: true } : {}),
        ...(option.field !== undefined ? { field: true } : {}),
        name: option.name,
      },
    ];
  });
}
