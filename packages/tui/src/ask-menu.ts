/**
 * The permission dialog's menu, built from an ask's options BY THEIR FIELDS
 * (docs/feat/generic-ask-tui.md Design 2), pure and React-free: which rows are
 * drawn, which one is preselected, which key answers which option, and the
 * danger step's rows. No kind picks an option or a word here: the words are
 * the daemon's (or, for a laptop-built ask, the laptop's declared ones).
 */
import {
  type AskField,
  type AskView,
  DESKTOP_WHOLE_PC_LIMITS,
  type PermissionRequest,
  type PermissionResponse,
  parseFieldValue,
  pickedLabel,
  quickOf,
  standardOptions,
  wireOption,
} from "@tentacle/core";
import { truncateCells, wrapCells } from "./cells.ts";
import { oneLine } from "./commands.ts";
import { glyphs } from "./glyphs.ts";

type Option = AskView["options"][number];

/** What a menu is built from: the options, and a laptop-built ask's own responses. */
export interface AskSource {
  readonly options: readonly Option[];
  /** Options this build cannot draw. */
  readonly undrawn: number;
  /** This laptop lets the person change an option's number (`AskView.fieldEditable`). */
  readonly fieldEditable?: true;
  /**
   * A laptop-built ask's declared responses, by option id: its caller reads
   * them whole (`scope`). Absent: a daemon's ask, answered by role.
   */
  readonly responses?: ReadonlyMap<string, PermissionResponse>;
}

/** The router's view when there is one; else the request's own declared (or standard) set. */
export function askSourceOf(req: PermissionRequest, view?: AskView): AskSource {
  if (view !== undefined) {
    return {
      options: view.options,
      undrawn: view.undrawn,
      ...(view.fieldEditable ? { fieldEditable: true as const } : {}),
    };
  }
  // A remote agent's question declares its own options (generic-ask-questions).
  const choices = req.options ?? standardOptions(req, req.reply !== undefined);
  return {
    options: choices.map(wireOption),
    undrawn: 0,
    responses: new Map(choices.map((c) => [c.id, c.response])),
  };
}

/** One selectable row. */
export interface PermissionChoice {
  readonly label: string;
  readonly optionId: string;
  /** What choosing it sends (for the reply row: the base of the field's answer). */
  readonly response: PermissionResponse;
  /** Opens the reply field instead of answering. */
  readonly reply?: true;
  /** This answer ALSO turns the session's browser switch on. */
  readonly browserAuto?: true;
  /** This row carries the editable number FIELD (only where the view says so). */
  readonly minutesField?: true;
  /** ←→ changes this row's number: the values it takes, and the one it has now. */
  readonly picker?: { readonly choices: readonly number[]; readonly value: number };
  /** Answered only through the typed second step. */
  readonly danger?: { readonly risk: string; readonly word: string };
}

export type MenuRow =
  | { readonly kind: "choice"; readonly index: number }
  | { readonly kind: "separator" }
  | { readonly kind: "note"; readonly text: string };

export interface AskMenu {
  /** What the dialog draws, in order (the layout counts `rows.length`). */
  readonly rows: readonly MenuRow[];
  /** The selectable rows, in order. */
  readonly choices: readonly PermissionChoice[];
  /** Index into `choices` (-1: nothing safe to preselect). Never a danger row. */
  readonly preselect: number;
  /** Indexes into `choices`. Never a danger row. */
  readonly keys: {
    readonly y?: number;
    readonly a?: number;
    readonly n?: number;
    readonly t?: number;
  };
  /** No allow at all and a reply exists (a question): `y` opens the field. */
  readonly answersByText: boolean;
  readonly nothingDrawable: boolean;
  /** The number the first safe allow with a TYPED field takes, editable or not. */
  readonly field?: AskField;
}

export const EMPTY_MENU: AskMenu = {
  rows: [],
  choices: [],
  preselect: -1,
  keys: {},
  answersByText: false,
  nothingDrawable: false,
};

export interface AskMenuContext {
  readonly req: PermissionRequest;
  /** The minutes field's live text ("" when it is not open). */
  readonly leaseMinutes?: string;
  /** The value picked with ←→ on the row that has `choices`; absent: its default. */
  readonly picked?: number;
  /** This surface can turn the session's browser switch on. */
  readonly browserSwitch?: boolean;
}

const MAX_LABEL_CELLS = 80;
const MAX_RISK_CHARS = 300;
const BROWSER_AUTO_LABEL = "Allow once, and act without asking in this session's browser";
export const NOTHING_DRAWABLE_NOTE = "Answer this on another device";

function responseOf(option: Option, source: AskSource): PermissionResponse {
  const declared = source.responses?.get(option.optionId);
  if (source.responses !== undefined && declared !== undefined) {
    return { ...declared, optionId: option.optionId };
  }
  return option.role === "allow"
    ? { allowed: true, scope: "once", optionId: option.optionId }
    : { allowed: false, optionId: option.optionId };
}

/** The row of a field with `choices`: its scope, and the number it would send. */
function pickedRow(option: Option, value: string): string {
  const words = pickedLabel(oneLine(option.name), value, oneLine(option.field?.unit ?? ""));
  return truncateCells(`${glyphs().wholePc} ${words}`, MAX_LABEL_CELLS);
}

/** The line under a picker row: the keys, the values, and what it never covers. */
function pickerNote(req: PermissionRequest, choices: readonly number[]): string {
  const limits = req.kind === "desktop_action" ? ` — ${DESKTOP_WHOLE_PC_LIMITS}` : "";
  return `   ←→ change: ${choices.join(" · ")}${limits}`;
}

function labelOf(option: Option, ctx: AskMenuContext, field: boolean): string {
  if (option.field?.choices !== undefined) {
    return pickedRow(option, String(option.field.default));
  }
  if (field && option.field !== undefined) {
    // An invalid text («0», «999») is spelled as typed, never relabelled as the default.
    const typed = (ctx.leaseMinutes ?? "").trim();
    const value =
      parseFieldValue(option.field, typed) ?? (typed !== "" ? typed : option.field.default);
    return `Allow ${value} ${oneLine(option.field.unit)}`;
  }
  return truncateCells(oneLine(option.name), MAX_LABEL_CELLS);
}

export function askMenu(source: AskSource, ctx: AskMenuContext): AskMenu {
  const { req } = ctx;
  // Danger wins over every other flag an option carries.
  const safe = source.options.filter((o) => o.danger === undefined);
  const danger = source.options.filter((o) => o.danger !== undefined);
  const quickAllow = quickOf(safe, "allow");
  const quickDeny = quickOf(safe, "deny");

  const withField = safe.find(
    (o) => o.role === "allow" && o.field !== undefined && o.field.choices === undefined,
  );
  const fieldOption = source.fieldEditable ? withField : undefined;
  const choices: PermissionChoice[] = [];
  for (const option of safe) {
    const field = option === fieldOption;
    const base = responseOf(option, source);
    const values =
      source.fieldEditable && option.role === "allow" ? option.field?.choices : undefined;
    if (option.field !== undefined && values !== undefined) {
      const value =
        ctx.picked !== undefined && values.includes(ctx.picked) ? ctx.picked : option.field.default;
      choices.push({
        label: pickedRow(option, `‹ ${value} ›`),
        optionId: option.optionId,
        response: { ...base, value },
        picker: { choices: values, value },
      });
      continue;
    }
    const value =
      field && option.field !== undefined
        ? parseFieldValue(option.field, ctx.leaseMinutes ?? "")
        : null;
    choices.push({
      label: labelOf(option, ctx, field),
      optionId: option.optionId,
      response: value === null ? base : { ...base, value },
      ...(option.role === "reply" ? { reply: true as const } : {}),
      ...(field ? { minutesField: true as const } : {}),
    });
  }
  if (
    quickAllow !== undefined &&
    ctx.browserSwitch === true &&
    req.kind === "browser_action" &&
    req.browserHard === undefined
  ) {
    const reply = choices.findIndex((c) => c.reply === true);
    choices.splice(reply === -1 ? choices.length : reply, 0, {
      label: BROWSER_AUTO_LABEL,
      optionId: quickAllow.optionId,
      response: responseOf(quickAllow, source),
      browserAuto: true,
    });
  }
  const safeCount = choices.length;
  for (const option of danger) {
    choices.push({
      label: labelOf(option, ctx, false),
      optionId: option.optionId,
      response: responseOf(option, source),
      danger: {
        risk: oneLine(option.danger?.risk ?? "").slice(0, MAX_RISK_CHARS),
        word: dangerWord(option.danger?.confirm),
      },
    });
  }
  // Two options with the same words stay two visibly different rows.
  const seen = new Set<string>();
  const unique = choices.map((choice) => {
    let label = choice.label;
    for (let n = 2; seen.has(label); n++) {
      label = `${choice.label} (${n})`;
    }
    seen.add(label);
    return label === choice.label ? choice : { ...choice, label };
  });

  const rows: MenuRow[] = [];
  unique.forEach((_choice, index) => {
    if (index === safeCount) {
      rows.push({ kind: "separator" });
    }
    rows.push({ kind: "choice", index });
    const picker = unique[index]?.picker;
    if (picker !== undefined) {
      // Always drawn, selected or not: the limits are seen first, and the dialog
      // never changes height under the cursor.
      rows.push({ kind: "note", text: pickerNote(req, picker.choices) });
    }
  });
  const nothingDrawable = source.options.length === 0;
  if (nothingDrawable) {
    rows.push({ kind: "note", text: NOTHING_DRAWABLE_NOTE });
  } else if (source.undrawn > 0) {
    rows.push({
      kind: "note",
      text:
        source.undrawn === 1
          ? "1 more option needs a newer tentacle"
          : `${source.undrawn} more options need a newer tentacle`,
    });
  }

  // Every index below is looked up among the SAFE rows only.
  const optionOf = (choice: PermissionChoice): Option | undefined =>
    choice.browserAuto ? undefined : safe.find((o) => o.optionId === choice.optionId);
  const indexWhere = (test: (option: Option) => boolean): number | undefined => {
    const index = unique.slice(0, safeCount).findIndex((choice) => {
      const option = optionOf(choice);
      return option !== undefined && test(option);
    });
    return index === -1 ? undefined : index;
  };
  const y = quickAllow && indexWhere((o) => o === quickAllow);
  // Never one with a number to pick: widening is chosen on its own row.
  const a = indexWhere((o) => o.role === "allow" && o.lasting === true && o.field === undefined);
  const n =
    (quickDeny && indexWhere((o) => o === quickDeny)) ?? indexWhere((o) => o.role === "deny");
  const t = indexWhere((o) => o.role === "reply");
  const preselect =
    // The daemon's recommended LASTING answer (feat/desktop-whole-pc P4 a): the cursor
    // starts there, while `y` stays the quick allow. One with a number is never it.
    indexWhere(
      (o) =>
        o.role === "allow" && o.primary === true && o.lasting === true && o.field === undefined,
    ) ??
    y ??
    indexWhere((o) => o.role === "allow" && o.lasting !== true && o.field === undefined) ??
    t ??
    n ??
    -1;

  return {
    rows,
    choices: unique,
    preselect,
    keys: {
      ...(y !== undefined ? { y } : {}),
      ...(a !== undefined ? { a } : {}),
      ...(n !== undefined ? { n } : {}),
      ...(t !== undefined ? { t } : {}),
    },
    answersByText: t !== undefined && !source.options.some((o) => o.role === "allow"),
    nothingDrawable,
    ...(withField?.field !== undefined ? { field: withField.field } : {}),
  };
}

/** Words that name a gesture, never the act («Hold to share anyway» → «share»). */
const GESTURES: ReadonlySet<string> = new Set(["hold", "press", "tap", "type", "click", "to"]);
const DEFAULT_WORD = "confirm";

/** The word the person types to confirm a danger option (OD5): 3–20 ASCII letters. */
export function dangerWord(confirm?: string): string {
  const words = (confirm ?? "")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w !== "");
  const word = words.find((w) => !GESTURES.has(w));
  return word !== undefined && /^[a-z]{3,20}$/.test(word) ? word : DEFAULT_WORD;
}

/** The three lines that are always true (OD7); the risk itself is the daemon's sentence. */
export const DANGER_LINES_TUI = [
  "Asked every time, never remembered",
  "Never auto-accepted, never from the lock screen",
  "Esc to cancel",
] as const;

export const DANGER_FOOTER = " type the word · enter confirm · esc back";

/** The second step's rows while `mode` is that step (and its option is still offered). */
export function dangerRows(
  menu: AskMenu,
  mode: { readonly mode: string; readonly optionId?: string; readonly text?: string },
  columns: number,
): readonly string[] | undefined {
  if (mode.mode !== "danger") {
    return undefined;
  }
  const choice = menu.choices.find((c) => c.danger !== undefined && c.optionId === mode.optionId);
  return choice === undefined ? undefined : dangerStepView(choice, mode.text ?? "", columns);
}

/** A danger row's words: glyph + the word RISK + the label. */
export function dangerLabel(label: string): string {
  return `${glyphs().danger} RISK  ${label}`;
}

/**
 * The second step's body rows (the layout counts them, the component draws
 * them): each already fits `columns − 3` cells.
 */
export function dangerStepView(
  choice: PermissionChoice,
  typed: string,
  columns: number,
): readonly string[] {
  const width = Math.max(10, columns - 3);
  const word = choice.danger?.word ?? DEFAULT_WORD;
  return [
    truncateCells(dangerLabel(choice.label), width),
    ...wrapCells(choice.danger?.risk ?? "", width),
    ...DANGER_LINES_TUI.map((line) => truncateCells(line, width)),
    ...wrapCells(`Type ${word} and press enter to confirm: ${typed}▏`, width),
  ];
}
