/**
 * `--resume [uid]`: pick the session to resume and say what happened — one
 * copy for the TUI and the pod (`run`/`attach`) paths. An unreadable file is
 * never mistaken for "no session": with an explicit uid it is fatal (the user
 * asked for THAT session); without one the newest valid session resumes and the
 * skipped files are reported both before mount and inside the TUI (the
 * pre-mount line alone is hidden by the alternate screen until exit).
 *
 * With a `pick` (`--resume` on a terminal, docs/feat/resume-picker.md) and two
 * or more sessions, the user chooses; without one (`--continue`, or no
 * terminal) the newest resumes.
 */
import {
  type LoadResult,
  type SessionRecord,
  isValidSessionId,
  projectKey,
  recordTitleText,
} from "@tentacle/agent";
import {
  MIN_SESSION_REF,
  type SessionRefRow,
  ambiguousSessionText,
  isFullSessionId,
  isHexRef,
  matchSessionRef,
} from "@tentacle/core";
import type { LogSessionStore, SessionSummary } from "@tentacle/daemon";
import type { SessionChoice, SessionPick } from "@tentacle/tui";
import { sessionRows } from "./session-projects.ts";

/**
 * What resuming reads: `list` gives every session's summary (a quick walk of
 * each log, docs/feat/session-log-laptop-store.md Q5), `load` the chosen one's
 * full, strictly checked history.
 */
export type ResumeStore = Pick<LogSessionStore, "load" | "list" | "ids" | "summarize">;

/**
 * The project the store belongs to (docs/fix/session-store-per-project.md):
 * a uid found in ANOTHER project is refused, never resumed here.
 */
export interface ResumeScope {
  /** This project's cwd, named in messages. */
  readonly cwd: string;
  /** Its `projectKey`. */
  readonly key: string;
  /** Where else the uid may be (the other projects). */
  readonly elsewhere: (uid: string) => Promise<LoadResult>;
  /**
   * The OTHER projects' sessions matching a prefix (docs/feat/session-short-id.md
   * D3): this folder is matched first, and only a ref that matches nothing here
   * is looked for elsewhere — a hit there is refused, never resumed.
   */
  readonly matchElsewhere: (ref: string) => Promise<readonly SessionRefRow[]>;
}

export interface ResumeResolution {
  readonly record: SessionRecord | null;
  /** Lines to write before the TUI mounts. */
  readonly lines: readonly string[];
  /** Notices to show inside the TUI. */
  readonly notices: readonly string[];
  /** Don't start: the requested session exists but can't be read. */
  readonly fatal: boolean;
  /** Don't start: the user cancelled the picker (not an error). */
  readonly cancelled?: true;
}

export async function resolveResume(
  store: ResumeStore,
  uid: string | undefined,
  scope?: ResumeScope,
  pick?: SessionPick,
): Promise<ResumeResolution> {
  // A prefix is expanded at the EDGE, so everything below sees a full id.
  const wanted = uid === undefined ? undefined : await expandIfRef(store, uid, scope);
  if (wanted !== undefined && "fail" in wanted) return wanted.fail;
  const id = wanted === undefined ? undefined : wanted.id;
  if (id !== undefined) {
    if (!isValidSessionId(id)) {
      return {
        record: null,
        lines: [`[resume] "${id}" is not a valid session id; not starting\n`],
        notices: [],
        fatal: true,
      };
    }
    let result = await store.load(id);
    if (result.status === "absent" && scope) {
      result = await scope.elsewhere(id);
      if (result.status === "ok" && projectKey(result.record.cwd) !== scope.key) {
        // Resuming another project's conversation here is the defect itself.
        return fatal(
          `[resume] session "${id}" belongs to ${result.record.cwd}; run tentacle there to resume it\n`,
        );
      }
    }
    switch (result.status) {
      case "ok":
        return found(result.record, []);
      case "absent":
        return {
          record: null,
          lines: [`[resume] no session "${id}"; starting fresh\n`],
          notices: [],
          fatal: false,
        };
      case "unreadable":
        return fatal(
          `[resume] session "${id}" is unreadable: ${result.reason} (${result.file}); not starting — fix or remove the file, or run without --resume\n`,
        );
    }
  }
  const { records, skipped } = await store.list();
  const warning =
    skipped.length > 0
      ? [
          `⚠ Skipped ${skipped.length} unreadable session file(s): ${skipped
            .map((s) => `${s.file} (${s.reason})`)
            .join(", ")}`,
        ]
      : [];
  if (pick && records.length >= 2) {
    const id = await pick(records.map(toChoice));
    if (id === null) {
      return {
        record: null,
        lines: [],
        notices: [],
        fatal: false,
        cancelled: true,
      };
    }
    const chosen = records.find((r) => r.id === id);
    if (!chosen) {
      return fatal(`[resume] the picker returned an unknown session "${id}"; not starting\n`);
    }
    return loadChosen(store, chosen, warning);
  }
  const newest = records[0];
  if (!newest) {
    return {
      record: null,
      lines: [
        ...warning.map((w) => `[resume] ${w}\n`),
        scope
          ? `[resume] no saved sessions for ${scope.cwd} yet; starting fresh\n`
          : "[resume] no saved sessions yet; starting fresh\n",
      ],
      notices: warning,
      fatal: false,
    };
  }
  return loadChosen(store, newest, warning);
}

/** The chosen summary's full history (strictly checked: a summary is a quick walk). */
async function loadChosen(
  store: ResumeStore,
  chosen: SessionSummary,
  warning: readonly string[],
): Promise<ResumeResolution> {
  const result = await store.load(chosen.id);
  switch (result.status) {
    case "ok":
      return found(result.record, warning);
    case "absent":
      return fatal(`[resume] session "${chosen.id}" vanished while resuming; not starting\n`);
    case "unreadable":
      return fatal(
        `[resume] session "${chosen.id}" is unreadable: ${result.reason} (${result.file}); not starting — fix or remove the file, or run without --resume\n`,
      );
  }
}

function toChoice(summary: SessionSummary): SessionChoice {
  return {
    id: summary.id,
    title: recordTitleText(summary),
    updatedAt: summary.updatedAt,
    messageCount: summary.messageCount,
  };
}

function fatal(line: string): ResumeResolution {
  return { record: null, lines: [line], notices: [], fatal: true };
}

/** The full id a prefix stands for, or the refusal to fail with (nothing is opened). */
type RefExpansion = { readonly id: string } | { readonly fail: ResumeResolution };

/**
 * `ref` as a full id, or the refusal that stops the run: a session-id PREFIX is
 * expanded HERE, at the edge, so nothing that opens, loads, writes or sends ever
 * sees a prefix (docs/feat/session-short-id.md, load-bearing assumption).
 *
 * A full id, and a word that is no ref at all, come back unchanged (A1/A4: a
 * non-hex id is a client's own choice and must keep working).
 */
async function expandIfRef(
  store: ResumeStore,
  word: string,
  scope?: ResumeScope,
): Promise<RefExpansion> {
  return !isFullSessionId(word) && isHexRef(word) ? expandRef(store, word, scope) : { id: word };
}

/** The prefix tiers inside ONE store, then — matching nothing there — the other projects (D3). */
async function expandRef(
  store: ResumeStore,
  ref: string,
  scope?: ResumeScope,
): Promise<RefExpansion> {
  const ids = await store.ids();
  const match = matchSessionRef(
    ref,
    ids.map((id) => ({ id })),
  );
  switch (match.kind) {
    case "one":
      return { id: match.item.id };
    case "short":
      return { fail: fatal(`[resume] give at least ${MIN_SESSION_REF} characters of the id\n`) };
    case "many":
      return {
        fail: fatal(
          `${ambiguousSessionText(
            ref,
            await sessionRows(
              store,
              match.items.map((i) => i.id),
            ),
          )}\n`,
        ),
      };
    case "none": {
      const rows = scope ? await scope.matchElsewhere(ref) : [];
      const only = rows.length === 1 ? rows[0] : undefined;
      if (only) {
        return {
          fail: fatal(
            only.folder === ""
              ? `[resume] session "${only.id}" belongs to another project and is unreadable; not starting\n`
              : `[resume] session "${only.id}" belongs to ${only.folder}; run tentacle there to resume it\n`,
          ),
        };
      }
      if (rows.length > 1) return { fail: fatal(`${ambiguousSessionText(ref, rows)}\n`) };
      return { fail: fatal(`[resume] no session matches "${ref}"\n`) };
    }
  }
}

function found(record: SessionRecord, warning: readonly string[]): ResumeResolution {
  return {
    record,
    lines: [
      ...warning.map((w) => `[resume] ${w}\n`),
      `[resume] ${record.id} — ${recordTitleText(record)}\n`,
    ],
    notices: warning,
    fatal: false,
  };
}
