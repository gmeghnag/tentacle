/**
 * The plan of ONE `tentacle config` edit (docs/feat/config-set.md): parse the
 * user's jsonc text, apply the change in memory, validate the WHOLE file
 * against the schema, and only then — if that passed — compute the text edit
 * with jsonc-parser's `modify` + `applyEdits` and RE-CHECK that the new text
 * holds exactly the value that was validated.
 *
 * Why the re-check: two separate code paths touch the value (the in-memory apply
 * that zod validated, and jsonc-parser's text edit). `config.jsonc` is the
 * user's only config file, so a mismatch between what was validated and what
 * lands on disk must be refused, never written.
 *
 * Why `modify` and not `JSON.stringify`: the scaffold is a commented guide the
 * user reads, so comments, layout and key order outside the touched node are
 * kept byte for byte (docs/eval/config-cli.md A3/Q9, pinned by T10).
 *
 * Why `modify` WITHOUT `formattingOptions`, and a splice of our own: jsonc-parser
 * formats an insert by expanding the edit to EVERY WHOLE LINE it touches
 * (`impl/edit.js:159-166` — "insert or remove") and reformatting those lines, so
 * appending a key after a sibling written on one line (`"tui": { "theme": "dark" }`)
 * rewrote that sibling into four lines — a byte change outside the touched node,
 * against T10 (docs/feat/config-set.md, round 3). The edits `modify` returns with
 * no formatting options are minimal splices; `spliceInsert` + `propertyText` then
 * lay out ONLY the new property's text, with the file's own indent width and EOL.
 *
 * Pure: no file I/O, no env, no registry. `config-run.ts` reads and writes.
 */
import {
  type Edit,
  type FormattingOptions,
  type ParseError,
  applyEdits,
  format,
  modify,
  parse,
  printParseErrorCode,
  stripComments,
} from "jsonc-parser";
import type { FileConfig } from "./schema.ts";
import {
  ignoredKeysOf,
  parseConfigTolerant,
  retiredKeyOf,
  retiredKeyText,
} from "./unknown-keys.ts";

/** What an edit does at its path. */
export type EditOp =
  | { readonly kind: "set"; readonly value: unknown }
  | { readonly kind: "delete" };

/** A refusal: one line, optional detail lines (every schema issue) and a hint. */
export interface EditFailure {
  readonly ok: false;
  readonly error: string;
  readonly details?: readonly string[];
  readonly hint?: string;
}

/** A successful plan: the new text, and what it was validated to hold. */
export interface EditPlan {
  readonly ok: true;
  /** The whole new file text, comments and layout intact outside the edit. */
  readonly text: string;
  /** The edited document's value (what `text` re-parses to). */
  readonly value: unknown;
  /** The same value after `FileConfigSchema` (zod's output, e.g. inferred `type`). */
  readonly config: FileConfig;
}

export type PlanResult = EditPlan | EditFailure;

export function fail(
  error: string,
  extra: { details?: readonly string[]; hint?: string } = {},
): EditFailure {
  return {
    ok: false,
    error,
    ...(extra.details !== undefined && extra.details.length > 0 ? { details: extra.details } : {}),
    ...(extra.hint !== undefined ? { hint: extra.hint } : {}),
  };
}

/** A plain JSON object (not an array, not `null`). */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every jsonc parse error of `text`, as `CODE at offset N`, or the value. An
 * empty file — or one holding nothing but comments, which the scaffold invites a
 * user to keep — is `{}`: jsonc-parser reports a missing symbol there, but a file
 * with no setting in it means no setting, and `set` then writes a valid one.
 */
export function parseConfigText(
  text: string,
): { readonly ok: true; readonly value: unknown } | EditFailure {
  if (stripComments(text).trim() === "") {
    return { ok: true, value: {} };
  }
  const errors: ParseError[] = [];
  let value: unknown;
  try {
    value = parse(text, errors, { allowTrailingComma: true });
  } catch (error) {
    return fail(`cannot read the file: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (errors.length > 0) {
    return fail("the file is not valid JSONC", {
      details: errors.map((e) => `${printParseErrorCode(e.error)} at offset ${e.offset}`),
      hint: "fix the file by hand (or delete it) — nothing was changed",
    });
  }
  // `null` stays `null`: a document that is not an object is refused by the caller.
  return { ok: true, value: value === undefined ? {} : value };
}

/**
 * One zod issue as a line: `path: message` (the loader prints only `issues[0]`).
 *
 * The message is REBUILT from the issue's code and its expected set, never
 * forwarded: zod's own text ends in `received '<the value>'` for an enum, literal
 * or union, which echoes a stored value into an error (MEDIUM-4 — a file with
 * `"tools":{"execution":"sk-…"}` printed the value). Path + what was expected is
 * the whole diagnostic; the value is already in the user's file.
 */
function issueLine(issue: {
  readonly code?: string;
  readonly path: readonly (string | number)[];
  readonly message: string;
  readonly expected?: unknown;
  readonly options?: readonly unknown[];
}): string {
  const path = issue.path.map(String).join(".");
  const message = forwardedMessage(issue);
  return path === "" ? message : `${path}: ${message}`;
}

/** The issue's message, with any echoed value removed. */
function forwardedMessage(issue: {
  readonly code?: string;
  readonly message: string;
  readonly expected?: unknown;
  readonly options?: readonly unknown[];
}): string {
  const expected = expectedText(issue);
  if (expected !== undefined) {
    return expected;
  }
  // Anything else (a schema's own `superRefine` message, a `min(1)`) already
  // names no value; a `received '…'` tail is dropped where one appears anyway.
  return issue.message.replace(/,?\s*received\s+.*$/i, "").replace(/\s+$/, "");
}

/** What the issue expected, from its code and options — never the value it got. */
function expectedText(issue: {
  readonly code?: string;
  readonly expected?: unknown;
  readonly options?: readonly unknown[];
}): string | undefined {
  const options = issue.options;
  if (options !== undefined && options.length > 0) {
    const listed = options.map((option) => `'${String(option)}'`).join(" | ");
    return issue.code === "invalid_enum_value"
      ? `Invalid enum value. Expected ${listed}`
      : `Expected ${listed}`;
  }
  if (typeof issue.expected === "string" && issue.code === "invalid_type") {
    return `Expected ${issue.expected}`;
  }
  return undefined;
}

function issueLines(error: {
  issues: readonly {
    readonly path: readonly (string | number)[];
    readonly message: string;
    readonly code?: string;
    readonly expected?: unknown;
    readonly options?: readonly unknown[];
    readonly unionErrors?: readonly {
      readonly issues: readonly {
        readonly path: readonly (string | number)[];
        readonly message: string;
        readonly code?: string;
        readonly expected?: unknown;
        readonly options?: readonly unknown[];
      }[];
    }[];
  }[];
}): string[] {
  return error.issues.flatMap((issue) => {
    // A union (`model`: an alias string OR the old settings object,
    // docs/feat/model-providers.md D1) otherwise collapses every branch into one
    // `model: Invalid input`. The branch that got FURTHEST names the real
    // mistake (`model.provider`), so report those instead — a branch that failed
    // on the value's own type says nothing the path does not.
    const branches = issue.unionErrors?.flatMap((one) => one.issues) ?? [];
    const deeper = branches.filter((branch) => branch.path.length > issue.path.length);
    if (deeper.length > 0) {
      return deeper.map((branch) => issueLine(branch));
    }
    return [issueLine(issue)];
  });
}

/**
 * Validate the WHOLE document against `FileConfigSchema` — every issue, not the
 * first (`load.ts:85` prints `issues[0]`), so a cross-field rule
 * (`subagents.agentTaskDescription` vs `…File`, `schema.ts:250-257`) and a
 * second typo are all reported at once.
 */
export function validateFileConfig(
  value: unknown,
  /**
   * The ignored (unknown, non-typo) key paths the document ALREADY had — a file
   * written for a newer tentacle stays editable. When given, an edit that ADDS
   * one is refused (D7); omitted, ignored keys are accepted.
   */
  alreadyIgnored?: readonly string[],
): { readonly ok: true; readonly config: FileConfig } | EditFailure {
  const parsed = parseConfigTolerant(value);
  if (parsed.ok) {
    const added = alreadyIgnored
      ? parsed.ignored.filter((key) => !alreadyIgnored.includes(key.path))
      : [];
    const retired = added.find((key) => key.retired !== undefined);
    if (retired !== undefined) {
      return fail(
        retiredKeyText(retired.path, {
          why: retired.retired ?? "",
          ...(retired.deprecated === true ? { deprecated: true as const } : {}),
        }),
      );
    }
    if (added.length > 0) {
      return fail(
        `the result would add a key this version does not know (${added.map((key) => key.path).join(", ")})`,
        { hint: "check the spelling, or update tentacle" },
      );
    }
    return { ok: true, config: parsed.config };
  }
  const issues = issueLines({
    issues: parsed.issues as Parameters<typeof issueLines>[0]["issues"],
  });
  return fail(
    `the result would not be valid config (${issues.length} issue${issues.length === 1 ? "" : "s"})`,
    {
      details: issues,
    },
  );
}

/** A deep copy of a parsed JSON value (so the caller's document is untouched). */
const copy = (value: unknown): unknown => structuredClone(value);

/**
 * Structural equality of two parsed JSON values, ignoring object key ORDER (a
 * text edit may insert a key elsewhere than the in-memory apply did).
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
    );
  }
  return false;
}

/** Where an edit failed: the concrete path, joined back the way it was written. */
const at = (segments: readonly string[]): string => segments.join(".");

/**
 * Apply one edit to a parsed document, in memory: create missing parents for a
 * `set` (jsonc-parser's `modify` does the same in the text), refuse a parent
 * that is not an object, and refuse a `delete` of a path that is not there.
 */
export function applyEdit(
  value: unknown,
  segments: readonly string[],
  op: EditOp,
): { readonly ok: true; readonly value: unknown } | EditFailure {
  const root = copy(value);
  if (segments.length === 0) {
    return fail("no key given");
  }
  if (!isJsonObject(root)) {
    return fail("the config file's root is not a JSON object", {
      hint: "fix the file by hand — tentacle cannot edit a non-object document",
    });
  }
  let parent = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const key = segments[i] ?? "";
    if (!Object.hasOwn(parent, key) || parent[key] === undefined) {
      if (op.kind === "delete") {
        return fail(`${at(segments.slice(0, i + 1))} is not set`);
      }
      const child: Record<string, unknown> = {};
      parent[key] = child;
      parent = child;
      continue;
    }
    const child = parent[key];
    if (!isJsonObject(child)) {
      return fail(`${at(segments.slice(0, i + 1))} is not a JSON object`, {
        hint: "set a value inside it, or unset it first",
      });
    }
    parent = child;
  }
  const leaf = segments[segments.length - 1] ?? "";
  if (op.kind === "delete") {
    if (!Object.hasOwn(parent, leaf)) {
      return fail(`${at(segments)} is not set`);
    }
    delete parent[leaf];
    return { ok: true, value: root };
  }
  parent[leaf] = copy(op.value);
  return { ok: true, value: root };
}

/** What a path currently holds in a parsed document. */
export function readPath(
  value: unknown,
  segments: readonly string[],
): { readonly found: true; readonly value: unknown } | { readonly found: false } {
  let node: unknown = value;
  for (const segment of segments) {
    if (!isJsonObject(node) || !Object.hasOwn(node, segment)) {
      return { found: false };
    }
    node = node[segment];
  }
  return { found: true, value: node };
}

/**
 * The indentation and line endings to write a NEW node with, read from the file
 * itself: jsonc-parser defaults to two spaces, which on a tab-indented file
 * emits a mixed-indent node (verified: `.tentacle/tmp/config-set/probe-edge2.ts`).
 */
/** The file's own style, with the three fields this module reads made known. */
interface FileStyle extends FormattingOptions {
  readonly insertSpaces: boolean;
  readonly tabSize: number;
  readonly eol: string;
}

export function formattingOf(text: string): FileStyle {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indented = text.split(/\r?\n/).find((line) => /^[ \t]+\S/.test(line));
  if (indented?.startsWith("\t") === true) {
    return { insertSpaces: false, tabSize: 1, eol };
  }
  const spaces = indented === undefined ? 0 : (/^ +/.exec(indented)?.[0].length ?? 0);
  return { insertSpaces: true, tabSize: spaces >= 1 && spaces <= 8 ? spaces : 2, eol };
}

/** The indent unit the file uses: one tab, or `tabSize` spaces. */
function indentUnit(options: FileStyle): string {
  return options.insertSpaces ? " ".repeat(options.tabSize) : "\t";
}

/** The leading whitespace of the line holding `offset`. */
function indentOfLine(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, offset))?.[0] ?? "";
}

/** The offset of the line break that ends the line holding `offset`. */
function endOfLine(text: string, offset: number): number {
  const eol = text.indexOf("\n", offset);
  if (eol < 0) {
    return text.length;
  }
  return text[eol - 1] === "\r" ? eol - 1 : eol;
}

/**
 * A new property's text, laid out the way the file holds its members: `"key":
 * value` at `indent`, a wrapped value one nesting level per unit, with the file's
 * EOL. Only this NEW text is ever formatted — never a byte already in the file.
 * (Round 3: jsonc-parser's `withFormatting` expands an insert to every WHOLE LINE
 * it touches and reformats those lines, `impl/edit.js:159-166`, so the previous
 * sibling was rewritten.)
 */
function propertyText(property: string, indent: string, options: FileStyle): string {
  // `keepLines: false` is what `withFormatting` itself uses (`impl/edit.js:167`):
  // an object/array goes one member per line, in the file's own indent style.
  const formatted = applyEdits(
    property,
    format(property, undefined, { ...options, keepLines: false }),
  ).replace(/\r?\n/g, options.eol);
  return `${indent}${formatted.split(options.eol).join(`${options.eol}${indent}`)}`;
}

/**
 * A new property placed after a SIBLING: only the new text is added, so a
 * sibling written on one line stays on one line, and a `// keep` comment after it
 * keeps its line and every one of its bytes (the comma goes before it).
 */
function afterSibling(
  text: string,
  offset: number,
  property: string,
  options: FileStyle,
): Edit[] | undefined {
  // The rest of the sibling's line, extended past a block comment that spans
  // lines: re-emitting it unchanged keeps every comment byte where the user put
  // it. (`indexOf`, not a regex: the opener is a literal two-character string.)
  let end = endOfLine(text, offset);
  const blockOpen = text.indexOf("/*", offset);
  if (blockOpen >= 0 && blockOpen < end) {
    const blockClose = text.indexOf("*/", blockOpen + 2);
    if (blockClose >= 0) {
      end = blockClose + 2;
    }
  }
  const rest = text.slice(offset, end);
  // A closing brace/bracket on the same line means the PARENT is written on one
  // line, so the file's own layout for a new member is not a line break — that is
  // the pre-round-3 shape, and this module does not change it (`{"a": 1}` still
  // gains its member on a line of its own, as jsonc-parser formats it). A brace
  // inside a comment is not one, hence the comment strip.
  if (/[}\]]/.test(stripComments(rest))) {
    return undefined;
  }
  const trailingComma = /^[ \t]*,/.test(rest);
  const line = propertyText(property, indentOfLine(text, offset), options);
  const content = `${trailingComma ? "" : ","}${rest}${options.eol}${line}${trailingComma ? "," : ""}`;
  return [{ offset, length: rest.length, content }];
}

/**
 * A new property as the FIRST member of an EMPTY object: `modify` splices it just
 * after the opening brace (`impl/edit.js:80-82`, no separator comma), so the
 * property goes on a line of its own at the indent such a member takes and the
 * closing brace back on the line the opening one started. (An object with members
 * never reaches here: it always inserts after the last one, above.)
 */
function firstMember(
  text: string,
  offset: number,
  property: string,
  options: FileStyle,
): Edit[] | undefined {
  if (text[offset - 1] !== "{") {
    return undefined;
  }
  const blank = /^[ \t]*/.exec(text.slice(offset))?.[0] ?? "";
  if (text[offset + blank.length] !== "}") {
    return undefined;
  }
  const outer = indentOfLine(text, offset - 1);
  const line = propertyText(property, `${outer}${indentUnit(options)}`, options);
  return [{ offset, length: blank.length, content: `${options.eol}${line}${options.eol}${outer}` }];
}

/**
 * An INSERT made byte-exact outside the text it adds: `modify`'s own edit only
 * says where the new member goes and what it says; the layout is spliced here.
 * `undefined` for a shape this does not handle (no object at `offset`) — the
 * caller then keeps jsonc-parser's formatting, which is the pre-round-3 path.
 */
function spliceInsert(text: string, edit: Edit, options: FileStyle): Edit[] | undefined {
  if (edit.content.startsWith(",")) {
    return afterSibling(text, edit.offset, edit.content.slice(1), options);
  }
  // Before a closing brace `modify` appends the separator comma to its content.
  return firstMember(text, edit.offset, edit.content.replace(/,$/, ""), options);
}

/**
 * The whole new text: an INSERT is spliced by this module (round 3); a REPLACE or
 * a DELETE keeps jsonc-parser's formatting, which is already byte-exact for a
 * replaced value — its range IS the value — and whose whole-line handling of a
 * removed member is what the user wants.
 */
function editedText(text: string, segments: readonly string[], op: EditOp): string {
  const value = op.kind === "set" ? op.value : undefined;
  const options = formattingOf(text);
  const [only] = modify(text, [...segments], value, {});
  if (only !== undefined && only.length === 0) {
    const spliced = spliceInsert(text, only, options);
    if (spliced !== undefined) {
      return applyEdits(text, spliced);
    }
  }
  return applyEdits(text, modify(text, [...segments], value, { formattingOptions: options }));
}

/**
 * jsonc-parser's `modify` leaves an ORPHAN comma when it empties an object whose
 * last member had a trailing comma (`{"tui":{"theme":"dark",}}` → `{"tui":{,}}`,
 * LOW-5), and drops the member before its own comma otherwise. The repair removes
 * exactly that comma: the parse error names its offset, so no other byte — and no
 * `,}` inside a STRING — can be touched (a blanket regex would).
 */
function repairOrphanComma(text: string): string | undefined {
  const errors: ParseError[] = [];
  parse(text, errors, { allowTrailingComma: true });
  if (errors.length !== 1) {
    return undefined;
  }
  const [error] = errors;
  if (error === undefined || printParseErrorCode(error.error) !== "ValueExpected") {
    return undefined;
  }
  if (text.slice(error.offset, error.offset + 1) !== ",") {
    return undefined;
  }
  // The whole line the comma was alone on goes with it: leaving an indent behind
  // would be a byte outside the removed member (the same rule LOW-6 pins).
  const lineStart = text.lastIndexOf("\n", error.offset - 1) + 1;
  const alone = text.slice(lineStart, error.offset).trim() === "";
  const lineEnd = text.indexOf("\n", error.offset);
  const restIsBlank = lineEnd >= 0 && text.slice(error.offset + 1, lineEnd).trim() === "";
  if (alone && restIsBlank && lineEnd > 0) {
    return `${text.slice(0, lineStart)}${text.slice(lineEnd + 1)}`;
  }
  return `${text.slice(0, error.offset)}${text.slice(error.offset + 1)}`;
}

/**
 * Several edits as ONE change (`tentacle config migrate`): each is applied in
 * memory and to the text, and only the final file is validated, because a file
 * halfway between two shapes is never valid. Same re-check as `planConfigEdit`.
 */
export function planConfigEdits(
  text: string,
  edits: readonly { readonly segments: readonly string[]; readonly op: EditOp }[],
): PlanResult {
  const parsed = parseConfigText(text);
  if (!parsed.ok) {
    return parsed;
  }
  let value = parsed.value;
  const before = ignoredKeysOf(parsed.value).map((key) => key.path);
  let edited = text;
  for (const { segments, op } of edits) {
    const retired = op.kind === "set" ? retiredKeyOf(segments) : undefined;
    if (retired !== undefined) {
      return fail(retiredKeyText(retired.path, retired));
    }
    const applied = applyEdit(value, segments, op);
    if (!applied.ok) {
      return applied;
    }
    value = applied.value;
    try {
      edited = editedText(edited, segments, op);
    } catch (error) {
      return fail(
        `cannot edit the file: ${error instanceof Error ? error.message : String(error)}`,
        { hint: "fix the file by hand — nothing was changed" },
      );
    }
    edited = repairOrphanComma(edited) ?? edited;
  }
  const validated = validateFileConfig(value, before);
  if (!validated.ok) {
    return validated;
  }
  const recheck = parseConfigText(edited);
  if (!recheck.ok || !sameValue(recheck.value, value)) {
    return fail("the edit would not write the value that was validated — nothing was changed");
  }
  return { ok: true, text: edited, value, config: validated.config };
}

/**
 * The edit plan, in the eval's order (A3 "Validate before write"): parse → apply
 * in memory → validate the whole → text edit → re-verify the text. A refusal
 * leaves the file untouched, because nothing has been written yet.
 */
export function planConfigEdit(input: {
  readonly text: string;
  readonly segments: readonly string[];
  readonly op: EditOp;
}): PlanResult {
  const parsed = parseConfigText(input.text);
  if (!parsed.ok) {
    return parsed;
  }
  // A retired key (docs/feat/browser-asks-simplify.md D8) is never set again,
  // even in a file that still has it; removing it is fine.
  const retired = input.op.kind === "set" ? retiredKeyOf(input.segments) : undefined;
  if (retired !== undefined) {
    return fail(retiredKeyText(retired.path, retired));
  }
  const applied = applyEdit(parsed.value, input.segments, input.op);
  if (!applied.ok) {
    return applied;
  }
  const validated = validateFileConfig(
    applied.value,
    ignoredKeysOf(parsed.value).map((key) => key.path),
  );
  if (!validated.ok) {
    return validated;
  }
  let edited: string;
  try {
    edited = editedText(input.text, input.segments, input.op);
  } catch (error) {
    // `modify` THROWS on a non-object document ("Can not add index to parent of
    // type number"): a refusal, never an escaping exception.
    return fail(`cannot edit the file: ${error instanceof Error ? error.message : String(error)}`, {
      hint: "fix the file by hand — nothing was changed",
    });
  }
  edited = repairOrphanComma(edited) ?? edited;
  // A NEW file — no text at all — gets the trailing newline a text file should
  // end with (jsonc-parser writes none). An existing file keeps exactly what it
  // had: an extra byte outside the touched node is against T10's property
  // (LOW-6), so a file that ended without a newline still ends without one.
  const text =
    /[\r\n]$/.test(edited) || edited === ""
      ? edited
      : input.text.trim() === ""
        ? `${edited}${formattingOf(input.text).eol}`
        : edited;
  const recheck = parseConfigText(text);
  if (!recheck.ok) {
    return fail("the edit would not produce valid JSONC — nothing was changed");
  }
  if (!sameValue(recheck.value, applied.value)) {
    return fail("the edit would not write the value that was validated — nothing was changed");
  }
  return { ok: true, text, value: applied.value, config: validated.config };
}
