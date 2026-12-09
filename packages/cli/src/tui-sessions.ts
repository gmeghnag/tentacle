/**
 * The session plumbing every TUI run shares (worker, in-process, pod
 * `run`/`attach`): open the store + notice hub + saver and resolve `--resume`
 * before Ink mounts; afterwards tear the runtime down and ALWAYS drain the
 * pending saves — even if the teardown throws — printing only once Ink has
 * unmounted (AGENTS §7). One tested copy instead of three in `main.ts`.
 */
import { join } from "node:path";
import { type SessionRecord, projectKey } from "@tentacle/agent";
import { type ChatMessage, type Notice, shortSessionId, warning } from "@tentacle/core";
import type { LogSessionStore } from "@tentacle/daemon";
import type { NoticeFeed, SessionPick } from "@tentacle/tui";
import { EXIT } from "./exit-code.ts";
import { NoticeHub } from "./notice-hub.ts";
import { type Message, type Voice, createVoice, msg } from "./say.ts";
import { laptopSessionStore } from "./session-dirs.ts";
import { findInOtherProjects, findRefInOtherProjects } from "./session-projects.ts";
import { fatalExit, resolveResume } from "./session-resume.ts";
import { type DrainOptions, SessionSaver } from "./session-saver.ts";

export interface TuiSessions {
  readonly notices: NoticeHub;
  readonly saver: SessionSaver;
  /** The session to resume, or null for a fresh one. */
  readonly resume: SessionRecord | null;
  /**
   * The laptop store this run's saver writes to, exposed for its READER (a hop
   * seeds the target from `load(uid)`, docs/feat/session-hop.md D1 step 4b). The
   * writer stays the saver: nothing else opens it for writing.
   */
  readonly store: LogSessionStore;
  /**
   * A session the DAEMON holds (`docs/feat/remote-access-ra6.md` D1): start the
   * TUI ATTACHED to it, never on a copy here. `resume` stays null — the history
   * is the daemon's, and this laptop neither loads nor seeds one.
   */
  readonly hosted?: string;
}

/** How a run treats a session the daemon holds: attach to it, or refuse (`run`/`attach`, D5). */
export type HostedSessions = "attach" | "refuse";

/** The `startTui` options this plumbing owns — spread into every call. */
export interface TuiSessionOptions {
  readonly notices: NoticeFeed;
  readonly resumeMessages?: readonly ChatMessage[];
}

/** What the command line asked: `--resume [uid]`, or `--continue` (`latest`). */
export interface ResumeRequest {
  readonly wanted: boolean;
  readonly uid?: string | undefined;
  /** `--continue`: the newest session, never the picker. */
  readonly latest?: boolean;
  /**
   * `uid` is a LIVE session (a detached run's, docs/feat/detached-handover.md):
   * no record is no news — its history comes from the workload — so nothing
   * says "starting fresh".
   */
  readonly live?: true;
  /**
   * `uid` is tentacle's own choice, not the person's: a kept run's conversation
   * re-opened for an `attach` (docs/feat/detach-small-fixes.md item 5). Nobody
   * asked, so the `Resuming <id> · <title>` announcement is noise — it is
   * written pre-mount and would be the last thing left on screen after exit.
   * Warnings and failures still print: they are what the person must know.
   */
  readonly implicit?: true;
}

/**
 * Open the sessions of one TUI run. Resume lines are written now (pre-mount);
 * resume warnings are ALSO queued as in-TUI notices (the alternate screen would
 * hide the lines until exit). `{ exit }` = don't start, the reason written:
 * 1 when the requested session is unreadable, its uid invalid or the picker
 * failed; 0 when the user cancelled the picker. `pick` is given only on a
 * terminal (docs/feat/resume-picker.md); without it `--resume` takes the newest
 * session and says why. `startup` notices (a config setting that does
 * nothing, e.g. `titleConfigNotice`) are queued for the TUI, never written.
 */
export async function openTuiSessions(
  where: {
    readonly root: string;
    readonly cwd: string;
    /** `sessions.keepSuperseded` (docs/feat/session-log-laptop-store.md); default off. */
    readonly keepSuperseded?: boolean;
  },
  resume: ResumeRequest,
  write: (line: string) => void,
  pick?: SessionPick,
  startup: readonly Notice[] = [],
  /**
   * RA6′ D1/D5. Default `refuse`: only the plain TUI attaches to a daemon session.
   * `voice`: what the lines are rendered in (docs/feat/cli-voice.md); default no colour.
   */
  opts: { readonly hosted?: HostedSessions; readonly voice?: Voice } = {},
): Promise<TuiSessions | { readonly exit: number }> {
  const voice = opts.voice ?? createVoice({ colour: false });
  // One directory per project (docs/fix/session-store-per-project.md): the
  // resume AND the saver use it, so this folder's sessions are the only ones
  // offered. Old flat files at the root are ignored (no migration, pre-v0.1.0),
  // and so are legacy `<uid>.json` records (only `<uid>.jsonl` logs are read).
  const key = projectKey(where.cwd);
  const notices = new NoticeHub();
  // A replace never drops content its own copy does not contain: that content
  // goes aside first, said in the TUI (a notice, never a raw write while Ink
  // owns the terminal).
  const store = laptopSessionStore(join(where.root, key), {
    keepSuperseded: where.keepSuperseded === true,
    onAside: (aside) =>
      notices.notify(warning(`Part of this session is kept in ${aside.file}`, aside.reason)),
  });
  for (const text of startup) {
    notices.notify(text);
  }
  const saver = new SessionSaver(store, (notice) => notices.notify(notice));
  if (!resume.wanted) {
    return { notices, saver, resume: null, store };
  }
  const choosing = resume.uid === undefined && resume.latest !== true;
  if (choosing && !pick) {
    write(
      voice.info("resume.no_picker", "No terminal for the picker · resuming the newest session"),
    );
  }
  // Only the picker's own failure is reported as such; a store error propagates.
  let pickFailed: { readonly error: unknown } | undefined;
  const guarded: SessionPick | undefined =
    choosing && pick
      ? async (choices) => {
          try {
            return await pick(choices);
          } catch (error) {
            pickFailed = { error };
            return null;
          }
        }
      : undefined;
  const resolved = await resolveResume(
    store,
    resume.uid,
    {
      cwd: where.cwd,
      key,
      elsewhere: (uid) => findInOtherProjects(where.root, key, uid),
      matchElsewhere: (ref) => findRefInOtherProjects(where.root, key, ref),
    },
    guarded,
    // OD7 (docs/feat/remote-access-pair.md): `--continue` over the unified store
    // only where a daemon-owned winner is attached, never for a pod run (RA6′ D5).
    { includeHosted: opts.hosted === "attach" },
  );
  if (pickFailed) {
    const { error } = pickFailed;
    write(
      voice.error("resume.picker_failed", {
        what: "Couldn't show the session picker",
        why: error instanceof Error ? error.message : String(error),
        exit: 1,
      }),
    );
    return { exit: 1 };
  }
  // Tentacle chose this uid (a live run's session, or a kept run's own
  // conversation re-opened for an `attach`): the `Resuming <id> · <title>`
  // announcement is noise — it is what the person sees pre-mount, and the
  // alternate screen hides it until exit. `silent`: it is tentacle's choice AND
  // there is nothing else to say. Warnings, and every error/refusal, still print.
  const silent = resume.live === true || resume.implicit === true;
  const quiet = silent && resolved.record === null && !resolved.fatal;
  // Silent with a record: everything but the closing `Resuming …` line (the
  // skipped-file warnings come first, the announcement is always the last).
  const said =
    silent && resolved.record !== null ? resolved.messages.slice(0, -1) : resolved.messages;
  for (const message of quiet ? [] : said) {
    write(voice.render(message));
  }
  if (resolved.cancelled) {
    return { exit: EXIT.interrupted };
  }
  if (resolved.fatal) {
    return { exit: fatalExit(resolved) };
  }
  if (resolved.hosted !== undefined) {
    // RA6′: the file is the daemon's. The plain TUI ATTACHES to it (D1); a pod
    // run never is seeded from one (D5), said as one line naming the way in.
    if ((opts.hosted ?? "refuse") === "attach") {
      return { notices, saver, resume: null, store, hosted: resolved.hosted };
    }
    write(
      voice.error("resume.hosted", {
        what: `Session ${shortSessionId(resolved.hosted)} is hosted by the daemon`,
        next: `tentacle --resume ${resolved.hosted}`,
        exit: 1,
      }),
    );
    return { exit: 1 };
  }
  for (const text of resolved.notices) {
    notices.notify(text);
  }
  return { notices, saver, resume: resolved.record, store };
}

/**
 * `uid`'s laptop copy as the file holds it now (`null`: none). Rejects when the
 * file is there but unusable: a caller that seeds a session from it must not
 * fall back to an older copy (docs/fix/detach-live.md R8).
 */
export async function readSessionRecord(
  where: { readonly root: string; readonly cwd: string },
  uid: string,
): Promise<SessionRecord | null> {
  const loaded = await laptopSessionStore(join(where.root, projectKey(where.cwd))).load(uid);
  if (loaded.status === "unreadable") {
    throw new Error(`could not read ${loaded.file}: ${loaded.reason}`);
  }
  return loaded.status === "ok" ? loaded.record : null;
}

/** A slow exit's progress line: which sessions it still waits for, by short id. */
export function savingMessage(ids: readonly string[]): Message {
  const shown = ids.map((id) => shortSessionId(id)).join(", ");
  return msg.progress(
    "session.saving",
    `Saving ${ids.length === 1 ? "session" : "sessions"} ${shown}…`,
  );
}

/**
 * Run the TUI (`start`, given the session options to spread into `startTui`),
 * then `teardown` (dispose the runtime), then drain the saves and print what
 * is not on disk. The drain runs even when `start` or `teardown` throws; the
 * error still propagates afterwards.
 */
export async function runSessionTui(
  sessions: TuiSessions,
  run: {
    readonly start: (options: TuiSessionOptions) => Promise<void>;
    readonly teardown: () => void | Promise<void>;
    readonly write: (line: string) => void;
    readonly drain?: DrainOptions;
    /** The voice of the exit lines (docs/feat/cli-voice.md); default no colour. */
    readonly voice?: Voice;
  },
): Promise<void> {
  const voice = run.voice ?? createVoice({ colour: false });
  const options: TuiSessionOptions = {
    notices: sessions.notices,
    ...(sessions.resume ? { resumeMessages: sessions.resume.messages } : {}),
  };
  try {
    await run.start(options);
  } finally {
    try {
      await run.teardown();
    } finally {
      const lines = await sessions.saver.drain({
        onSlow: (ids) => run.write(voice.render(savingMessage(ids))),
        voice,
        ...run.drain,
      });
      for (const line of lines) {
        run.write(line);
      }
    }
  }
}
