/**
 * The options of an ask, declared by the requester (docs/feat/generic-ask.md
 * D2): each says what it MEANS in typed fields and carries the response the
 * gate gets when it is chosen. The daemon serves them on the wire (without
 * `response`) and maps the chosen id back by looking it up — no client ever
 * builds a decision from an option's words, order or kind.
 *
 * A request with no `options` gets `standardOptions`: today's six sets, with
 * their ids, English labels and order unchanged (generic-ask Q2: one wording,
 * the daemon's). Pure; no I/O.
 */
import type { PermissionOption } from "@tentacle/protocol";

// THE quick option of a role: the TUI draws its keys by it (generic-ask-tui).
export { quickOf } from "@tentacle/protocol";

import { WHOLE_PC_DEFAULT_MINUTES, WHOLE_PC_MINUTES } from "./desktop-presence.ts";
import {
  DESKTOP_SESSION_ALLOW_NAME,
  type PermissionRequest,
  type PermissionResponse,
  onceOnlyAsk,
} from "./permission.ts";

/** `container_share`'s two approvals: a secret link (first), or PUBLIC. */
export const SHARE_LINK_OPTION = "share_link";
export const SHARE_PUBLIC_OPTION = "share_public";
/** A first publish's «Allow & keep updated» (docs/fix/apps-down-on-exit.md S4). */
export const APP_SYNC_OPTION = "app_sync";
/**
 * A `desktop_action` GRANT ask's second approval (docs/feat/desktop-control-d4b.md):
 * the window is lent for the minutes the person chose of this turn.
 */
export const DESKTOP_LEASE_OPTION = "desktop_lease";
/** The whole-PC consent (feat/desktop-whole-pc D6): every app, for the minutes chosen. */
export const DESKTOP_WHOLE_PC_OPTION = "desktop_whole_pc";
/** Its scope in words; how long is its field's (`pickedLabel`). */
export const DESKTOP_WHOLE_PC_NAME = "Whole computer";
/** What the consent never covers (D3), beside the option on every surface. */
export const DESKTOP_WHOLE_PC_LIMITS = "browsers and terminals always ask";
/**
 * The must-understand feature of a field with `choices` (generic-ask D4): a
 * client without it would spell such an option «Allow 30 min» and hide its scope.
 */
export const FIELD_CHOICES_FEATURE = "field-choices";
/**
 * A remembering `desktop_action` ask's LASTING approval (docs/fix/
 * desktop-ask-buttons.md D1): the app (or the disclosure) for this session.
 */
export const DESKTOP_SESSION_OPTION = "desktop_session";
/** The refusal with words (docs/feat/permission-reply.md): its own option. */
export const REPLY_OPTION = "reply";

/** What an option does. Anything else on the wire is not drawn by a client. */
export type AskRole = "allow" | "deny" | "reply";

/** Chosen only through an explicit confirmation step. */
export interface AskDanger {
  readonly risk: string;
  readonly confirm?: string;
}

/** A number the person picks with the option (the answer's `value`). */
export interface AskField {
  readonly kind: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly unit: string;
  /**
   * The only values it takes, ascending: PICKED, never typed, and the option's
   * `label` names the scope without the number (`pickedLabel`).
   */
  readonly choices?: readonly number[];
}

export interface AskChoice {
  /** Opaque to every client; unique within the ask. */
  readonly id: string;
  readonly label: string;
  readonly role: AskRole;
  /** Remembered beyond this ask (a session rule, «keep updated»). */
  readonly lasting?: true;
  /** THE narrow answer of its role (lock screen, notification, caller, auto-accept). */
  readonly quick?: true;
  /** The accent / preselected one. */
  readonly primary?: true;
  readonly danger?: AskDanger;
  readonly field?: AskField;
  /** What the gate gets when this option is chosen. */
  readonly response: PermissionResponse;
}

/** The desktop lease's minutes (docs/feat/desktop-control-d4c.md): 1..240, default 10. */
export const LEASE_MINUTES_FIELD: AskField = {
  kind: "minutes",
  min: 1,
  max: 240,
  default: 10,
  unit: "min",
};

/** The whole-PC consent's minutes (feat/desktop-whole-pc D6): four lengths, default 30. */
export const WHOLE_PC_MINUTES_FIELD: AskField = {
  kind: "minutes",
  min: Math.min(...WHOLE_PC_MINUTES),
  max: Math.max(...WHOLE_PC_MINUTES),
  default: WHOLE_PC_DEFAULT_MINUTES,
  unit: "min",
  choices: WHOLE_PC_MINUTES,
};

/** An option picked from `choices`, in words: its scope AND the number. */
export function pickedLabel(name: string, value: number | string, unit: string): string {
  return `${name} for ${value} ${unit}`;
}

/**
 * Are `choices` a set a person can pick from: 2 to 6 integers, ascending, inside
 * the bounds, the default among them?
 */
export function soundChoices(
  field: Pick<AskField, "min" | "max" | "default" | "choices">,
): boolean {
  const choices = field.choices ?? [];
  return (
    choices.length >= 2 &&
    choices.length <= 6 &&
    choices.includes(field.default) &&
    choices.every(
      (n, i) =>
        Number.isInteger(n) &&
        n >= field.min &&
        n <= field.max &&
        (i === 0 || n > (choices[i - 1] ?? n)),
    )
  );
}

/** May `value` be this field's answer? One rule for the daemon and every client. */
export function fieldTakes(
  field: Pick<AskField, "min" | "max" | "choices">,
  value: number,
): boolean {
  return (
    Number.isInteger(value) &&
    value >= field.min &&
    value <= field.max &&
    (field.choices === undefined || field.choices.includes(value))
  );
}

/** How many digits may be typed into a field: those of its `max`. */
export function fieldDigits(field: Pick<AskField, "max">): number {
  return String(field.max).length;
}

/**
 * A field's text → its number, or `null` (invalid). One rule for every surface:
 * digits only, no longer than `max`'s, inside the bounds.
 */
export function parseFieldValue(field: Pick<AskField, "min" | "max">, text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed) || trimmed.length > fieldDigits(field)) {
    return null;
  }
  const value = Number(trimmed);
  return value >= field.min && value <= field.max ? value : null;
}

const ONCE: PermissionResponse = { allowed: true, scope: "once" };
const DENY: AskChoice = {
  id: "reject_once",
  label: "Deny",
  role: "deny",
  quick: true,
  response: { allowed: false },
};
const ALLOW_ONCE: AskChoice = {
  id: "allow_once",
  label: "Allow once",
  role: "allow",
  quick: true,
  response: ONCE,
};

/**
 * Today's option sets, from the request's own flags (moved here from the
 * daemon's `permissionOptions`, same ids, labels and order), plus — when the
 * asker takes a reply — the reply-role option, last.
 */
export function standardOptions(req: PermissionRequest, replyable = true): AskChoice[] {
  const reply: AskChoice[] = replyable
    ? [
        {
          id: REPLY_OPTION,
          label: "No, let's talk about it",
          role: "reply",
          response: { allowed: false },
        },
      ]
    : [];
  // Putting a container port on the internet: the person chooses who may open
  // it; the secret link first, and it is the quick one (generic-ask Q5).
  if (req.kind === "container_share") {
    return [
      {
        id: SHARE_LINK_OPTION,
        label: "Share with a secret link",
        role: "allow",
        quick: true,
        response: ONCE,
      },
      {
        id: SHARE_PUBLIC_OPTION,
        label: "Share PUBLICLY: anyone with the address",
        role: "allow",
        response: { allowed: true, scope: "once", choice: "public" },
      },
      DENY,
      ...reply,
    ];
  }
  // A keystroke / click on the person's OWN desktop: this one action, and a
  // wider answer. A remembering ask (auto-accept's first contact, a
  // once-per-session disclosure) offers the session — and, with the person at
  // this computer, the whole of it (feat/desktop-whole-pc D6); else a grant ask offers
  // the window for the minutes the person chooses of this turn. The NAME stays
  // «Allow 10 min»: the default a client without the minutes field sends.
  if (req.kind === "desktop_action") {
    // The minutes are an option of their own, beside the session's with auto-accept off.
    const minutes: AskChoice[] =
      req.desktopLease === true
        ? [
            {
              id: DESKTOP_LEASE_OPTION,
              label: "Allow 10 min",
              role: "allow",
              // The accent where a surface draws one (generic-ask-phone OD3).
              primary: true,
              field: LEASE_MINUTES_FIELD,
              response: { allowed: true, scope: "once", choice: "lease" },
            },
          ]
        : [];
    if (req.desktopSession === true) {
      return [
        ALLOW_ONCE,
        ...minutes,
        {
          id: DESKTOP_SESSION_OPTION,
          label: DESKTOP_SESSION_ALLOW_NAME,
          role: "allow",
          lasting: true,
          ...(req.desktopSessionFirst === true ? { primary: true as const } : {}),
          response: { allowed: true, scope: "session" },
        },
        // Lasting and never `quick`, so no shortcut, lock screen or capsule picks
        // it; AFTER the session option, whose key (`a`) is the first lasting row.
        // Its minutes are PICKED from the field's `choices` (D9, the owner's pick).
        ...(req.desktopWholePc === true
          ? [
              {
                id: DESKTOP_WHOLE_PC_OPTION,
                label: DESKTOP_WHOLE_PC_NAME,
                role: "allow" as const,
                lasting: true as const,
                field: WHOLE_PC_MINUTES_FIELD,
                response: { allowed: true, scope: "once" as const, choice: "whole_pc" as const },
              },
            ]
          : []),
        DENY,
        ...reply,
      ];
    }
    return [ALLOW_ONCE, ...minutes, DENY, ...reply];
  }
  // A first publish: once, or also «keep updated» (lasting: later versions
  // republish themselves).
  if (req.kind === "app_publish" && req.appSync === true) {
    return [
      ALLOW_ONCE,
      {
        id: APP_SYNC_OPTION,
        label: "Allow & keep updated",
        role: "allow",
        lasting: true,
        response: { allowed: true, scope: "once", choice: "sync" },
      },
      DENY,
      ...reply,
    ];
  }
  // Allow-once or deny only: a lasting answer would wave through a merge, act
  // as the user on the web, … (`onceOnlyAsk`).
  if (onceOnlyAsk(req)) {
    return [ALLOW_ONCE, DENY, ...reply];
  }
  // `workload_shell`'s rule is scoped to the SINGLE workload, and with no
  // derivable prefix there is nothing to scope: no lasting option at all.
  if (req.tool === "workload_shell") {
    return [
      ALLOW_ONCE,
      ...(req.suggestion
        ? [
            {
              id: "allow_always",
              label: `Allow \`${req.suggestion.prefix}\` commands on this workload`,
              role: "allow" as const,
              lasting: true as const,
              response: { allowed: true, scope: "session" as const },
            },
          ]
        : []),
      DENY,
      ...reply,
    ];
  }
  return [
    ALLOW_ONCE,
    {
      id: "allow_always",
      label: req.suggestion
        ? `Allow \`${req.suggestion.prefix}\` commands for this session`
        : "Allow for the rest of this session",
      role: "allow",
      lasting: true,
      response: { allowed: true, scope: "session" },
    },
    DENY,
    ...reply,
  ];
}

/**
 * The words of a refusal with a reply, one place for the daemon (the update's
 * `reply`) and a client whose update names none (generic-ask-phone OD6).
 */
export const REPLY_COPY = {
  placeholder: "Tell it what to do instead",
  send: "Send reply",
} as const;

/**
 * A remote agent's question to the person, as an ordinary ask
 * (docs/feat/generic-ask-questions.md Design 1, OD2): Skip is the quick deny
 * (the remote is not answered) and Answer… the reply option whose words are the
 * answer. Both are refusals: an answer is text, never an approval, so nothing
 * automatic (no quick allow) can answer it.
 */
export function questionChoices(): AskChoice[] {
  return [
    { id: "skip", role: "deny", label: "Skip", quick: true, response: { allowed: false } },
    { id: "answer", role: "reply", label: "Answer…", response: { allowed: false } },
  ];
}

/** The reply field's words for a question (owner Q2: today's wording). */
export const QUESTION_REPLY_COPY = {
  placeholder: "Your answer",
  send: "Send answer",
} as const;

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
            ...(choice.field.choices !== undefined ? { choices: [...choice.field.choices] } : {}),
          },
          ...(choice.field.choices !== undefined ? { requires: [FIELD_CHOICES_FEATURE] } : {}),
        }
      : {}),
  };
}

/** The options an ask is served with: the requester's own, or the standard set. */
export function askOptions(req: PermissionRequest): readonly AskChoice[] {
  return req.options ?? standardOptions(req);
}

const ROLES: readonly string[] = ["allow", "deny", "reply"];

/**
 * The raise-time rules (generic-ask D2): a wrong set never reaches a client.
 * `null` = valid; otherwise why not (the gate refuses the call with it).
 */
export function validateAskChoices(choices: readonly AskChoice[]): string | null {
  const ids = new Set<string>();
  const quickRoles = new Set<string>();
  for (const c of choices) {
    if (typeof c.id !== "string" || c.id === "") {
      return "an option has no id";
    }
    if (ids.has(c.id)) {
      return `option id ${c.id} is not unique`;
    }
    ids.add(c.id);
    if (!ROLES.includes(c.role)) {
      return `option ${c.id} has an unknown role`;
    }
    if (c.danger !== undefined && (c.lasting || c.quick || c.primary)) {
      return `danger option ${c.id} cannot be lasting, quick or primary`;
    }
    if (c.quick) {
      // A quick answer is narrow (generic-ask D6): never lasting (OD5).
      if (c.role === "reply" || c.field !== undefined || c.lasting) {
        return `quick option ${c.id} must be a plain allow or deny`;
      }
      if (quickRoles.has(c.role)) {
        return `more than one quick ${c.role} option`;
      }
      quickRoles.add(c.role);
    }
    if (c.field !== undefined && c.role !== "allow") {
      return `only an allow option may carry a field (${c.id})`;
    }
    if (c.field?.choices !== undefined && !soundChoices(c.field)) {
      return `option ${c.id}: its field's choices are not a set to pick from`;
    }
    const durable =
      c.response.scope === "session" ||
      c.response.choice === "sync" ||
      c.response.choice === "whole_pc" ||
      // A browser «Allow on <site> for this session» (browser-asks-simplify D2).
      c.response.choice === "site";
    if ((c.lasting === true) !== durable) {
      return `option ${c.id}: lasting must match a lasting response`;
    }
    if (c.role !== "allow" && c.response.allowed) {
      return `option ${c.id}: a ${c.role} option's response must be a refusal`;
    }
    if (c.role === "allow" && !c.response.allowed) {
      return `option ${c.id}: an allow option's response must allow`;
    }
  }
  if (!choices.some((c) => c.role === "deny")) {
    return "an ask needs a deny option";
  }
  return null;
}
