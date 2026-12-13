// How a `type` act becomes trusted input (docs/fix/browser-type-real-input.md).
// Pure and chrome-free: `ops.js` executes the plan, every decision is here.
//
// Step 0 (2026-12-13) proved the shape on trenitalia.com's station autocomplete:
// per-code-point `Input.dispatchKeyEvent` keyDown(text)/keyUp opens AND fills the
// list; `Input.insertText` alone opened it and never filled it; today's value
// assignment (`page.js` type()) never opened it at all.

/** Up to this many code points go as keystrokes (a widget listening to keys sees them). */
export const KEYS_MAX = 256;
/** A longer text: that many tail code points go as keystrokes, the head as one insertText. */
export const KEYS_TAIL = 16;

const keyDown = (ch) => ({
  method: "Input.dispatchKeyEvent",
  params: { type: "keyDown", key: ch, text: ch, unmodifiedText: ch },
});

const keyUp = (ch) => ({ method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: ch } });

/** The exact pair Step 0 proved: one code point, as a user's key press. */
export function keyEvents(ch) {
  return [keyDown(ch), keyUp(ch)];
}

/** A real Enter: a form submits on `char` with `\r`, as it does for a user. */
export const ENTER_EVENTS = [
  {
    method: "Input.dispatchKeyEvent",
    params: {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    },
  },
  {
    method: "Input.dispatchKeyEvent",
    params: {
      type: "char",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      text: "\r",
      unmodifiedText: "\r",
    },
  },
  {
    method: "Input.dispatchKeyEvent",
    params: {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    },
  },
];

/** Delete on the selection: an empty `text` clears the field, as it does for a user. */
export const DELETE_EVENTS = [
  {
    method: "Input.dispatchKeyEvent",
    params: {
      type: "rawKeyDown",
      key: "Delete",
      code: "Delete",
      windowsVirtualKeyCode: 46,
      nativeVirtualKeyCode: 46,
    },
  },
  {
    method: "Input.dispatchKeyEvent",
    params: {
      type: "keyUp",
      key: "Delete",
      code: "Delete",
      windowsVirtualKeyCode: 46,
      nativeVirtualKeyCode: 46,
    },
  },
];

/** Code points, so a surrogate pair (an emoji) is ONE key pair, never half of one. */
const codePoints = (text) => [...String(text ?? "")];

/**
 * The commands one `type` needs, or why it must fall back to setting the value.
 *
 * `attachable` / `declined` / `focused` are the caller's observations: no
 * debugger (another one is attached, the user cancelled the infobar) or a field
 * that did not take focus means NO command is sent — text would go elsewhere.
 */
export function typePlan({
  text,
  submit = false,
  attachable = true,
  declined = false,
  focused = true,
  multiline = false,
}) {
  // `multiline` is the target's own fact (the focus phase's reply): a textarea
  // or a contentEditable can hold a newline, a plain input cannot.
  const why = declined
    ? "the debugging bar was cancelled on this tab"
    : !attachable
      ? "the debugger cannot attach to this tab (another debugger is attached?)"
      : !focused
        ? "the field did not take focus, so keys would go to another element"
        : undefined;
  if (why !== undefined) return { via: "value", why };

  const raw = codePoints(text);
  // In a single-line field Enter is an implicit form SUBMIT (Review round 1,
  // HIGH): a `\n` the model merely put in `text` must never press it — only
  // `submit` does. Normalise CRLF on a multiline target, drop it otherwise.
  const cps = multiline
    ? codePoints(
        String(text ?? "")
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n"),
      )
    : raw.filter((ch) => ch !== "\n" && ch !== "\r");
  // A CRLF shortened by the normalisation was NOT dropped: nothing is said.
  const droppedBreaks = multiline ? 0 : raw.length - cps.length;
  const head = cps.length > KEYS_MAX ? cps.slice(0, cps.length - KEYS_TAIL).join("") : "";
  const tail = cps.length > KEYS_MAX ? cps.slice(-KEYS_TAIL) : cps;
  const commands = [];
  if (head !== "") commands.push({ method: "Input.insertText", params: { text: head } });
  if (cps.length === 0) commands.push(...DELETE_EVENTS);
  for (const ch of tail) {
    // A textarea's newline is Enter (a key, as a user's is), never a `key: "\n"`.
    commands.push(...(ch === "\n" ? ENTER_EVENTS : keyEvents(ch)));
  }
  if (submit) commands.push(...ENTER_EVENTS);
  return {
    via: "keys",
    ...(cps.length > KEYS_MAX ? { bulk: true } : {}),
    ...(droppedBreaks > 0 ? { droppedBreaks } : {}),
    commands,
  };
}

/** What one key pair adds to the page's reply budget (a widget may parse per key). */
export const KEY_PAIR_MS = 10;

/** How long the whole perform may take: the page's reply budget plus one per key pair. */
export function typeBudgetMs(text, base) {
  const n = codePoints(text).length;
  const pairs = n === 0 ? 1 : Math.min(n, KEYS_MAX);
  return base + KEY_PAIR_MS * pairs;
}
