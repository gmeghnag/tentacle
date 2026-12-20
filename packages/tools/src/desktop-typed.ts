/**
 * The words about a text that did not go in whole (docs/feat/desktop-whole-pc.md,
 * «Typed text»): what typing left out at its start, and how far it got when it was cut
 * short. PURE. The counts are the helper's (UTF-16 units, as `String.length`).
 */

const REST_SHOWN = 30;

/** "a", "a and b", "a, b and c". */
function listed(items: readonly string[], last: string): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`;
}

/**
 * Newlines were left out and the text after them went in. Told only that, a model writes the
 * whole document again (docs/fix/desktop-hand-test.md, b).
 */
export function joinsBeforeWords(text: string, leftOut: number): string | undefined {
  if (leftOut >= text.length || !/[\r\n]/.test(text.slice(0, leftOut))) return undefined;
  return "so it follows the text before with no new line. Correct only that point, do not write the rest again; from now on put the newlines at the END of the text before";
}

/** From this length on a text with no newline in it is a piece of a document, not of a form. */
const PIECE_CHARS = 200;

/**
 * A long text came in pieces and nothing was put between them: measured, the model forgets
 * the blank line there and writes everything again (docs/fix/desktop-hand-test.md, b). Said
 * right after the piece, while it can still act on it. `undefined`: nothing to say.
 */
export function nextJoinsWords(text: string): string | undefined {
  const piece = text.length >= PIECE_CHARS || /[\r\n]/.test(text);
  if (!piece || /[\r\n]$/.test(text)) return undefined;
  return "it does not end with a newline, so what you type next goes on the same line. If a new paragraph comes next, first make the line break with the keys this window uses for one (in a chat or a form Return sends)";
}

/** A name field's last newline is Return: it was pressed, or a Stop left it. */
export type ReturnKey = "pressed" | "left";

/**
 * What the helper left out at the start of `text`, or `undefined` for nothing. A
 * keyboard event that begins with a newline or a tab is the KEY to an app, so typing
 * never sends one; the model asks for it as a key, judged as one. `returnKey` is
 * the name-field exception: there a last newline IS Return, so the words must not
 * say that typing never presses it.
 */
export function leftOutWords(
  text: string,
  leftOut: number,
  returnKey?: ReturnKey,
): string | undefined {
  const out = text.slice(0, leftOut);
  if (out === "") return undefined;
  const lines = out.match(/\r\n|\r|\n/g)?.length ?? 0;
  const tabs = out.match(/\t/g)?.length ?? 0;
  const others = out.replace(/[\r\n\t]/g, "").length;
  const kinds = [
    { count: lines, name: "newline", key: "Return", chord: '"return"' },
    { count: tabs, name: "tab", key: "Tab", chord: '"tab"' },
    { count: others, name: "control character" },
  ].filter((kind) => kind.count > 0);
  const total = lines + tabs + others;
  const what = kinds.map((k) => (k.count === 1 ? k.name : `${k.count} ${k.name}s`));
  // In a name field the last newline is Return, so «never presses Return» would
  // be false for the very same call.
  const keys = kinds.flatMap((k) =>
    k.key === undefined || (returnKey !== undefined && k.key === "Return") ? [] : [k],
  );
  const head = `the ${listed(what, "and")} at its start ${total === 1 ? "was" : "were"} left out`;
  const said =
    keys.length === 0
      ? head
      : `${head}: typing never presses ${listed(
          keys.map((k) => k.key),
          "or",
        )}. To press ${keys.length === 1 ? "it" : "one"}, use desktop_keys ${listed(
          keys.map((k) => k.chord),
          "or",
        )}`;
  return returnKey === "pressed" ? `${said}; the last newline was pressed as Return` : said;
}

/**
 * The units no typed event may begin with: the C0 controls, Delete, and macOS's
 * function-key codes U+F700–U+F7FF (the helper's `isControlUnit`).
 */
function isControlUnit(unit: number): boolean {
  return unit < 0x20 || unit === 0x7f || (unit >= 0xf700 && unit <= 0xf7ff);
}

/**
 * How many units at the start the helper leaves out and says (its `leftOut`): the whole
 * leading run no event may begin with. This is `textEvents` in Input.swift, and the
 * shared table test pins it.
 */
export function leadingControls(text: string): number {
  let at = 0;
  while (at < text.length && isControlUnit(text.charCodeAt(at))) at += 1;
  return at;
}

/**
 * How much of `text` is in when it was cut short after `typed` units, so the model goes
 * on from there. `undefined`: the count cannot be about this text.
 */
export function typedSoFar(text: string, typed: number, returnKey?: ReturnKey): string | undefined {
  if (typed > text.length) return undefined;
  const lead = leadingControls(text);
  const left = leftOutWords(text, lead, returnKey);
  const leftWords = left === undefined ? "" : `; ${left}`;
  if (typed <= lead) {
    const none = `typed none of the ${text.length} characters`;
    // Nothing of the name went in; the Return did not either.
    return returnKey === "left" ? `${none}${leftWords}; Return did not` : none;
  }
  const head = `typed the first ${typed} of ${text.length} characters`;
  const rest = Array.from(text.slice(typed));
  const shown = JSON.stringify(rest.slice(0, REST_SHOWN).join(""));
  const starts =
    rest.length === 0
      ? ""
      : `; the rest starts with ${shown}${rest.length > REST_SHOWN ? "…" : ""}`;
  const returnWords = returnKey === "left" ? "; the name went in, Return did not" : "";
  return `${head}${starts}${leftWords}${returnWords}`;
}
