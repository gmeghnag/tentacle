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
  askOptions,
  autoApproves,
} from "@tentacle/core";
import {
  type ActivityAskOption,
  MAX_PERMISSION_REPLY_CHARS,
  MAX_QUESTION_ANSWER_CHARS,
  type PermissionOption,
  type PermissionOutcome,
  type PermissionRequestUpdate,
  type PushAskOption,
  QUESTION_ANSWER_OPTION,
  QUESTION_SKIP_OPTION,
  type QuestionRequestUpdate,
  isQuickAnswer,
} from "@tentacle/protocol";

/** One option as the wire carries it: its meaning, never its `response`. */
export function wireOption(choice: AskChoice): PermissionOption {
  return {
    optionId: choice.id,
    name: choice.label,
    role: choice.role,
    ...(choice.lasting ? { lasting: true } : {}),
    ...(choice.quick ? { quick: true } : {}),
    ...(choice.primary ? { primary: true } : {}),
    ...(choice.danger
      ? {
          danger: {
            risk: choice.danger.risk,
            ...(choice.danger.confirm !== undefined ? { confirm: choice.danger.confirm } : {}),
          },
        }
      : {}),
    ...(choice.field
      ? {
          field: {
            kind: choice.field.kind,
            min: choice.field.min,
            max: choice.field.max,
            default: choice.field.default,
            unit: choice.field.unit,
          },
        }
      : {}),
  };
}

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
): PermissionRequestUpdate {
  const choices = askOptions(req);
  return {
    type: "permission_request",
    requestId,
    toolCallId,
    tool: req.tool,
    title: req.title,
    ...(req.detail ? { explanation: req.detail } : {}),
    ...(req.suggestion ? { suggestion: { prefix: req.suggestion.prefix } } : {}),
    options: choices.map(wireOption),
    // What is asked, for an icon and a11y only (generic-ask D1): no client
    // decision reads it.
    ...(req.kind !== undefined ? { kind: req.kind } : {}),
    // Never answered by an automatic rule (generic-ask D5): the same table
    // auto-accept reads today. Emitted now, read by clients from S2 (OD6).
    ...(!autoApproves(req) ? { human: true } : {}),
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
    // This daemon carries a reply with a refusal to the model
    // (docs/feat/permission-reply.md), through the set's reply-role option.
    ...(choices.some((c) => c.role === "reply")
      ? { reply: { maxChars: MAX_PERMISSION_REPLY_CHARS } }
      : {}),
    // The marker only (desktop-control-d4 O6): the bytes stay here, pulled by
    // `session/desktop_thumbnail` while the ask is pending.
    ...(req.preview ? { preview: { width: req.preview.width, height: req.preview.height } } : {}),
    // Field by field, for a browser ask only (docs/feat/browser-ask-switch.md
    // D1): the reason it is hard, for a surface's words. `browserAuto` is never
    // emitted — the eligibility slack stays laptop-internal (AGENTS §7).
    ...(req.kind === "browser_action" && typeof req.browserHard === "string"
      ? { browserHard: req.browserHard }
      : {}),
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

/**
 * The stream event for a remote agent's question (docs/feat/a2a-client.md C6):
 * the request's `detail` is the question, its `reply.maxChars` the answer's
 * bound (never above `MAX_QUESTION_ANSWER_CHARS`). It carries `workflow` too:
 * a remote question raised inside a workflow step keeps its run attribution
 * (docs/fix/a2a-question-workflow-label.md).
 */
export function toQuestionRequestUpdate(
  requestId: string,
  toolCallId: string,
  req: PermissionRequest,
  agent?: PermissionRequestOptions["agent"],
  workflow?: PermissionRequestOptions["workflow"],
): QuestionRequestUpdate {
  return {
    type: "question_request",
    requestId,
    toolCallId,
    title: req.title,
    question: req.detail ?? "",
    ...(agent
      ? {
          agent: {
            type: agent.type,
            description: agent.description,
            ...(agent.id !== undefined ? { id: agent.id } : {}),
          },
        }
      : {}),
    ...workflowOrigin(workflow),
    maxChars: Math.min(req.reply?.maxChars ?? MAX_QUESTION_ANSWER_CHARS, MAX_QUESTION_ANSWER_CHARS),
  };
}

/** The update an ask is streamed as: a question, or a permission request. */
export function toAskUpdate(
  requestId: string,
  toolCallId: string,
  req: PermissionRequest,
  agent?: PermissionRequestOptions["agent"],
  workflow?: PermissionRequestOptions["workflow"],
): PermissionRequestUpdate | QuestionRequestUpdate {
  // The question carries `workflow` too: a remote question of a workflow step
  // keeps its run attribution (docs/fix/a2a-question-workflow-label.md).
  return req.kind === "question"
    ? toQuestionRequestUpdate(requestId, toolCallId, req, agent, workflow)
    : toPermissionRequestUpdate(requestId, toolCallId, req, agent, workflow);
}

/**
 * The internal options a question settles with (`answerQuestion`, never on
 * the wire): its text rides the `answer` one (generic-ask S6 folds them).
 */
export const QUESTION_CHOICES: readonly AskChoice[] = [
  {
    id: QUESTION_ANSWER_OPTION,
    label: "Answer",
    role: "allow",
    response: { allowed: true, scope: "once" },
  },
  { id: QUESTION_SKIP_OPTION, label: "Skip", role: "deny", response: { allowed: false } },
];

/** The options an ask settles with, by id: the question's own two, or the request's. */
export function choicesOf(req: PermissionRequest): ReadonlyMap<string, AskChoice> {
  const choices = req.kind === "question" ? QUESTION_CHOICES : askOptions(req);
  return new Map(choices.map((c) => [c.id, c]));
}

/**
 * The gate's answer for one settled ask: the response the chosen option
 * declared (a lookup, never a switch on ids). `cancelled`, or an id the ask
 * did not offer, → a refusal. `value`: the number the person picked with a
 * `field` option (the desktop lease's minutes, carried as `leaseMinutes`
 * in-process until generic-ask S5, OD4); absent = the field's default.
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
    ...(choice.field !== undefined && value !== undefined ? { leaseMinutes: value } : {}),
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
