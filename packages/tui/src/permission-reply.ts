/**
 * The permission dialog's keys and its reply field, pure and React-free
 * (docs/feat/permission-reply.md): "No, let's talk about it" opens a text
 * field whose text goes to the model with the refusal. Every key decision is
 * here — the menu's shortcuts (by the ask's `AskMenu`), the danger step, the
 * field's editing (`resolveLineInput` over `editor.ts`, as the main input), the
 * clip to `maxChars` — so `App` only executes the returned action and
 * `PermissionPrompt` only draws the view.
 */
import type { AnswerLostCause, Notice, PermissionResponse } from "@tentacle/core";
import { DISMISSED, fieldDigits, info, parseFieldValue, warning } from "@tentacle/core";
import type { Key } from "ink";
import type { AskMenu, PermissionChoice } from "./ask-menu.ts";
import {
  EMPTY_EDITOR,
  type EditorState,
  deleteBack,
  deleteWord,
  insert,
  moveCursor,
  moveLine,
  moveVertical,
  moveWord,
  selectionRange,
} from "./editor.ts";
import { resolveLineInput } from "./input-actions.ts";
import { type InputRow, inputRender } from "./input-view.ts";
import { isMousePrefix, splitMouseReports } from "./mouse.ts";

/**
 * The dialog's mode: the menu (with the field's draft, kept while the same
 * request is up, and the number picked with ←→ on a row that has `choices`,
 * feat/desktop-whole-pc D9), the reply field open, the lease's MINUTES field open
 * (docs/feat/desktop-control-d4c.md D7) — that one has no cursor: it is the
 * lease row's own label, and `text` is what has been typed into it — or the
 * DANGER step: the typed confirmation of one risky option
 * (docs/feat/generic-ask-tui.md), armed again from `openedAt`.
 */
export type ReplyMode =
  | { readonly mode: "menu"; readonly draft?: EditorState; readonly picked?: number }
  | { readonly mode: "reply"; readonly editor: EditorState }
  | { readonly mode: "minutes"; readonly text: string }
  | {
      readonly mode: "danger";
      readonly optionId: string;
      readonly text: string;
      readonly openedAt: number;
    };

export const MENU: ReplyMode = { mode: "menu" };

/** What `App` executes for a key. */
export type DialogAction =
  | { readonly kind: "none" }
  | { readonly kind: "select"; readonly index: number }
  | {
      readonly kind: "answer";
      readonly response: PermissionResponse;
      /**
       * The chosen row also turns the browser switch on (a browser ask's own
       * row, docs/feat/browser-ask-switch.md D3): set AFTER the answer is sent.
       */
      readonly browserAuto?: true;
    }
  /** Ctrl+C: stop the turn (App dismisses + aborts only with a turn shown). */
  | { readonly kind: "stop" }
  /** Ctrl+V in the field: App reads the clipboard into it (`insertReply`). */
  | { readonly kind: "pasteClipboard" };

export interface DialogStep {
  readonly state: ReplyMode;
  readonly action: DialogAction;
}

export interface DialogContext {
  readonly menu: AskMenu;
  readonly selected: number;
  /** The request's `reply.maxChars` (0 when it takes none). */
  readonly maxChars: number;
  /** The arming window has passed: approving keys answer (see `ARM_MS`). */
  readonly armed: boolean;
  /** `Date.now()` of this key: the danger step arms from its own opening. */
  readonly now: number;
  /**
   * The host platform, handed to the field's line routing: on win32 a bare
   * `0x08` is Ctrl+Backspace, exactly as in the main input (one editing
   * behaviour — fix/windows-tui-keys).
   */
  readonly platform: string;
}

/**
 * How long after its dialog first appears a request's approving keys are
 * swallowed (docs/fix/quit-enter-ask.md): a key typed for the main input in the
 * human reaction window after the dialog appears must not approve the call.
 * Short enough to be invisible to a deliberate answer, long enough to cover a
 * reaction-time keystroke. Not configurable (owner Q1).
 *
 * It starts again at each key typed while the question is open ({@link isTyping}):
 * a person who goes on with their message does not approve with its Enter.
 */
export const ARM_MS = 500;

/**
 * Has the dialog been up, with nothing typed, for `ARM_MS`? `null` (never
 * shown) is disarmed. A backwards clock jump keeps it disarmed until real time
 * passes `ARM_MS` beyond the stamp — fail safe: it can block an approval, never
 * grant one.
 */
export function isArmed(quietSince: number | null, now: number): boolean {
  return quietSince !== null && now - quietSince >= ARM_MS;
}

/**
 * Was this key typed for something else? One that did nothing to the question: a letter
 * with no meaning here, or an approving one swallowed by the wait. Never the keys a
 * person answers with: the arrows, Enter, Esc, and a digit or Backspace that changed the
 * minutes (those changed the state). Nor the mouse: a wheel or a click reaches the
 * question as its report's text.
 */
export function isTyping(before: ReplyMode, step: DialogStep, char: string, key: Key): boolean {
  if (step.state !== before || step.action.kind !== "none") return false;
  if (key.return || key.escape || isMouse(char)) return false;
  // The arrows and the page keys carry no text.
  return char !== "" || key.backspace || key.delete;
}

/** Mouse reports only, the last one maybe cut short by the read. */
function isMouse(char: string): boolean {
  const { reports, rest } = splitMouseReports(char);
  return reports.length > 0 && (rest === "" || isMousePrefix(rest));
}

/** The field's prompt row, footer and visible rows. */
export const REPLY_PROMPT = "Tell the agent why, or what to do instead:";
const REPLY_FOOTER = " enter send · esc back · empty = No";
export const MAX_REPLY_ROWS = 4;

/** The menu's footer: it names only the keys this ask has. */
export function menuFooter(menu: AskMenu): string {
  if (menu.nothingDrawable) {
    return " esc close";
  }
  const { y, a, n, t } = menu.keys;
  const keys = [
    y !== undefined || menu.answersByText ? "y" : null,
    a !== undefined ? "a" : null,
    n !== undefined ? "n" : null,
    t !== undefined ? "t" : null,
  ].filter((k) => k !== null);
  const shortcuts = keys.length > 0 ? ` · ${keys.join("/")}` : "";
  return ` ↑↓ choose · enter confirm${shortcuts} · ${n !== undefined ? "esc deny" : "esc close"}`;
}

const NONE: DialogAction = { kind: "none" };

/** The draft the dialog holds (menu or field), "" when none. */
export function draftOf(state: ReplyMode): string {
  if (state.mode === "reply") {
    return state.editor.value;
  }
  return state.mode === "menu" ? (state.draft?.value ?? "") : "";
}

/**
 * The MINUTES field's live text ("" when it is not open). Read by the pure view
 * (`askMenu`, `permissionCaption`) so the label, the answer and the caption all
 * say the same number (docs/feat/desktop-control-d4c.md D7).
 */
export function leaseMinutesOf(state: ReplyMode): string {
  return state.mode === "minutes" ? state.text : "";
}

/** The number picked with ←→ (`undefined`: the row's default, or none to pick). */
export function pickedOf(state: ReplyMode): number | undefined {
  return state.mode === "menu" ? state.picked : undefined;
}

/**
 * A picker row's number as of THIS key: the mode's, not the last render's, so a
 * fast → then Enter sends the number just stepped to.
 */
function pickedFor(state: ReplyMode, picker: NonNullable<PermissionChoice["picker"]>): number {
  const picked = pickedOf(state);
  return picked !== undefined && picker.choices.includes(picked) ? picked : picker.value;
}

/** Insert `text` at the cursor, clipped so the field never exceeds `maxChars`. */
export function insertReply(state: ReplyMode, text: string, maxChars: number): ReplyMode {
  if (state.mode !== "reply") {
    return state;
  }
  const editor = state.editor;
  const range = selectionRange(editor);
  const kept = editor.value.length - (range ? range[1] - range[0] : 0);
  const room = Math.max(0, maxChars - kept);
  const clipped = [...text].reduce(
    (acc, ch) => (acc.length + ch.length <= room ? acc + ch : acc),
    "",
  );
  return clipped === "" && !range ? state : { mode: "reply", editor: insert(editor, clipped) };
}

function open(state: ReplyMode): ReplyMode {
  if (state.mode === "reply") {
    return { mode: "reply", editor: state.editor };
  }
  // Only the menu carries a draft; no other mode opens the reply field.
  const draft = state.mode === "menu" ? state.draft : undefined;
  return { mode: "reply", editor: draft ?? EMPTY_EDITOR };
}

/** The `n` / Esc answer: the menu's deny, or nothing sent at all when it has none. */
function refusal(menu: AskMenu): PermissionResponse {
  const deny = menu.keys.n !== undefined ? menu.choices[menu.keys.n] : undefined;
  return deny?.response ?? DISMISSED;
}

/** One key while the dialog is up. */
export function stepPermissionKey(
  state: ReplyMode,
  char: string,
  key: Key,
  ctx: DialogContext,
): DialogStep {
  if (key.ctrl && char === "c") {
    return { state, action: { kind: "stop" } };
  }
  if (state.mode === "reply") {
    return stepField(state, char, key, ctx);
  }
  if (state.mode === "minutes") {
    return stepMinutes(state, char, key, ctx);
  }
  if (state.mode === "danger") {
    return stepDanger(state, char, key, ctx);
  }
  const { selected, menu } = ctx;
  const { choices, keys } = menu;
  const n = choices.length;
  /**
   * Answer, unless this is an APPROVAL and the arming window is still open
   * (docs/fix/quit-enter-ask.md): the key was typed for the input underneath.
   * A refusal always goes through (owner Q2 — an accidental refusal is
   * recoverable, an accidental approval is not).
   */
  const answer = (response: PermissionResponse, browserAuto?: true): DialogStep =>
    ctx.armed || response.allowed === false
      ? {
          state,
          action: { kind: "answer", response, ...(browserAuto ? { browserAuto } : {}) },
        }
      : { state, action: NONE };
  if ((key.upArrow || key.downArrow) && n > 0) {
    const delta = key.upArrow ? -1 : 1;
    const from = selected < 0 ? (delta > 0 ? -1 : 0) : selected;
    return { state, action: { kind: "select", index: (from + delta + n) % n } };
  }
  // ←→ on a row with `choices` steps its number; the ends stop, never wrap: one
  // key too many must not jump from 15 minutes to two hours.
  const picker = choices[selected]?.picker;
  if (picker !== undefined && (key.leftArrow || key.rightArrow)) {
    const at = picker.choices.indexOf(pickedFor(state, picker)) + (key.leftArrow ? -1 : 1);
    const picked = picker.choices[at];
    return picked === undefined
      ? { state, action: NONE }
      : { state: { ...state, picked }, action: NONE };
  }
  // A digit on a row that carries the minutes field opens it
  // (docs/feat/desktop-control-d4c.md D7): the lease's duration is typed into
  // the row itself, so the menu never grows an option or a row for it.
  if (choices[selected]?.minutesField === true && isMinuteDigit(char)) {
    return { state: { mode: "minutes", text: char }, action: NONE };
  }
  if (key.return) {
    const choice = choices[selected];
    if (choice === undefined) {
      return { state, action: NONE };
    }
    if (choice.danger !== undefined) {
      // Never an answer: the first Enter only opens the typed second step.
      return ctx.armed
        ? {
            state: { mode: "danger", optionId: choice.optionId, text: "", openedAt: ctx.now },
            action: NONE,
          }
        : { state, action: NONE };
    }
    if (choice.reply) {
      return { state: open(state), action: NONE };
    }
    return answer(
      choice.picker === undefined
        ? choice.response
        : { ...choice.response, value: pickedFor(state, choice.picker) },
      choice.browserAuto,
    );
  }
  const keyed = (index: number | undefined): DialogStep => {
    const choice = index === undefined ? undefined : choices[index];
    return choice === undefined ? { state, action: NONE } : answer(choice.response);
  };
  if (char === "y") {
    return menu.answersByText ? { state: open(state), action: NONE } : keyed(keys.y);
  }
  if (char === "a") {
    return keyed(keys.a);
  }
  if (char === "t" && keys.t !== undefined) {
    return { state: open(state), action: NONE };
  }
  if (char === "n" || key.escape) {
    return { state, action: { kind: "answer", response: refusal(menu) } };
  }
  return { state, action: NONE };
}

/** More letters than any confirmation word has. */
const MAX_WORD_LETTERS = 20;

/**
 * One key in the danger step (generic-ask D7, variant A): the word is TYPED and
 * Enter sends the option's answer only when the step has been up for `ARM_MS`,
 * the word matches and the option is still offered, still risky. Anything else
 * sends nothing and leaves the step open.
 */
function stepDanger(
  state: Extract<ReplyMode, { mode: "danger" }>,
  char: string,
  key: Key,
  ctx: DialogContext,
): DialogStep {
  if (key.escape) {
    return { state: MENU, action: NONE };
  }
  if (key.backspace || key.delete) {
    return { state: { ...state, text: state.text.slice(0, -1) }, action: NONE };
  }
  if (key.return) {
    const choice = ctx.menu.choices.find(
      (c): c is PermissionChoice => c.danger !== undefined && c.optionId === state.optionId,
    );
    if (
      choice?.danger === undefined ||
      !isArmed(state.openedAt, ctx.now) ||
      state.text.toLowerCase() !== choice.danger.word
    ) {
      return { state, action: NONE };
    }
    return { state, action: { kind: "answer", response: choice.response } };
  }
  if (!key.ctrl && !key.meta && /^[a-zA-Z]+$/.test(char)) {
    const text = (state.text + char).slice(0, MAX_WORD_LETTERS);
    return { state: { ...state, text }, action: NONE };
  }
  return { state, action: NONE };
}

/** A digit a person could have typed into the minutes field. */
function isMinuteDigit(char: string): boolean {
  return char.length === 1 && char >= "0" && char <= "9";
}

/**
 * One key in the option's number field (the lease's MINUTES,
 * docs/feat/desktop-control-d4c.md D7). Digits append (up to `max`'s),
 * Backspace deletes, and Enter answers — but only for text `parseFieldValue`
 * accepts, so the value on the wire is always inside the bounds (the daemon
 * re-checks it anyway). Escape and the arrows leave the field: moving off the
 * row must never keep typing hidden.
 */
function stepMinutes(
  state: Extract<ReplyMode, { mode: "minutes" }>,
  char: string,
  key: Key,
  ctx: DialogContext,
): DialogStep {
  if (key.escape) {
    return { state: { mode: "menu" }, action: NONE };
  }
  if (key.upArrow || key.downArrow) {
    const n = ctx.menu.choices.length;
    const delta = key.upArrow ? -1 : 1;
    return {
      state: { mode: "menu" },
      action: { kind: "select", index: (ctx.selected + delta + n) % n },
    };
  }
  if (key.backspace || key.delete) {
    // Deleting the last digit closes the field: the row is back on its prefilled
    // default (10), so the label never says a number Enter would not send.
    const text = state.text.slice(0, -1);
    return { state: text === "" ? { mode: "menu" } : { mode: "minutes", text }, action: NONE };
  }
  const field = ctx.menu.field;
  if (isMinuteDigit(char)) {
    const full = field !== undefined && state.text.length >= fieldDigits(field);
    return {
      state: { mode: "minutes", text: full ? state.text : state.text + char },
      action: NONE,
    };
  }
  if (key.return) {
    const minutes = field === undefined ? null : parseFieldValue(field, state.text);
    const row = ctx.menu.choices.find((c) => c.minutesField === true);
    // Invalid or empty: nothing is answered and the caption says why. A lease is
    // an approval, so the arming window gates it like any other (quit-enter-ask).
    if (row === undefined || minutes === null || !ctx.armed) {
      return { state, action: NONE };
    }
    return {
      state,
      action: { kind: "answer", response: { ...row.response, value: minutes } },
    };
  }
  return { state, action: NONE };
}

function stepField(
  state: Extract<ReplyMode, { mode: "reply" }>,
  char: string,
  key: Key,
  ctx: DialogContext,
): DialogStep {
  const editor = state.editor;
  if (key.escape) {
    // Back to the menu; the draft stays for this request.
    return { state: { mode: "menu", draft: editor }, action: NONE };
  }
  const edit = (next: EditorState): DialogStep => ({
    state: { mode: "reply", editor: next },
    action: NONE,
  });
  const action = resolveLineInput(char, key, {
    value: editor.value,
    cursor: editor.cursor,
    platform: ctx.platform,
  });
  switch (action.kind) {
    case "submit": {
      const text = editor.value;
      // Empty or blank: the plain `n` answer (owner Q2). Else the reply option's
      // own answer with the words: a refusal with words, or a question's answer.
      const row = ctx.menu.keys.t !== undefined ? ctx.menu.choices[ctx.menu.keys.t] : undefined;
      if (text.trim() !== "" && row === undefined) {
        return { state, action: NONE };
      }
      const response: PermissionResponse =
        text.trim() === "" || row === undefined
          ? refusal(ctx.menu)
          : { ...row.response, message: text };
      return { state, action: { kind: "answer", response } };
    }
    case "newline":
      // As the main input: the trailing `\` becomes the line break.
      return {
        state: insertReply({ mode: "reply", editor: deleteBack(editor) }, "\n", ctx.maxChars),
        action: NONE,
      };
    case "insert":
      return { state: insertReply(state, action.text, ctx.maxChars), action: NONE };
    case "pasteClipboard":
      return { state, action: { kind: "pasteClipboard" } };
    case "moveVertical":
      return edit(moveVertical(editor, action.dir, action.extend));
    case "moveWord":
      return edit(moveWord(editor, action.dir, action.extend));
    case "moveCursor":
      return edit(moveCursor(editor, action.delta, action.extend));
    case "moveLine":
      return edit(moveLine(editor, action.edge, action.extend));
    case "deleteBack":
      return edit(deleteBack(editor));
    case "deleteWord":
      return edit(deleteWord(editor, action.dir));
    // No history and no transcript scroll inside the dialog.
    default:
      return { state, action: NONE };
  }
}

export interface ReplyView {
  readonly prompt: string;
  /** The field: at most `MAX_REPLY_ROWS`, scrolled to the cursor. */
  readonly rows: readonly InputRow[];
  readonly footer: string;
}

/** The open field as rows (`inputRender`, like the main input), with its footer and counter. */
export function replyView(state: ReplyMode, columns: number, maxChars: number): ReplyView {
  const editor = state.mode === "reply" ? state.editor : EMPTY_EDITOR;
  const width = Math.max(10, columns - 2);
  const { rows } = inputRender(editor.value, editor.cursor, editor.anchor, MAX_REPLY_ROWS, width);
  const length = editor.value.length;
  // The counter from 80 % of the limit.
  const counter = maxChars > 0 && length * 5 >= maxChars * 4 ? ` · ${length}/${maxChars}` : "";
  return { prompt: REPLY_PROMPT, rows, footer: `${REPLY_FOOTER}${counter}` };
}

/** A refused call's row head (owner Q-A: no label, no quotes). */
export const DENIED_LABEL = "✗ Denied";
const DENIED_PREFIX = `${DENIED_LABEL} · `;

/**
 * A refused call's body when the person replied: `✗ Denied · <text>`, its
 * continuation lines indented under the text (trailing newlines dropped).
 */
export function denialReplyLines(reply: string): string[] {
  const indent = " ".repeat(DENIED_PREFIX.length);
  return reply
    .replace(/\n+$/, "")
    .split("\n")
    .map((line, i) => (i === 0 ? `${DENIED_PREFIX}${line}` : `${indent}${line}`));
}

/**
 * Why a draft went back to the main input, and what the notice says: closed
 * here (`withdrawn` / `approved` / `answered`), or a sent reply the runtime
 * handed back (`AnswerLostCause`) — each told as it really happened.
 */
export type OrphanCause = "withdrawn" | "approved" | "answered" | AnswerLostCause;

export function orphanNotice(cause: OrphanCause): Notice {
  switch (cause) {
    case "approved":
      return info("Auto-accept approved it", "your reply is back in the input");
    case "answered":
      return info("Reply not delivered", "you answered without it · it is back in the input");
    case "settled":
      return info(
        "Reply not delivered",
        "the request was already settled · it is back in the input",
      );
    case "session-lost":
      return warning("Reply not delivered", "the session was lost · it is back in the input");
    case "failed":
      return warning("Reply not delivered", "the send failed · it is back in the input");
    case "unreplyable":
      return info(
        "Reply not delivered",
        "this agent does not take a reply · it is back in the input",
      );
    default:
      return info("Reply not delivered", "the request was withdrawn · it is back in the input");
  }
}
