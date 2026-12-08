/**
 * Bridge between the local permission vocabulary (`PermissionRequest`/
 * `PermissionResponse`, with a `once`/`session` scope) and the wire vocabulary
 * (`PermissionOption`/`PermissionOutcome`). The daemon offers the options; the
 * client's selection maps back to a gate decision. Pure and table-driven.
 */
import {
  DESKTOP_SESSION_ALLOW_NAME,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  onceOnlyAsk,
} from "@tentacle/core";
import {
  APP_SYNC_OPTION,
  DESKTOP_LEASE_OPTION,
  MAX_PERMISSION_REPLY_CHARS,
  MAX_QUESTION_ANSWER_CHARS,
  type PermissionOption,
  type PermissionOutcome,
  type PermissionRequestUpdate,
  QUESTION_ANSWER_OPTION,
  QUESTION_SKIP_OPTION,
  type QuestionRequestUpdate,
  SHARE_LINK_OPTION,
  SHARE_PUBLIC_OPTION,
} from "@tentacle/protocol";

/** The options the daemon offers for an approval; the "always" label reflects
 * the suggested rule (a command prefix) when one is present. */
export function permissionOptions(req: PermissionRequest): PermissionOption[] {
  const alwaysName = req.suggestion
    ? `Allow \`${req.suggestion.prefix}\` commands for this session`
    : "Allow for the rest of this session";
  // Putting a container port on the internet: the person chooses who may open
  // it; the secret link first (docs/feat/session-apps-container-ports.md).
  if (req.kind === "container_share") {
    return [
      { optionId: SHARE_LINK_OPTION, name: "Share with a secret link", kind: "allow_once" },
      {
        optionId: SHARE_PUBLIC_OPTION,
        name: "Share PUBLICLY: anyone with the address",
        kind: "allow_once",
      },
      { optionId: "reject_once", name: "Deny", kind: "reject_once" },
    ];
  }
  // A keystroke / click on the person's OWN desktop that a live lease may cover
  // (docs/feat/desktop-control-d4b.md): two approvals — this one action, or the
  // window for the minutes the person chooses of this turn (10 unless they type
  // another, docs/feat/desktop-control-d4c.md) — plus Deny. `allow_once` stays
  // FIRST on purpose: the Live Activity's Approve is the first `allow_once`-kind
  // option, so a lock screen can only ever allow the one action. The NAME stays
  // «Allow 10 min»: it is the default a client without the minutes field sends.
  if (req.kind === "desktop_action") {
    return [
      {
        optionId: "allow_once",
        // The FIRST contact under auto-accept is also the app's session grant
        // (amend. 1), so the narrow answer says what it covers
        // (docs/fix/desktop-app-grant-repeat.md D2). The id stays `allow_once`:
        // the answer, and the Live Activity's Approve, are unchanged.
        name: req.desktopSession === true ? DESKTOP_SESSION_ALLOW_NAME : "Allow once",
        kind: "allow_once",
      },
      ...(req.desktopLease === true
        ? [
            {
              optionId: DESKTOP_LEASE_OPTION,
              name: "Allow 10 min",
              kind: "allow_once" as const,
            },
          ]
        : []),
      { optionId: "reject_once", name: "Deny", kind: "reject_once" },
    ];
  }
  // A first publish (docs/fix/apps-down-on-exit.md S4): once, or also «keep
  // updated». `allow_once` stays FIRST, so a lock screen only publishes once.
  if (req.kind === "app_publish" && req.appSync === true) {
    return [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
      { optionId: APP_SYNC_OPTION, name: "Allow & keep updated", kind: "allow_once" },
      { optionId: "reject_once", name: "Deny", kind: "reject_once" },
    ];
  }
  // A workflow's hash approval / approve step is allow-once or deny only: a
  // lasting answer would wave through a merge (docs/feat/agent-workflows.md D3).
  // A browser action likewise: each one acts as the user on the web (B5).
  if (onceOnlyAsk(req)) {
    return [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject_once", name: "Deny", kind: "reject_once" },
    ];
  }
  return [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "allow_always", name: alwaysName, kind: "allow_always" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ];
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
  return {
    type: "permission_request",
    requestId,
    toolCallId,
    tool: req.tool,
    title: req.title,
    ...(req.detail ? { explanation: req.detail } : {}),
    ...(req.suggestion ? { suggestion: { prefix: req.suggestion.prefix } } : {}),
    options: permissionOptions(req),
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
    // This daemon carries a reply with a refusal to the model (docs/feat/permission-reply.md).
    reply: { maxChars: MAX_PERMISSION_REPLY_CHARS },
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

/** The internal options a question settles with (`answerQuestion`). */
export const QUESTION_OPTIONS: readonly string[] = [QUESTION_ANSWER_OPTION, QUESTION_SKIP_OPTION];

/**
 * The gate's answer for one settled ask. `leaseMinutes`: the duration the
 * person chose with `desktop_lease` (docs/feat/desktop-control-d4c.md), absent
 * = the default 10; it rides only the lease's own option.
 */
export function outcomeToResponse(
  outcome: PermissionOutcome,
  leaseMinutes?: number,
): PermissionResponse {
  if (outcome.outcome === "cancelled") {
    return { allowed: false };
  }
  switch (outcome.optionId) {
    // A question answered (its text rides `message`); only a question offers it.
    case QUESTION_ANSWER_OPTION:
      return { allowed: true, scope: "once" };
    case "allow_once":
    case SHARE_LINK_OPTION:
      return { allowed: true, scope: "once" };
    // Offered only by a `container_share` ask: the person chose public.
    case SHARE_PUBLIC_OPTION:
      return { allowed: true, scope: "once", choice: "public" };
    // Offered only by a desktop GRANT ask: the person lent the window for the
    // minutes they chose of this turn, never a session rule.
    case DESKTOP_LEASE_OPTION:
      return {
        allowed: true,
        scope: "once",
        choice: "lease",
        ...(leaseMinutes !== undefined ? { leaseMinutes } : {}),
      };
    // Offered only by a first publish ask: publish, and keep it updated.
    case APP_SYNC_OPTION:
      return { allowed: true, scope: "once", choice: "sync" };
    case "allow_always":
      return { allowed: true, scope: "session" };
    default:
      return { allowed: false };
  }
}
