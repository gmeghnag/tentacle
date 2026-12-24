/**
 * `bun run protocol:bump` — assign `PROTOCOL_VERSION` at MERGE time, from the
 * per-task notes in `protocol.d/` (docs/feat/protocol-version-at-merge.md).
 *
 * Why: the number (the `PROTOCOL_VERSION` line in `packages/protocol/src/version.ts`)
 * is one shared line, so
 * two parallel tasks that each bump it conflict — in the reason prose, which is
 * hand-resolved every time. A task therefore records only WHY the wire breaks,
 * in its own file `protocol.d/<slug>.md`; the orchestrator runs this once after
 * the merge, and every note there takes the next number, in slug order.
 *
 * A note is one file, one reason, named for the task slug — so two tasks never
 * write one path (the shape `changelog.d/` proved, scripts/changelog.ts).
 *
 * The rules are pure (`parseNotes` / `applyBump` / `applyPin`); the shell
 * (`runProtocolBump`) does the disk — `version.ts` AND the one pin line in
 * `version.test.ts`, which is why a bump cannot leave the tree red — the
 * deletion and the `schema:export` refresh. `schema:export`
 * is not optional: `schema/protocol.json` carries `x-protocol-version`
 * (`:4383`) and `packages/protocol/test/json-schema.test.ts:39` fails on drift,
 * so a bump that skips it is red anyway — one command does both.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ReleaseError } from "./release-plan.ts";

/** Where a task records a breaking protocol change (repo-relative). */
export const NOTE_DIR = "protocol.d";

/** The file the number and its reason comments live in (repo-relative). */
export const VERSION_PATH = "packages/protocol/src/version.ts";

/**
 * The ONE hand-maintained number in the tests (repo-relative). A version literal
 * in a test is fine only while it is a fake; the pin must equal the live version,
 * so a bump that skipped it left the merged tree red (docs/fix/protocol-bump-pin.md).
 */
export const PIN_PATH = "packages/protocol/test/version.test.ts";

/** The pin: `expect(PROTOCOL_VERSION).toBe(<n>);`, exactly once. */
const PIN_LINE = /^(\s*)expect\(PROTOCOL_VERSION\)\.toBe\((\d+)\);$/m;

/** A task slug: lowercase letters, digits and dashes, not starting with a dash. */
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** The `export const PROTOCOL_VERSION = <n> as const;` line, exactly once. */
const NUMBER_LINE = /^export const PROTOCOL_VERSION = (\d+) as const;$/m;

/** One `// <n>: <text>` reason comment, and its continuation lines. */
const COMMENT_LINE = /^\/\/ (\d+): (.*)$/;

/**
 * A word that, at the START of a continuation line, reads back as a new reason
 * block (`readBumps`' `COMMENT_LINE`): a line beginning `7:` becomes `// 7: y`.
 * The space comes from the join, so the test is on the word's prefix, not on a
 * finished line.
 */
const BLOCK_START_WORD = /^\d+:(\s|$)/;

/** One validated note: the file it came from, plus the reason text. */
export interface Note {
  readonly path: string;
  readonly slug: string;
  /** The reason, one line per array entry (a note's blank-line-separated prose). */
  readonly text: string;
  /**
   * The note's `## N-1` section (docs/feat/protocol-n-minus-1.md D10): what a
   * client one version back sees for each changed frame, what is refused, and
   * the step's path. Already folded into `text` (`… N-1: …`); absent when the
   * note has no such section, which `runProtocolBump` refuses.
   */
  readonly n1?: string;
}

/** The section heading every note carries since N-1 (D10). */
export const N1_HEADING = /^## N-1[ \t]*$/;

/** Where a note's compat step lives (repo-relative): `compat/<slug>.ts`, exporting `step`. */
export const COMPAT_DIR = "packages/protocol/src/compat";
export const STEPS_PATH = `${COMPAT_DIR}/steps.ts`;

/** A note file as read from disk (`path` is repo-relative). */
export interface NoteFile {
  readonly path: string;
  readonly text: string;
  /** Set when the entry is a directory: refused by name. */
  readonly directory?: boolean;
}

/**
 * Read EVERY entry in `<root>/protocol.d/` — files, directories and dotfiles.
 * The name check is `parseNotes`'s, not a glob's: a `*.md` filter would never
 * parse `lost-task` or `sub/nested.md`, so a break would be recorded and never
 * applied, and nothing would go red (the F1 lesson, scripts/changelog.ts).
 *
 * A missing `protocol.d/` is the normal state (no breaking change in flight).
 */
export function readNoteDir(root: string): NoteFile[] {
  const dir = join(root, NOTE_DIR);
  const names = (() => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  })();
  return names
    .map((entry) => ({ path: `${NOTE_DIR}/${entry.name}`, full: join(dir, entry.name) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(({ path, full }) =>
      statSync(full).isDirectory()
        ? { path, text: "", directory: true }
        : { path, text: readFileSync(full, "utf8") },
    );
}

/** Validate one note file; throws `ReleaseError` naming the offence. */
function parseNote({ path, text, directory }: NoteFile): Note {
  const name = path.startsWith(`${NOTE_DIR}/`) ? path.slice(NOTE_DIR.length + 1) : "";
  if (directory === true || name.includes("/")) {
    throw new ReleaseError(`${path}: ${NOTE_DIR}/ holds note files only, no subdirectories`);
  }
  const stem = name.endsWith(".md") ? name.slice(0, -".md".length) : "";
  if (stem === "" || !SLUG.test(stem)) {
    throw new ReleaseError(
      `${path}: a note is named <slug>.md, the task slug (lowercase letters, digits and dashes)`,
    );
  }
  const lines = text.split("\n").map((line) => line.trim());
  const at = lines.findIndex((line) => N1_HEADING.test(line));
  const prose = (part: readonly string[]) => part.filter((line) => line !== "").join(" ");
  const body = prose(at < 0 ? lines : lines.slice(0, at));
  if (body === "") {
    throw new ReleaseError(`${path}: note is empty; it says what the wire break is and why`);
  }
  if (at < 0) {
    return { path, slug: stem, text: body };
  }
  const n1 = prose(lines.slice(at + 1));
  if (n1 === "") {
    throw new ReleaseError(
      `${path}: the "## N-1" section is empty; it says what a client one version back sees and what is refused`,
    );
  }
  return { path, slug: stem, text: `${body} N-1: ${n1}`, n1 };
}

/** Validate every note, sorted by slug — the order the numbers are assigned in. */
export function parseNotes(files: readonly NoteFile[]): Note[] {
  return files.map(parseNote).sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/**
 * The reason block in `version.ts`: one entry per `// <n>: ` line, with its
 * `// ` continuation lines joined back into the text. Joining matters — the
 * idempotence check in `pendingNotes` compares a note's prose to this text, so a
 * wrapped note must read back as the prose it was wrapped from.
 */
export function readBumps(versionText: string): { number: number; text: string }[] {
  const out: { number: number; text: string }[] = [];
  for (const line of versionText.split("\n")) {
    const start = COMMENT_LINE.exec(line);
    if (start !== null) {
      out.push({ number: Number(start[1]), text: start[2] ?? "" });
    } else if (line.startsWith("// ") && !/^\/\/ \d+: /.test(line)) {
      const last = out[out.length - 1];
      if (last !== undefined) {
        last.text = `${last.text} ${line.slice("// ".length)}`.trim();
      }
    }
  }
  return out;
}

/** The current `PROTOCOL_VERSION`, or a refusal when the line is not exactly one. */
export function readVersion(versionText: string): number {
  const hits = [...versionText.matchAll(new RegExp(NUMBER_LINE.source, "gm"))];
  const only = hits[0];
  if (hits.length !== 1 || only === undefined) {
    throw new ReleaseError(
      `${VERSION_PATH}: expected exactly one "export const PROTOCOL_VERSION = <n> as const;" line (found ${hits.length})`,
    );
  }
  return Number(only[1]);
}

/**
 * Move the ONE pin (`PIN_PATH`) with the number. A bump that wrote `version.ts`
 * and skipped the pin left the merged tree red and the number hand-edited at the
 * merge (23/11, docs/fix/protocol-bump-pin.md); this is the hunk that was missing.
 *
 * It refuses rather than guesses, because each silent alternative destroys the
 * pin's own job — catching a hand-bump of `version.ts`:
 * - no pin line, or more than one: nothing says which number the build speaks,
 *   so there is no line to move and the bump writes nothing;
 * - a pin that is neither `from` (this run's before) nor `to` (the assigned
 *   number) was edited by hand — it is reported, never overwritten.
 *
 * `pin === to` is a no-op, which is what makes the crash window converge: the
 * write order is pin → `version.ts`, so a crash in between re-runs cleanly. The
 * other order would strand the tree at from == to with a stale pin, refused forever.
 */
export function applyPin(pinText: string, from: number, to: number): string {
  const hits = [...pinText.matchAll(new RegExp(PIN_LINE.source, "gm"))];
  const only = hits[0];
  if (hits.length !== 1 || only === undefined) {
    throw new ReleaseError(
      `${PIN_PATH}: expected exactly one "expect(PROTOCOL_VERSION).toBe(<n>);" line (found ${hits.length})`,
    );
  }
  const pin = Number(only[2]);
  if (pin === to) {
    return pinText;
  }
  if (pin !== from) {
    throw new ReleaseError(
      `${PIN_PATH}: pins ${pin} but version.ts was ${from} — the pin was hand-edited; fix it to ${from} and re-run`,
    );
  }
  return pinText.replace(PIN_LINE, `$1expect(PROTOCOL_VERSION).toBe(${to});`);
}

/**
 * Wrap a note's prose into `// ` continuation lines (Biome's 100-col width), so a
 * long reason is still one comment block, and each new number gets exactly one
 * `// <n>: ` first line (`readBumps` reads that).
 *
 * A word of the form `<digits>: ` never STARTS a continuation line: it would
 * read back as a new block (`BLOCK_START_WORD`), so the next bump would refuse
 * — after the bad block was already written — and `version.test.ts` would go red
 * at the merge gate. Such a word stays on the previous line instead, even past
 * the width: overflowing is cosmetic, a mis-read block is a broken merge.
 */
export function foldNote(number: number, text: string, width = 88): string[] {
  const prefix = `// ${number}: `;
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line === "" ? word : `${line} ${word}`;
    const tooWide = line !== "" && `${prefix}${candidate}`.length > width;
    // Only a CONTINUATION can misread: the first line's `// <n>: ` prefix is
    // `readBumps`' own anchor, so its digits are the block it belongs to.
    const wouldMisread = tooWide && line !== "" && BLOCK_START_WORD.test(word);
    if (tooWide && !wouldMisread) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line !== "") {
    lines.push(line);
  }
  return lines.map((l, i) => (i === 0 ? `${prefix}${l}` : `// ${l}`));
}

/**
 * The notes not yet folded. A crash between the write and the deletions leaves
 * EVERY note of the fold on disk, so idempotence must cover all of them, not the
 * newest block only: skipping just the last one re-folded the others under fresh
 * numbers — consecutive, so nothing went red, and one break silently burned two
 * version numbers (review round 1, HIGH).
 *
 * A fold writes at most ONE block per note, so the blocks a crashed run wrote
 * are among the last `notes.length` ones; anything earlier belongs to another
 * release. Shared by `applyBump` and the shell so the count it prints is the
 * count it folded.
 *
 * The residual: a note whose prose duplicates a block from BEFORE that window
 * is folded again (a visible duplicate block, never a silently dropped note).
 *
 * No notes ⇒ no window to compute and nothing to skip (`slice(-0)` would be
 * the whole file, which is why the empty case returns here rather than relying
 * on the filter).
 */
export function pendingNotes(versionText: string, notes: readonly Note[]): Note[] {
  if (notes.length === 0) {
    return [];
  }
  const folded = new Set(
    readBumps(versionText)
      .slice(-notes.length)
      .map((bump) => bump.text),
  );
  return notes.filter((note) => !folded.has(note.text));
}

/**
 * Fold every note into `version.ts`: one `// <n>: <reason>` block per note, in
 * slug order, and the number set to the last one assigned.
 *
 * Refused (the honest states, each of which would otherwise be silent):
 * - the block already disagrees with the number (a hand-bump, or an edit to one
 *   and not the other);
 * - the numbers are not strictly ascending (a block edited out of order);
 * - a number already appears twice (a note folded twice).
 */
export function applyBump(versionText: string, notes: readonly Note[]): string {
  const current = readVersion(versionText);
  const bumps = readBumps(versionText);
  const newest = bumps[bumps.length - 1];
  if (newest !== undefined && newest.number !== current) {
    throw new ReleaseError(
      `${VERSION_PATH}: the number is ${current} but the newest reason comment is ${newest.number} — bump both or neither`,
    );
  }
  const numbers = bumps.map((b) => b.number);
  for (let i = 1; i < numbers.length; i += 1) {
    const previous = numbers[i - 1] ?? 0;
    const here = numbers[i] ?? 0;
    if (here !== previous + 1) {
      throw new ReleaseError(
        `${VERSION_PATH}: reason comments must number consecutively; got ${previous} then ${here}`,
      );
    }
  }
  const pending = pendingNotes(versionText, notes)
    .slice()
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  if (pending.length === 0) {
    return versionText;
  }
  const blocks = pending.map((note, i) => foldNote(current + 1 + i, note.text));
  const assigned = current + pending.length;
  const folded = blocks.map((b) => `${b.join("\n")}\n`).join("");
  return versionText
    .replace(NUMBER_LINE, `export const PROTOCOL_VERSION = ${assigned} as const;`)
    .replace(NUMBER_LINE, (line) => `${folded}${line}`);
}

/**
 * Every pending note must carry its `## N-1` section and its step file
 * (docs/feat/protocol-n-minus-1.md D10): the daemon keeps serving the oldest app
 * build, so a break without a translation would strand it.
 */
export function requireCompat(notes: readonly Note[], exists: (path: string) => boolean): void {
  for (const note of notes) {
    if (note.n1 === undefined) {
      throw new ReleaseError(
        `${note.path}: a note needs a "## N-1" section — what a client one version back sees for each changed frame, what is refused, and its step (AGENTS §7)`,
      );
    }
    const step = `${COMPAT_DIR}/${note.slug}.ts`;
    if (!exists(step)) {
      throw new ReleaseError(
        `${note.path}: its compat step ${step} does not exist (a WireStep exported as \`step\`)`,
      );
    }
  }
}

const STEP_IMPORTS = /(\/\/ <protocol:bump imports>\n)([\s\S]*?)(\/\/ <\/protocol:bump imports>)/;
const STEP_ENTRIES = /( *\/\/ <protocol:bump steps>\n)([\s\S]*?)( *\/\/ <\/protocol:bump steps>)/;

/**
 * Register each assigned number's step in `compat/steps.ts`, between its
 * markers. Idempotent: a number already registered is skipped (a crashed fold
 * re-runs cleanly); a number registered to ANOTHER slug is refused.
 */
export function applySteps(
  stepsText: string,
  assigned: readonly { readonly number: number; readonly slug: string }[],
): string {
  const imports = STEP_IMPORTS.exec(stepsText);
  const entries = STEP_ENTRIES.exec(stepsText);
  if (imports === null || entries === null) {
    throw new ReleaseError(`${STEPS_PATH}: the <protocol:bump …> markers are missing`);
  }
  let importLines = imports[2] ?? "";
  let entryLines = entries[2] ?? "";
  for (const { number, slug } of assigned) {
    const line = `import { step as step${number} } from "./${slug}.ts";\n`;
    const existing = new RegExp(
      `import \\{ step as step${number} \\} from "\\./([^"]+)\\.ts";`,
    ).exec(importLines);
    if (existing !== null) {
      if (existing[1] !== slug) {
        throw new ReleaseError(
          `${STEPS_PATH}: ${number} is already the step of ${existing[1]}, not ${slug}`,
        );
      }
      continue;
    }
    importLines += line;
    entryLines += `  ${number}: step${number},\n`;
  }
  return stepsText
    .replace(
      STEP_IMPORTS,
      (_m, open: string, _body: string, close: string) => `${open}${importLines}${close}`,
    )
    .replace(
      STEP_ENTRIES,
      (_m, open: string, _body: string, close: string) => `${open}${entryLines}${close}`,
    );
}

/** What the shell needs, injectable so the tests drive no real git or export. */
export interface ProtocolBumpDeps {
  readonly root: string;
  /** `bun run schema:export`; resolves `true` when green. Injected in tests. */
  readonly exportSchema: () => Promise<boolean>;
  readonly write: (text: string) => void;
  /**
   * The one disk write, injectable so a test can prove the ORDER: the pin, then
   * `version.ts`, and the notes are deleted only after both (mutation: delete
   * first → the note is gone and the number was never bumped, an unrecoverable
   * silent loss). Called for every write, so a spy records the path order.
   */
  readonly writeFile?: (path: string, text: string) => void;
}

/**
 * Run the bump. Zero notes is NOT an error: with nothing to fold this is still
 * the post-merge "regenerate `protocol.json`" step (docs/feat/changelog-fragments.md
 * Q4), so one command covers both and the orchestrator cannot forget the second.
 *
 * Everything is computed before the first write, so a malformed note leaves the
 * tree exactly as it was (scripts/release.ts's order).
 */
export async function runProtocolBump(deps: ProtocolBumpDeps): Promise<number> {
  const { root, write } = deps;
  const put = deps.writeFile ?? writeFileSync;
  try {
    const files = readNoteDir(root);
    const notes = parseNotes(files);
    const path = join(root, VERSION_PATH);
    const pinPath = join(root, PIN_PATH);
    const before = readFileSync(path, "utf8");
    const after = applyBump(before, notes);
    // The pin is computed before the FIRST write too: a missing or malformed pin
    // must leave the tree exactly as it was, like a malformed note.
    const pinBefore = readFileSync(pinPath, "utf8");
    const pinAfter = applyPin(pinBefore, readVersion(before), readVersion(after));
    const pending = pendingNotes(before, notes);
    // N-1 (D10): every pending note names a translation, and the registry gets it.
    requireCompat(pending, (rel) => existsSync(join(root, rel)));
    const stepsPath = join(root, STEPS_PATH);
    const stepsBefore = pending.length === 0 ? "" : readFileSync(stepsPath, "utf8");
    const firstNew = readVersion(before) + 1;
    const stepsAfter =
      pending.length === 0
        ? ""
        : applySteps(
            stepsBefore,
            pending.map((note, i) => ({ number: firstNew + i, slug: note.slug })),
          );
    if (after !== before) {
      const version = readVersion(after);
      // Pin FIRST: a crash before `version.ts` still converges (see applyPin).
      if (pinAfter !== pinBefore) {
        put(pinPath, pinAfter);
      }
      // The registry BEFORE `version.ts`: a crash in between re-runs the same
      // notes, and `applySteps` skips a number already registered to its slug.
      if (stepsAfter !== stepsBefore) {
        put(stepsPath, stepsAfter);
      }
      put(path, after);
      const first = version - pending.length + 1;
      const lines = pending.map((note, i) => `  ${NOTE_DIR}/${note.slug}.md → // ${first + i}`);
      write(
        `${VERSION_PATH}: ${pending.length} note${pending.length === 1 ? "" : "s"} folded, PROTOCOL_VERSION is now ${version}; ${PIN_PATH} pinned to ${version}\n${lines.join("\n")}\n`,
      );
    } else {
      // No pin write here, and none is possible: `after === before` means
      // from == to, so `applyPin` already returned the pin unchanged or refused.
      write(
        `${VERSION_PATH}: no new ${NOTE_DIR}/ notes; PROTOCOL_VERSION stays ${readVersion(before)}\n`,
      );
    }
    // Delete only AFTER the writes landed: a crash in between leaves the note,
    // and the re-run skips it (applyBump's idempotence) instead of doubling it.
    for (const note of notes) {
      rmSync(join(root, note.path), { force: true });
    }
    write("refreshing packages/protocol/schema/protocol.json…\n");
    if (!(await deps.exportSchema())) {
      throw new ReleaseError(
        `bun run schema:export failed: protocol.json must be regenerated for version ${readVersion(after)}`,
      );
    }
    write(
      pending.length === 0
        ? `done. Stage ${VERSION_PATH}, ${PIN_PATH} if it changed, and packages/protocol/schema/protocol.json if it changed (the generated file must never be hand-merged).\n`
        : `done. Stage ${VERSION_PATH}, ${PIN_PATH}, the ${NOTE_DIR}/ deletions and packages/protocol/schema/protocol.json.\n`,
    );
    return 0;
  } catch (error) {
    write(`protocol:bump: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const code = await runProtocolBump({
    root,
    exportSchema: async () => {
      const proc = Bun.spawn(["bun", "run", "schema:export"], {
        cwd: root,
        stdout: "inherit",
        stderr: "inherit",
      });
      return (await proc.exited) === 0;
    },
    write: (text) => process.stdout.write(text),
  });
  process.exit(code);
}
