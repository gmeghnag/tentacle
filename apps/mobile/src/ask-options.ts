/**
 * How the phone lays an ask's options out, from their FIELDS alone
 * (docs/feat/generic-ask-phone.md Design 2): role and flags decide the place,
 * the daemon's words are only words. Pure and React-free (AGENTS §7).
 */
import type { AskView } from "@tentacle/core";
import { type PermissionOption, quickOf } from "@tentacle/protocol";
import { stripAnsi } from "./ansi.ts";
import { sanitizeDisplay } from "./display-text.ts";

/** How long the confirm button of a danger option must be held. */
export const DANGER_HOLD_MS = 1500;

/** The only fixed words of the danger step: true for every danger option. */
export const DANGER_LINES: readonly string[] = [
  "Asked every time, never remembered",
  "Never auto-accepted, never from the lock screen",
  "Release to cancel",
];

const DEFAULT_CONFIRM = "Hold to confirm";
const MAX_LABEL = 80;
/** Approval capsules beside the deny; the rest of the allows go behind «…». */
const MAX_ALLOW_CAPSULES = 2;

export interface LayoutOption {
  readonly optionId: string;
  readonly label: string;
  /** The option takes a number AND this surface draws the field for it. */
  readonly field: boolean;
}

export interface LayoutCapsule extends LayoutOption {
  readonly accent: boolean;
}

export interface LayoutDanger extends LayoutOption {
  readonly risk: string;
  readonly confirm: string;
}

export interface AskLayout {
  readonly capsules: readonly LayoutCapsule[];
  readonly menu: readonly LayoutOption[];
  readonly danger: readonly LayoutDanger[];
  readonly undrawnNote: string | null;
  /** No allow and no deny can be drawn: nothing to answer with here. */
  readonly nothingDrawable: boolean;
}

/** A daemon's (maybe a pod's) words, safe to draw: no escapes, controls or bidi. */
function words(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
  return sanitizeDisplay(stripAnsi(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, " "));
}

function bounded(text: string): string {
  const chars = [...text];
  return chars.length <= MAX_LABEL ? text : `${chars.slice(0, MAX_LABEL - 1).join("")}…`;
}

/** Every option's label: bounded, and two that read the same are numbered. */
function labelsOf(options: readonly PermissionOption[]): Map<PermissionOption, string> {
  const labels = new Map<PermissionOption, string>();
  const taken = new Set<string>();
  for (const option of options) {
    const base = bounded(words(option.name)) || "Option";
    let label = base;
    for (let n = 2; taken.has(label); n += 1) {
      label = `${base} (${n})`;
    }
    taken.add(label);
    labels.set(option, label);
  }
  return labels;
}

function undrawnNote(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 more option needs a newer tentacle"
    : `${count} more options need a newer tentacle`;
}

export function askLayout(view: AskView, ctx: { readonly leaseField: boolean }): AskLayout {
  const labels = labelsOf(view.options);
  const item = (option: PermissionOption): LayoutOption => ({
    optionId: option.optionId,
    label: labels.get(option) ?? "Option",
    field: ctx.leaseField && option.field !== undefined,
  });

  // A danger option is drawn ONLY as danger, whatever else it carries.
  const safe = view.options.filter((o) => o.danger === undefined);
  const danger: LayoutDanger[] = view.options.flatMap((o) =>
    o.danger === undefined
      ? []
      : [
          {
            ...item(o),
            field: false,
            risk: words(o.danger.risk),
            confirm: bounded(words(o.danger.confirm ?? "")) || DEFAULT_CONFIRM,
          },
        ],
  );

  const quickDeny = quickOf(view.options, "deny");
  const allows = safe.filter((o) => o.role === "allow");
  const once = allows.filter((o) => o.lasting !== true);
  const marked = once.filter((o) => o.primary === true);
  const accent = (marked.length === 1 ? marked[0] : undefined) ?? quickOf(view.options, "allow");
  const others = once.filter((o) => o !== accent);
  const beside = others.slice(0, MAX_ALLOW_CAPSULES - (accent === undefined ? 0 : 1));

  const reply = safe.find((o) => o.role === "reply");
  // No allow of any kind: the words are the answer (a remote question, OD4).
  const replyIsAccent = !view.options.some((o) => o.role === "allow");

  const nothingDrawable = !view.options.some((o) => o.role === "allow" || o.role === "deny");
  if (nothingDrawable) {
    return {
      capsules: [],
      menu: [],
      danger,
      undrawnNote: undrawnNote(view.undrawn),
      nothingDrawable,
    };
  }

  const capsules: LayoutCapsule[] = [
    ...(quickDeny !== undefined ? [{ ...item(quickDeny), accent: false }] : []),
    ...beside.map((o) => ({ ...item(o), accent: false })),
    ...(accent !== undefined ? [{ ...item(accent), accent: true }] : []),
    ...(replyIsAccent && reply !== undefined ? [{ ...item(reply), accent: true }] : []),
  ];
  const placed = new Set(capsules.map((c) => c.optionId));
  const rest = (list: readonly PermissionOption[]) =>
    list.filter((o) => !placed.has(o.optionId)).map(item);
  const menu = [
    ...rest(allows.filter((o) => o.lasting === true)),
    ...rest(once),
    ...rest(safe.filter((o) => o.role === "reply")),
    ...rest(safe.filter((o) => o.role === "deny")),
  ];
  return { capsules, menu, danger, undrawnNote: undrawnNote(view.undrawn), nothingDrawable };
}
