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
  type Notice,
  type SessionRefRow,
  ambiguousSessionText,
  isFullSessionId,
  isHexRef,
  matchSessionRef,
  noticePlainText,
  warning as warn,
} from "@tentacle/core";
import type { LogSessionStore, SessionSummary } from "@tentacle/daemon";
import type { SessionChoice, SessionPick } from "@tentacle/tui";
import { sessionRows } from "./session-projects.ts";

/**
 * What resuming reads: `list` gives every session's summary (a quick walk of
 * each log, docs/feat/session-log-laptop-store.md Q5), `load` the chosen one's
 * full, strictly checked history.
 */
export type ResumeStore = Pick<LogSessionStore, "load" | "list" | "ids" | "summarize" | "ownerOf">;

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
  readonly notices: readonly Notice[];
  /** Don't start: the requested session exists but can't be read. */
  readonly fatal: boolean;
  /** Don't start: the user cancelled the picker (not an error). */
  readonly cancelled?: true;
  /**
   * The session exists and is the DAEMON's (`docs/feat/remote-access-ra6.md`
   * D1): resume it by ATTACHING to the daemon, never by loading or seeding a
   * copy here. Told with `record: null` — the history is the daemon's.
   */
  readonly hosted?: string;
}

export interface ResumeOptions {
  /**
   * The no-picker "newest" also weighs the daemon-owned sessions: a newer one
   * resolves as `hosted` (attach). Only for a caller that ATTACHES (the TUI, the
   * daemon flags); `run`/`attach` never set it (docs/feat/remote-access-pair.md OD7).
   */
  readonly includeHosted?: boolean;
}

export async function resolveResume(
  store: ResumeStore,
  uid: string | undefined,
  scope?: ResumeScope,
  pick?: SessionPick,
  opts: ResumeOptions = {},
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
    // The file's owner decides the PATH (D1): a session this laptop handed to
    // the daemon is a read the laptop view refuses by design (`load`), so ask
    // who owns it first — `unknown` (an unreadable or absent sidecar) falls
    // through to the fatal line below, which names the file and writes nothing.
    if ((await store.ownerOf(id)) === "daemon") {
      return hosted(id);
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
  // D3: the pre-mount picker is the one "`/sessions`", and it lists the
  // sessions the daemon holds too (read-only: a summary, never a load). Only
  // when someone will be shown the list, or when the caller attaches to a
  // daemon-owned winner (`includeHosted`, docs/feat/remote-access-pair.md OD7:
  // `--continue` over the unified store). A pod caller never sets it (RA6′ D5).
  const onDaemon = pick || opts.includeHosted === true ? await hostedChoices(store) : [];
  const warning =
    skipped.length > 0
      ? [
          warn(
            `Skipped ${skipped.length} unreadable session file(s)`,
            skipped.map((s) => `${s.file} (${s.reason})`).join(", "),
          ),
        ]
      : [];
  const choices = [...records.map(toChoice), ...onDaemon];
  if (pick && choices.length >= 2) {
    const id = await pick(choices);
    if (id === null) {
      return {
        record: null,
        lines: [],
        notices: [],
        fatal: false,
        cancelled: true,
      };
    }
    if (onDaemon.some((c) => c.id === id)) {
      return hosted(id, warning);
    }
    const chosen = records.find((r) => r.id === id);
    if (!chosen) {
      return fatal(`[resume] the picker returned an unknown session "${id}"; not starting\n`);
    }
    return loadChosen(store, chosen, warning);
  }
  const newest = records[0];
  const newestHosted = opts.includeHosted === true ? onDaemon[0] : undefined;
  if (newestHosted && (!newest || newestHosted.updatedAt > newest.updatedAt)) {
    return hosted(newestHosted.id, warning);
  }
  if (!newest) {
    return {
      record: null,
      lines: [
        ...warning.map((w) => `[resume] ${noticePlainText(w)}\n`),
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
  warning: readonly Notice[],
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

/**
 * The sessions THIS folder's store holds but does not own (the laptop handed
 * them to `serve`), newest save first: one `ownerOf` read each, then a
 * `summarize` (a quick walk — never the strict `load` that would refuse).
 */
async function hostedChoices(store: ResumeStore): Promise<SessionChoice[]> {
  const chosen: SessionChoice[] = [];
  for (const id of await store.ids()) {
    if ((await store.ownerOf(id)) !== "daemon") continue;
    const summary = await store.summarize(id);
    if (summary.status !== "ok") continue;
    chosen.push({ ...toChoice(summary.summary), hosted: true });
  }
  return chosen.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The daemon's session: attach to it, say nothing else (D1). */
function hosted(id: string, warning: readonly Notice[] = []): ResumeResolution {
  return {
    record: null,
    hosted: id,
    lines: warning.map((w) => `[resume] ${noticePlainText(w)}\n`),
    notices: warning,
    fatal: false,
  };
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

function found(record: SessionRecord, warning: readonly Notice[]): ResumeResolution {
  return {
    record,
    lines: [
      ...warning.map((w) => `[resume] ${noticePlainText(w)}\n`),
      `[resume] ${record.id} — ${recordTitleText(record)}\n`,
    ],
    notices: warning,
    fatal: false,
  };
}
