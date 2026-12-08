/**
 * The permission dialog's keys and its reply field, pure and React-free
 * (docs/feat/permission-reply.md): "No, let's talk about it" opens a text
 * field whose text goes to the model with the refusal. Every key decision is
 * here — the menu's shortcuts, the field's editing (`resolveLineInput` over
 * `editor.ts`, as the main input), the clip to `maxChars` — so `App` only
 * executes the returned action and `PermissionPrompt` only draws the view.
 */
import type { AnswerLostCause, Notice, PermissionResponse } from "@tentacle/core";
import { info, parseLeaseMinutes, warning } from "@tentacle/core";
import type { Key } from "ink";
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
import type { PermissionChoice } from "./permission-ui.ts";

/**
 * The dialog's mode: the menu (with the field's draft, kept while the same
 * request is up), the reply field open, or the lease's MINUTES field open
 * (docs/feat/desktop-control-d4c.md D7) — that one has no cursor: it is the
 * lease row's own label, and `text` is what has been typed into it.
 */
export type ReplyMode =
  | { readonly mode: "menu"; readonly draft?: EditorState }
  | { readonly mode: "reply"; readonly editor: EditorState }
  | { readonly mode: "minutes"; readonly text: string };

export const MENU: ReplyMode = { mode: "menu" };

/** What `App` executes for a key. */
export type DialogAction =
  | { readonly kind: "none" }
  | { readonly kind: "select"; readonly index: number }
  | {
      readonly kind: "answer";
      readonly response: PermissionResponse;
      /**
       * The chosen row also turns the browser switch on (a browser ask's third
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
  readonly choices: readonly PermissionChoice[];
  readonly selected: number;
  /** The request's `reply.maxChars` (0 when it takes none). */
  readonly maxChars: number;
  /** The arming window has passed: approving keys answer (see `ARM_MS`). */
  readonly armed: boolean;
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
 */
export const ARM_MS = 500;

/**
 * Has a dialog shown since `shownAt` been up for `ARM_MS`? `null` (never
 * shown) is disarmed. A backwards clock jump keeps it disarmed until real time
 * passes `ARM_MS` beyond the stamp — fail safe: it can block an approval, never
 * grant one.
 */
export function isArmed(shownAt: number | null, now: number): boolean {
  return shownAt !== null && now - shownAt >= ARM_MS;
}

/** The field's prompt row, footer and visible rows. */
export const REPLY_PROMPT = "Tell the agent why, or what to do instead:";
const REPLY_FOOTER = " enter send · esc back · empty = No";
export const MENU_FOOTER = " ↑↓ choose · enter confirm · y/a/n · esc deny";
export const MENU_FOOTER_REPLY = " ↑↓ choose · enter confirm · y/a/n/t · esc deny";
export const MAX_REPLY_ROWS = 4;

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
 * (`buildPermissionChoices`, `permissionCaption`) so the label, the answer and
 * the caption all say the same number (docs/feat/desktop-control-d4c.md D7).
 */
export function leaseMinutesOf(state: ReplyMode): string {
  return state.mode === "minutes" ? state.text : "";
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
  // Only the menu carries a draft; the minutes field never opens the reply field.
  const draft = state.mode === "menu" ? state.draft : undefined;
  return { mode: "reply", editor: draft ?? EMPTY_EDITOR };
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
  const { choices, selected } = ctx;
  const n = choices.length;
  const replyable = choices.some((c) => c.reply === true);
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
  if (key.upArrow) {
    return { state, action: { kind: "select", index: (selected - 1 + n) % n } };
  }
  if (key.downArrow) {
    return { state, action: { kind: "select", index: (selected + 1) % n } };
  }
  // A digit on a row that carries the minutes field opens it
  // (docs/feat/desktop-control-d4c.md D7): the lease's duration is typed into
  // the row itself, so the menu never grows an option or a row for it.
  if (choices[selected]?.minutesField === true && isMinuteDigit(char)) {
    return { state: { mode: "minutes", text: char }, action: NONE };
  }
  if (key.return) {
    const choice = choices[selected];
    if (choice?.reply) {
      return { state: open(state), action: NONE };
    }
    return answer(choice?.response ?? { allowed: false }, choice?.browserAuto);
  }
  // A question's approving row is the FIELD: `y` opens it, `a` has no meaning —
  // a bare allow would be an empty answer.
  const answersByText = choices.some((c) => c.reply === true && c.response.allowed === true);
  if (answersByText && (char === "y" || char === "a")) {
    return char === "y" ? { state: open(state), action: NONE } : { state, action: NONE };
  }
  if (char === "y") {
    return answer({ allowed: true, scope: "once" });
  }
  if (char === "a") {
    // `a` means "and don't ask again": on a share the second row is PUBLIC,
    // which no quick key picks (docs/feat/session-apps-container-ports.md).
    return choices[1]?.response.choice === undefined
      ? answer(choices[1]?.response ?? { allowed: true, scope: "session" })
      : { state, action: NONE };
  }
  if (char === "t" && replyable) {
    return { state: open(state), action: NONE };
  }
  if (char === "n" || key.escape) {
    return { state, action: { kind: "answer", response: { allowed: false } } };
  }
  return { state, action: NONE };
}

/** A digit a person could have typed into the minutes field. */
function isMinuteDigit(char: string): boolean {
  return char.length === 1 && char >= "0" && char <= "9";
}

/** At most three digits: no lease is longer than 240 minutes. */
const MAX_MINUTES_DIGITS = 3;

/**
 * One key in the lease's MINUTES field (docs/feat/desktop-control-d4c.md D7).
 * Digits append (up to three), Backspace deletes, and Enter answers the lease —
 * but only for text `parseLeaseMinutes` accepts, so the value on the wire is
 * always a real lease length (the daemon re-checks it anyway). Escape and the
 * arrows leave the field: moving off the row must never keep typing hidden.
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
    const n = ctx.choices.length;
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
  if (isMinuteDigit(char)) {
    return {
      state: {
        mode: "minutes",
        text: state.text.length >= MAX_MINUTES_DIGITS ? state.text : state.text + char,
      },
      action: NONE,
    };
  }
  if (key.return) {
    const minutes = parseLeaseMinutes(state.text);
    // Invalid or empty: nothing is answered and the caption says why. A lease is
    // an approval, so the arming window gates it like any other (quit-enter-ask).
    if (minutes === null || !ctx.armed) {
      return { state, action: NONE };
    }
    return {
      state,
      action: {
        kind: "answer",
        response: { allowed: true, scope: "once", choice: "lease", leaseMinutes: minutes },
      },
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
      // Empty or blank: a plain No (owner Q2). The client normalizes the rest.
      // A QUESTION's field is its answer (`allowed: true + message`); every
      // other reply is a refusal with words (a2a-client C6).
      const answers = ctx.choices.find((c) => c.reply === true)?.response.allowed === true;
      const response: PermissionResponse =
        text.trim() === "" ? { allowed: false } : { allowed: answers, message: text };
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
