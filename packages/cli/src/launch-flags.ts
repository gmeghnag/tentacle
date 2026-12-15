/**
 * The launch flags of `tentacle` (the TUI) and `tentacle daemon`
 * (docs/feat/remote-access-pair.md OD5–OD9), decided in ONE pure table: what
 * each flag means on each command, and every combination refused loudly
 * BEFORE config, model or daemon. `stat` is injected, so the table test needs
 * no filesystem. `main` applies the plan: `chdir` first, then the rest.
 */
import { resolve } from "node:path";
import { recordTitleText } from "@tentacle/agent";
import { shortSessionId } from "@tentacle/core";
import type { SessionPick } from "@tentacle/tui";
import { EXIT } from "./exit-code.ts";
import { POD_DAEMON_MODES } from "./pod-resident.ts";
import { type Voice, createVoice } from "./say.ts";
import { type ResumeScope, type ResumeStore, fatalExit, resolveResume } from "./session-resume.ts";
import { untrustedText } from "./untrusted-text.ts";

/** What the TUI dispatches at mount, through its own command path (OD5/OD6). */
export interface StartupFlags {
  readonly remoteControl: boolean;
  readonly pair: boolean;
}

/** Which session `daemon --continue|--resume` makes live at start (OD9). */
export type DaemonSelect =
  | { readonly latest: true }
  | { readonly id: string }
  | { readonly pick: true };

export type LaunchPlan =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      /** `--path <dir>`, absolute (resolved against the launch cwd): `cd` there. */
      readonly path?: string;
      readonly startup: StartupFlags;
      readonly daemon?: { readonly pair: boolean; readonly select?: DaemonSelect };
    };

export interface LaunchEnv {
  /** The launch cwd `--path` is resolved against. */
  readonly cwd: string;
  /** The `[y/N]` can be asked: stdin AND stderr are terminals (`canAsk`). */
  readonly canAsk: boolean;
  /** The pre-start picker can run: stdin AND stdout are terminals. */
  readonly canPick: boolean;
  /** `fs.statSync`: throws an errno error (`ENOENT`, `EACCES`, …). */
  readonly stat: (path: string) => { isDirectory(): boolean };
}

/** The flags this plan owns: each is refused with a pod-daemon mode (OD9). */
const LAUNCH_FLAGS = [
  "path",
  "pair",
  "remote-control",
  "continue",
  "resume",
  // The review computer's one-time code (docs/feat/review-pairing-code.md): a
  // pod daemon persists nothing and nobody operates it, so it is refused there.
  "pair-code-file",
  "pair-until",
  "pair-max",
] as const;

export function launchPlan(
  mode: "tui" | "daemon",
  parsed: { readonly bools: ReadonlySet<string>; readonly flags: ReadonlyMap<string, string> },
  env: LaunchEnv,
): LaunchPlan {
  const { bools, flags } = parsed;
  const given = (flag: string) => bools.has(flag) || flags.has(flag);
  if (mode === "daemon") {
    const pod = POD_DAEMON_MODES.find((m) => bools.has(m));
    const extra = LAUNCH_FLAGS.find(given);
    if (pod !== undefined && extra !== undefined) {
      return { ok: false, error: `--${extra} is not for a pod daemon` };
    }
    if (bools.has("remote-control")) {
      return {
        ok: false,
        error:
          "--remote-control is a TUI flag — the daemon IS what remote control connects to; to expose a session: tentacle --remote-control",
      };
    }
    if (bools.has("pair") && !env.canAsk) {
      return { ok: false, error: "--pair needs a terminal to confirm the phone" };
    }
    // `--pair-until` / `--pair-max` say what a review code means: they are not
    // a window on their own (docs/feat/review-pairing-code.md).
    if (!flags.has("pair-code-file")) {
      const orphan = (["pair-until", "pair-max"] as const).find((flag) => flags.has(flag));
      if (orphan !== undefined) {
        return { ok: false, error: `--${orphan} needs --pair-code-file` };
      }
    }
    if (bools.has("resume") && !flags.has("resume") && !env.canPick) {
      return { ok: false, error: "--resume needs an id here" };
    }
  }
  const dir = flags.get("path");
  let path: string | undefined;
  if (dir !== undefined) {
    const checked = checkDir(dir, env);
    if (!checked.ok) return checked;
    path = checked.path;
  }
  const startup: StartupFlags =
    mode === "tui"
      ? { remoteControl: bools.has("remote-control"), pair: bools.has("pair") }
      : { remoteControl: false, pair: false };
  const base = { ok: true as const, startup, ...(path !== undefined ? { path } : {}) };
  if (mode === "tui") return base;
  const id = flags.get("resume");
  const select: DaemonSelect | undefined =
    id !== undefined
      ? { id }
      : bools.has("resume")
        ? { pick: true }
        : bools.has("continue")
          ? { latest: true }
          : undefined;
  return { ...base, daemon: { pair: bools.has("pair"), ...(select ? { select } : {}) } };
}

/** What `daemon --continue|--resume` decided, before the daemon starts (OD9). */
export type DaemonSession =
  /** Don't start: these lines on stderr, this exit code. */
  | { readonly exit: number; readonly lines: readonly string[] }
  /** Start; `reopen` is the daemon-owned session to make live (absent: none). */
  | { readonly reopen?: string; readonly lines: readonly string[] };

/**
 * `select` resolved over the LAPTOP view of the project's store, with
 * `includeHosted` (OD7). Only a DAEMON-owned session is ever made live: a
 * laptop-owned one is refused (P6/OD10 — a headless process cannot know a
 * terminal is not using it). The picker lists the daemon's sessions only.
 */
export async function resolveDaemonSession(
  select: DaemonSelect,
  store: ResumeStore,
  scope: ResumeScope,
  pick: SessionPick | undefined,
  voice: Voice = createVoice({ colour: false }),
  at: Date = new Date(),
): Promise<DaemonSession> {
  // The resume messages in this run's voice; this file's own lines are the daemon's log (eval Q4).
  const plainText = (m: Parameters<Voice["render"]>[0]): string => voice.render(m);
  const none = (): string => voice.log("daemon.log", "session-none", { cwd: scope.cwd }, at);
  let noneToPick = false;
  const daemonOnly: SessionPick | undefined =
    "pick" in select && pick
      ? async (choices) => {
          const onDaemon = choices.filter((c) => c.hosted === true);
          if (onDaemon.length === 0) {
            noneToPick = true;
            return null;
          }
          return pick(onDaemon);
        }
      : undefined;
  const resolved = await resolveResume(
    store,
    "id" in select ? select.id : undefined,
    scope,
    daemonOnly,
    { includeHosted: true },
  );
  if (resolved.fatal) return { exit: fatalExit(resolved), lines: resolved.messages.map(plainText) };
  if (resolved.cancelled) {
    return noneToPick ? { lines: [none()] } : { exit: EXIT.interrupted, lines: [] };
  }
  if (resolved.hosted !== undefined) {
    const id = resolved.hosted;
    const summary = await store.summarize(id);
    const fields: Record<string, string> = { id: shortSessionId(id) };
    if (summary.status === "ok") {
      fields.title = untrustedText(recordTitleText(summary.summary));
    }
    return {
      reopen: id,
      lines: [
        ...resolved.messages.map(plainText),
        voice.log("daemon.log", "session-open", fields, at),
      ],
    };
  }
  if (resolved.record !== null) {
    const short = shortSessionId(resolved.record.id);
    return {
      exit: 1,
      lines: [
        voice.error("daemon.local_session", {
          what: `Couldn't host session ${short}`,
          why: "it is a local session — a daemon never takes a session a terminal may still have open; expose it from a TUI",
          next: `tentacle --resume ${short} --remote-control`,
          exit: 1,
        }),
      ],
    };
  }
  if ("id" in select) {
    // The user named THAT session: an unknown id is not "start with nothing".
    return {
      exit: 1,
      lines: [
        voice.error("daemon.no_session", {
          what: `Couldn't host session ${JSON.stringify(select.id)}`,
          why: `no such session in ${scope.cwd}`,
          exit: 1,
        }),
      ],
    };
  }
  return { lines: [none()] };
}

/** `--path <dir>` resolved and checked: a directory, or one of OD8's refusals. */
function checkDir(
  dir: string,
  env: LaunchEnv,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } {
  const path = resolve(env.cwd, dir);
  try {
    if (!env.stat(path).isDirectory()) {
      return { ok: false, error: `--path ${dir}: is not a directory` };
    }
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return { ok: false, error: `--path ${dir}: no such directory` };
    if (code === "ENOTDIR") return { ok: false, error: `--path ${dir}: is not a directory` };
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `--path ${dir}: cannot be entered: ${reason}` };
  }
  return { ok: true, path };
}
