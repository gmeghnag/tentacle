/**
 * `attach <name>` on a detached run (docs/feat/detached-handover.md): the IO
 * shell around `attach-plan.ts`. `joinRun` opens the run's ONE session as one
 * more client (a stale owner, an ended run and a join are one path); `finish`
 * is its quit (docs/fix/detach-live.md A5): a confirmed `/quit` closes the
 * session for every TUI on it, a quit alone on it ends it (`ifLast`), a TUI
 * whose session another one closed just leaves; on an `--rm` run the TUI whose
 * quit ends the session does the delete, under the run's lock, once its
 * session's other TUIs left and no other session is in use.
 *
 * Who is attached is the presence files (`run-state.ts`), never `owner.json`:
 * a lost write cannot lie. Presence-then-lock here against lock-then-presence
 * in the last quit: whichever runs second sees the other, so a delete never
 * lands under an attacher (an attacher that came later waits, then finds the
 * workload gone). Every seam is injected; `main.ts` stays a call.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { SessionRecord } from "@tentacle/agent";
import { PermissionBroker, info, warning } from "@tentacle/core";
import type { RunQuit } from "@tentacle/tui";
import type { AttachPlan, QuitPlan } from "./attach-plan.ts";
import { quitPlan } from "./attach-plan.ts";
import {
  type ControlConn,
  dialControl,
  readControlToken,
  stopDetachedRun,
} from "./control-socket.ts";
import type { EngineHost } from "./engine-host.ts";
import type { EngineRuntime } from "./engine-runtime.ts";
import {
  type KeptRemoval,
  RM_STOP_GRACE_MS,
  bounded,
  removalFate,
  removeVerifiedKept,
} from "./kept-cmd.ts";
import type { KeptEntry } from "./kept.ts";
import { isPipePath } from "./local-endpoint.ts";
import type { LocalRuntime } from "./local-runtime.ts";
import { type ProcOf, acquireResidentLock, lockHolder } from "./pod-resident.ts";
import type { ResidentUse } from "./relay-state.ts";
import {
  type OwnerRecord,
  RUN_STATE_VERSION,
  attachers,
  othersOnSession,
  readOwner,
  removePresence,
  runAutoFields,
  runAutoMode,
  setPresenceSession,
  writeOwner,
  writePresence,
} from "./run-state.ts";
import { type Voice, createVoice } from "./say.ts";
import { type SharedAutoAccept, openSharedAutoAccept } from "./shared-auto-accept.ts";
import type { TuiSessions } from "./tui-sessions.ts";
import { untrustedText } from "./untrusted-text.ts";
import { APP_VERSION } from "./version.ts";

/** How long the read of the resident's use before a delete may take. */
const USE_READ_TIMEOUT_MS = 5000;
/** How long the delete itself may take. */
const REMOVE_TIMEOUT_MS = 30_000;
/** How long a draining relay gets before the last quit takes the lock. */
const RELAY_STOP_GRACE_MS = 5000;
/** How often "closing" looks at the lock. */
const CLOSING_POLL_MS = 200;
/** R2: the one wording of an unconfirmed last save (the terminal line and the record). */
const UNSAVED_NOTE = "the last save was not confirmed";
/** How long a `/quit` closing for all waits for its session's other TUIs to leave. */
const OTHERS_LEAVE_MS = 5000;
/** How often that wait looks at the presence files. */
const OTHERS_POLL_MS = 50;

export type RunPlan = Extract<AttachPlan, { kind: "run" }>;

export interface JoinDeps {
  /** The workload's name, as the user typed it. */
  readonly name: string;
  /** `pod` / `container`. */
  readonly noun: string;
  readonly entry: KeptEntry;
  /** The kept index file of `entry` (the delete forgets it). */
  readonly keptFile: string;
  /** The run dir. */
  readonly dir: string;
  readonly plan: RunPlan;
  /** The record the plan was made on. */
  readonly owner: OwnerRecord;
  readonly cwd: string;
  /** Lines before Ink mounts and after it unmounted only (AGENTS §7). */
  readonly write: (text: string) => void;
  /** Informational lines (waiting, closing, removed), rendered by {@link voice}. Absent: `write`. */
  readonly info?: (text: string) => void;
  /** The voice of every line (docs/feat/cli-voice.md). Default: no colour. */
  readonly voice?: Voice;
  readonly procOf: ProcOf;
  /** This process (tests: another). */
  readonly pid?: number;
  readonly now?: () => number;
  /** `openTuiSessions` for the run's session, `live`. */
  readonly openSessions: () => Promise<TuiSessions | { readonly exit: number }>;
  /**
   * The run's session as the laptop file holds it NOW: read right before
   * `openSeeded`, never earlier, so no join seeds a session from a copy that
   * went stale during the dial (docs/fix/detach-live.md R8). Rejects if the
   * file is unreadable.
   */
  readonly readRecord: () => Promise<SessionRecord | null>;
  /** The engine host of `entry`; `null`: it could not be built (said already). */
  readonly host: () => EngineHost | null;
  /** `attachEngineRuntime` with `shared` and THIS broker (the single-broker invariant). */
  readonly attach: (
    host: EngineHost,
    sessions: TuiSessions,
    permissions: PermissionBroker,
  ) => Promise<EngineRuntime>;
  /** `armSharedExitNet(host, name, othersAlive, saved, onKept)`; returns the disarm. */
  readonly armNet: (
    host: EngineHost,
    othersAlive: () => boolean,
    saved: () => boolean,
    onKept: () => void,
  ) => () => void;
  /** Default `lockHolder(dir, procOf)`. */
  readonly lockOf?: (dir: string) => { readonly pid: number } | null;
  /** `stopDetachedRun` of the run dir's lock holder (a draining relay). */
  readonly stopHolder?: (dir: string) => Promise<unknown>;
  /** "Closing": how long to wait for a closing run's lock; default `RM_STOP_GRACE_MS`. */
  readonly closingWaitMs?: number;
  readonly useTimeoutMs?: number;
  readonly removeTimeoutMs?: number;
  /** How long a `/quit` closing for all waits for the others to leave; default 5 s. */
  readonly othersWaitMs?: number;
  /** Phase B: the relay's control socket (default `dialControl`). */
  readonly dial?: (path: string) => Promise<ControlConn | null>;
  /** Phase B: the hand-over's bounds (tests shorten them). */
  readonly handoverTimes?: Partial<typeof HANDOVER_TIMES>;
  /** S2's refusal, when no hand-over can happen under a live relay. */
  readonly relayRefusal?: () => string;
}

/** The attacher's bounds (docs/feat/detached-handover.md, Phase B). */
const HANDOVER_TIMES = {
  /** No socket for this long under a live relay: S2's refusal. */
  noSocketMs: 5000,
  /** `busy` (another attacher mid-hand-over) for this long: give up. The relay's lease + a margin. */
  busyMs: 35_000,
  pollMs: 200,
  busyPollMs: 500,
  /** Each reply, `commit`'s ack included (the relay's last save is bounded 10 s). */
  ackMs: 15_000,
};

type Prepared =
  | { readonly kind: "prepared"; readonly conn: ControlConn; readonly turnId?: string }
  /** Handed over already, or the relay died: a plain join. */
  | { readonly kind: "join" }
  | { readonly kind: "closing" }
  | { readonly kind: "refuse" };

const controlPathOf = (deps: JoinDeps): string =>
  deps.owner.control ?? join(deps.dir, "control.sock");

/**
 * Dial the run's control socket. On win32 the address is a pipe, guarded by the
 * relay's token: a missing token is NO dial (never an unauthenticated one), so
 * the caller's existing "no socket" refusal and liveness logic apply
 * (docs/feat/windows-local-ipc.md). POSIX dials exactly as before.
 */
function dialPointer(deps: JoinDeps): (path: string) => Promise<ControlConn | null> {
  if (deps.dial !== undefined) {
    return deps.dial;
  }
  return (path) => {
    if (!isPipePath(path)) {
      return dialControl(path);
    }
    const token = readControlToken(deps.dir);
    return token === undefined ? Promise.resolve(null) : dialControl(path, { token });
  };
}

/**
 * Is the run's lock held by a relay draining after its hand-over? It answers
 * its socket `handed_over`, with no effect on it; a TUI closing the run has no
 * socket. Under a TUI record this is the one way to tell the two apart.
 */
async function relayDraining(deps: JoinDeps): Promise<boolean> {
  const times = { ...HANDOVER_TIMES, ...deps.handoverTimes };
  const conn = await dialPointer(deps)(controlPathOf(deps)).catch(() => null);
  if (conn === null) {
    return false;
  }
  const reply = await conn
    .send({ op: "prepare", sessionId: deps.plan.sessionId }, times.ackMs)
    .catch(() => null);
  conn.close();
  return reply !== null && !reply.ok && reply.reason === "handed_over";
}

/** Step 6: `prepare` on the relay's socket, waiting out another attacher's hand-over. */
async function prepareHandover(
  deps: JoinDeps,
  lockOf: (dir: string) => { readonly pid: number } | null,
): Promise<Prepared> {
  const times = { ...HANDOVER_TIMES, ...deps.handoverTimes };
  const now = deps.now ?? Date.now;
  const dial = dialPointer(deps);
  const path = controlPathOf(deps);
  const start = now();
  let toldBusy = false;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  for (;;) {
    if (lockOf(deps.dir) === null) {
      return { kind: "join" }; // the relay is gone: nobody to hand over from
    }
    const conn = await dial(path);
    if (conn === null) {
      if (now() - start >= times.noSocketMs) {
        const read = readOwner(deps.dir);
        return read.kind === "owner" && read.owner.kind === "tui"
          ? { kind: "closing" }
          : { kind: "refuse" };
      }
      await sleep(times.pollMs);
      continue;
    }
    const reply = await conn
      .send({ op: "prepare", sessionId: deps.plan.sessionId }, times.ackMs)
      .catch(() => null);
    if (reply?.ok) {
      return {
        kind: "prepared",
        conn,
        ...(reply.turnId !== undefined ? { turnId: reply.turnId } : {}),
      };
    }
    conn.close();
    if (reply === null) {
      await sleep(times.pollMs); // the relay went away mid-reply: look again
      continue;
    }
    switch (reply.reason) {
      case "busy":
        // Never open meanwhile: if that hand-over aborts, a thawed relay decides again.
        if (now() - start >= times.busyMs) {
          return { kind: "refuse" };
        }
        if (!toldBusy) {
          toldBusy = true;
          (deps.info ?? deps.write)(
            (deps.voice ?? createVoice({ colour: false })).info(
              "attach.waiting",
              `${untrustedText(deps.name)} · another terminal is taking this run over; waiting…`,
            ),
          );
        }
        await sleep(times.busyPollMs);
        continue;
      case "handed_over":
        return { kind: "join" };
      case "leaving":
        return { kind: "closing" };
      default:
        return { kind: "refuse" };
    }
  }
}

export interface Joined {
  readonly kind: "joined";
  readonly sessions: TuiSessions;
  readonly runtime: EngineRuntime;
  /** THE broker: the runtime's, and the one `startTui` must get. */
  readonly permissions: PermissionBroker;
  /** The live session was opened; false: the seeded path (`--resume`-like). */
  readonly attached: boolean;
  /** The quit, after Ink unmounted. `inkRan` false: `startTui` threw, nothing ends.
   * `detached` (docs/feat/tui-detach.md D4): the person asked to LEAVE — the run
   * goes on, so this is branch 1 (disarm, release, leave) plus the record's
   * `idle`. Never a delete: an `--rm` run refuses `/detach` before this. */
  finish(inkRan: boolean, detached?: boolean): Promise<void>;
  /** The run's `--rm` (the plan's): what `/detach` may not do (D5). */
  readonly rm: boolean;
  /** The TUI's `runQuit`: what its `/quit` chose, what happened (docs/fix/detach-live.md A2). */
  readonly runQuit: RunQuit;
  /** The TUI's `createSession`: the runtime's, its presence moved to each new session (`/clear`). */
  readonly createSession: LocalRuntime["createSession"];
  /** The TUI's auto-accept: its session's, shared by its TUIs, laptop-side (B3). */
  readonly autoAccept: SharedAutoAccept;
  /** The relay handed over a job's exit no turn has flushed: the TUI's to wake on. */
  readonly wakePending: boolean;
}

export type JoinResult =
  | Joined
  | { readonly kind: "exit"; readonly code: number }
  /** The run's lock is held by a TUI closing it: waited for; plan again, once. */
  | { readonly kind: "closing" };

const message = (error: unknown): string =>
  untrustedText(error instanceof Error ? error.message : String(error));

/** Step 2..9 of the plan's `joinRun`, the run's session as one more client. */
export async function joinRun(deps: JoinDeps): Promise<JoinResult> {
  const { dir, plan, name, noun, write } = deps;
  const pid = deps.pid ?? process.pid;
  const now = deps.now ?? Date.now;
  const lockOf = deps.lockOf ?? ((d: string) => lockHolder(d, deps.procOf));
  const shown = untrustedText(name);
  const say = deps.voice ?? createVoice({ colour: false });
  /** The attach did not happen (exit 1): `Error · Couldn't attach to <name>` / `⎿ <why>`. */
  const refuse = (why: string): JoinResult => {
    write(say.error("attach.failed", { what: `Couldn't attach to ${shown}`, why, exit: 1 }));
    return { kind: "exit", code: 1 };
  };
  /** The workload stays (a warning: the quit itself happened). */
  const notRemoved = (why: string): string =>
    say.warning("run.not_removed", {
      what: `${shown} not removed`,
      why,
      next: `tentacle rm ${name}`,
    });
  // 2. Presence, THEN the lock (see the module doc).
  let presence: string;
  try {
    // Its body: the session this TUI is on (A4), the run's until a `/clear`.
    presence = writePresence(dir, pid, deps.procOf, plan.sessionId);
  } catch (error) {
    return refuse(`could not register this terminal on the run: ${message(error)}`);
  }
  const leave = (): void => removePresence(presence);
  const fresh = readOwner(dir);
  const relayHolds = plan.handover && fresh.kind === "owner" && fresh.owner.kind === "relay";
  if (!relayHolds && lockOf(dir) !== null && !(await relayDraining(deps))) {
    // A TUI deleting the workload: wait for it to go. A relay draining after its
    // hand-over is no wait: the session is the TUIs' already, this is a join (Q3).
    leave();
    (deps.info ?? write)(say.info("attach.waiting", `${shown} · the run is closing; waiting…`));
    const deadline = now() + (deps.closingWaitMs ?? RM_STOP_GRACE_MS);
    while (lockOf(dir) !== null && now() < deadline) {
      await new Promise((r) => setTimeout(r, CLOSING_POLL_MS));
    }
    if (lockOf(dir) !== null) {
      return refuse("the run is still closing — retry in a moment");
    }
    return { kind: "closing" };
  }
  // 3. The run's session, `live`: no "starting fresh" line for a uid with no record.
  const sessions = await deps.openSessions();
  if ("exit" in sessions) {
    leave();
    return { kind: "exit", code: sessions.exit };
  }
  // 4. DR-8: a gone workload is said, with no local fallback.
  const host = deps.host();
  if (host === null) {
    leave();
    return { kind: "exit", code: 1 };
  }
  let gone = false;
  try {
    gone = (await host.describe(name)) === null;
  } catch {
    // Unknown: the dial reports it.
  }
  if (gone) {
    leave();
    return refuse(
      `the ${noun} no longer exists — session ${untrustedText(plan.sessionId)} cannot be re-attached; its transcript is kept on this laptop`,
    );
  }
  // 5. ONE broker for the runtime and the TUI (AGENTS §7).
  const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
  let runtime: EngineRuntime;
  try {
    runtime = await deps.attach(host, sessions, permissions);
  } catch (error) {
    leave();
    return refuse(message(error));
  }
  // 6. A live relay: `prepare` (it freezes BEFORE this client opens, D5).
  let conn: ControlConn | null = null;
  // The turn to adopt: the record's, read before the dial, unless the relay names
  // a newer one (a wake started since; once prepared it starts none).
  let runTurnId = deps.owner.runTurnId;
  if (plan.handover) {
    const prepared = await prepareHandover(deps, lockOf);
    if (prepared.kind !== "prepared" && prepared.kind !== "join") {
      await runtime.release();
      leave();
      if (prepared.kind === "refuse") {
        return refuse(deps.relayRefusal?.() ?? "a detached run owns it");
      }
      return { kind: "closing" };
    }
    if (prepared.kind === "prepared") {
      conn = prepared.conn;
      runTurnId = prepared.turnId ?? runTurnId;
    }
  }
  // 7. The live session, eagerly (the runtime is lazy otherwise).
  let attached: boolean;
  try {
    // The run's own turn (its relay minted the id, owner.json carries it) is
    // this TUI's too: auto-accept may answer it (B2).
    attached = await runtime.attachTo(
      plan.sessionId,
      sessions.resume,
      runTurnId !== undefined ? { adoptTurn: runTurnId } : {},
    );
  } catch (error) {
    conn?.close(); // the relay aborts
    await runtime.release();
    leave();
    return refuse(message(error));
  }
  if (!attached && conn !== null) {
    // The relay has not opened its session yet: never seed it under the relay.
    conn.close();
    await runtime.release();
    leave();
    return refuse("the detached run is still starting — retry in a moment");
  }
  // 8. `commit`: irrevocable on the relay's side; its last save is done at the ack.
  let wakePending = false;
  if (conn !== null) {
    const times = { ...HANDOVER_TIMES, ...deps.handoverTimes };
    const ack = await conn.send({ op: "commit" }, times.ackMs).catch(() => null);
    const acked = ack?.ok === true;
    wakePending = ack?.ok === true && ack.wakePending === true;
    conn.close();
    if (!acked && lockOf(dir) !== null) {
      await runtime.release();
      leave();
      return refuse(
        "the hand-over did not complete; the detached run still owns it — retry in a moment",
      );
    }
    // No ack and its lock is dead: the relay died, this client is the owner.
  }
  let seeded = sessions;
  if (!attached) {
    // The pod no longer has it (closed, reaped): open it NOW from the laptop
    // copy, create-or-attach. A second TUI attaches the first's live session
    // instead of keeping its own stale seed until its first send (KO 4). The
    // copy is read HERE: the one from step 3 predates the dial, and a TUI that
    // closed the session meanwhile saved a longer one (R8).
    try {
      const fresh = await deps.readRecord();
      await runtime.openSeeded(fresh);
      seeded = { ...sessions, resume: fresh };
    } catch (error) {
      await runtime.release();
      leave();
      return refuse(message(error));
    }
  }
  if (!attached && seeded.resume === null) {
    // The seeded path (the runtime was built with the run's uid and record).
    sessions.notices.notify(
      warning(
        `That session is gone from the ${noun}`,
        `this laptop has no copy of ${untrustedText(plan.sessionId)} · it starts empty`,
      ),
    );
  }
  // 9. The run's record: what it IS. Any TUI that finds no TUI record writes one.
  const record = (state: "attached" | "idle", detail?: string): OwnerRecord => ({
    schemaVersion: RUN_STATE_VERSION,
    kind: "tui",
    pid,
    appVersion: APP_VERSION,
    sessionId: plan.sessionId,
    state,
    ...(detail !== undefined ? { detail } : {}),
    lastActivityAt: now(),
    // The run's `--auto-accept` and its turn, carried on: a later terminal
    // (the relay gone) starts from them (D2, B2).
    ...runAutoFields(runAutoMode(deps.owner)),
    rm: plan.rm,
    cwd: deps.owner.cwd ?? deps.cwd,
    created: deps.entry.created,
    // A later terminal finds a draining relay by it.
    ...(deps.owner.control !== undefined ? { control: deps.owner.control } : {}),
    ...(runTurnId !== undefined ? { runTurnId } : {}),
  });
  const writeRecord = (state: "attached" | "idle", detail?: string): boolean => {
    try {
      writeOwner(dir, record(state, detail));
      return true;
    } catch {
      // A full disk: presence still drives `ps`.
      return false;
    }
  };
  if ((deps.owner.kind !== "tui" || deps.owner.state !== "attached") && !writeRecord("attached")) {
    sessions.notices.notify(
      warning("Couldn't write the run's state file", "tentacle ps may show it wrong"),
    );
  }
  const others = (): number => attachers(dir, deps.procOf).filter((a) => a.pid !== pid).length;
  // R6 (owner, 2026-11-02): a SIGTERM / SIGHUP / crash of the last TUI deletes
  // only a session confirmed saved on the laptop; else it stays, and the record
  // says so (`ps`).
  const disarm = !plan.rm
    ? () => {}
    : deps.armNet(
        host,
        () => others() > 0,
        () => runtime.saveConfirmed(),
        () => void writeRecord("idle", `not saved — workload kept: tentacle rm ${name}`),
      );
  if (plan.rm) {
    sessions.notices.notify(
      info(`Quitting deletes this ${noun} unless another session uses it`, "a running turn stops"),
    );
  }
  // The session's auto-accept, shared by its TUIs, laptop-side (B3): its file
  // if one flipped it, else the run's `--auto-accept` from owner.json only —
  // never the socket, never the pod (D2).
  const autoAccept = await openSharedAutoAccept({
    dir,
    sessionId: plan.sessionId,
    fallback: runAutoMode(deps.owner),
    onWriteError: (notice) => sessions.notices.notify(notice),
  });
  // Auto-accept on at attach is not announced (D15): the footer shows it.
  // What the TUI's `/quit` chose and what happened to its session (A2): read
  // by `finish`; neither changes once it began.
  let finishing = false;
  let closeForAll = false;
  let closedElsewhere = false;
  let closedBy: "closed" | "deleted" | "gone" = "closed";
  /** The session this TUI is on: the run's, a fresh one after `/clear`. */
  let current = plan.sessionId;
  const runQuit: RunQuit = {
    othersOnSession: () => othersOnSession(dir, deps.procOf, pid, current),
    closeForAll: () => {
      if (!finishing) closeForAll = true;
    },
    closedElsewhere: (reason) => {
      if (!finishing) {
        closedElsewhere = true;
        closedBy = reason;
      }
    },
  };
  const createSession: LocalRuntime["createSession"] = () => {
    const controller = runtime.createSession();
    const id = controller.sessionId;
    if (id !== null && id !== current) {
      current = id;
      autoAccept.use(id); // per session: the fresh one's state, the value carried over
      try {
        setPresenceSession(presence, id);
      } catch {
        // Unwritable: it still counts on the run (`others`); only the dialog's count is off.
      }
    }
    return controller;
  };
  /** Wait (bounded) until no other TUI is on `current`: they leave on the close. */
  const othersLeft = async (): Promise<void> => {
    const deadline = now() + (deps.othersWaitMs ?? OTHERS_LEAVE_MS);
    while (runQuit.othersOnSession() > 0 && now() < deadline) {
      await new Promise((r) => setTimeout(r, OTHERS_POLL_MS));
    }
  };

  /**
   * No `--rm`: the run's last state, read AFTER this TUI's presence went, so of two
   * leaving together one always sees nobody (S3: the last one out writes it,
   * `ps` never says `tui lost` after a clean quit). An `--rm` run has no such
   * step: the dir may be under the closer's delete. Only over a record still
   * `attached`: a closer's noted `idle` (its save not confirmed) stands.
   */
  const lastOut = (): void => {
    const read = readOwner(dir);
    if (!plan.rm && others() === 0 && read.kind === "owner" && read.owner.state === "attached") {
      writeRecord("idle");
    }
  };

  const finish = async (inkRan: boolean, detached = false): Promise<void> => {
    finishing = true;
    autoAccept.stop();
    if (!inkRan || detached) {
      // 1. The user quit nothing (or asked to DETACH): the session stays, nothing
      // ends. A detach leaves this terminal only, so the record is read after its
      // presence went (`lastOut`) — the last one out writes `idle`.
      disarm();
      await runtime.release();
      leave();
      if (detached) {
        lastOut();
      }
      return;
    }
    if (closedElsewhere && !closeForAll) {
      // 2. Another TUI's `/quit` closed the session: it saved it and decides
      // the workload. Nothing to read or delete here. `release` seals: a turn
      // ending after it reports nothing.
      disarm();
      await runtime.release();
      leave();
      lastOut();
      write(
        say.info(
          "attach.session_ended",
          closedBy === "closed"
            ? `${shown} · session closed by another terminal`
            : closedBy === "gone"
              ? // Gone while the link was down: no terminal is known to have closed it (Q10).
                `${shown} · the session ended in the ${noun}`
              : `${shown} · session deleted`,
        ),
      );
      return;
    }
    // 3. This quit ends its session: confirmed for all, or alone on it, a TUI
    // on another session of the run included: `quitPlan` then says why the
    // workload stays (D1). Advisory: it decides only whether to try for the
    // lock, so a TUI leaving others on its session never stops a draining
    // relay. My presence stays until the end: gone first, another TUI's exit
    // net could fire under this save.
    let deleting = plan.rm && (closeForAll || runQuit.othersOnSession() === 0);
    /** A relay left draining for a TUI on another session: no lock tried, `quitPlan` says why. */
    let spared = false;
    // 4. The run's lock through the delete, exactly the relay's rule. Taken
    // BEFORE the authoritative read of who else is here: an attacher that
    // registers after that read sees the lock and waits (`joinRun` step 2).
    let lock: { release(): void } | null = null;
    if (deleting) {
      // Only a draining relay: another holder is a TUI that quit in the same
      // instant, with its save and delete running. The lock lets one through.
      // Its call may be a turn this quit stops (the session being closed), never
      // one on another session (D1): that TUI is untouched, the relay stays.
      if (lockOf(dir) !== null && (await relayDraining(deps))) {
        // ONE read, after the probe's round trip. The same-session exemption
        // holds only for a close for all: a Ctrl+C closes nobody else's session.
        const here = attachers(dir, deps.procOf).filter((a) => a.pid !== pid);
        const onSession = here.filter((a) => a.sessionId === current).length;
        if (closeForAll ? here.length > onSession : here.length > 0) {
          spared = true;
          deleting = false;
        } else {
          await (deps.stopHolder ?? ((d) => stopDetachedRun(d, RELAY_STOP_GRACE_MS, deps.procOf)))(
            dir,
          );
        }
      }
      try {
        lock = spared ? null : acquireResidentLock(dir, deps.procOf);
      } catch {
        lock = null; // lost: no delete
      }
      if (lock && !closeForAll && runQuit.othersOnSession() > 0) {
        // Alone on it a moment ago, someone registered meanwhile (S3): theirs now.
        lock.release();
        lock = null;
        deleting = false;
      }
    }
    // 5. Before the close: afterwards the session is not listed. Read for the
    // session this TUI is on (its `/clear`ed one may not be open: no use).
    const use: ResidentUse | null = lock
      ? await bounded(
          runtime.residentUse(current, { ownMayBeAbsent: true }),
          deps.useTimeoutMs ?? USE_READ_TIMEOUT_MS,
        ).catch(() => null)
      : null;
    // 6. The last save, then the close: for every TUI on it when confirmed,
    // else `ifLast`.
    // `ending`: alone on its session, the `ifLast` close ends it (Q2).
    const quit = await runtime.quit({ closeForAll, ending: runQuit.othersOnSession() === 0 });
    // 7. Closed for all: its other TUIs leave on the close (bounded; one that
    // hangs is counted below and keeps the workload). Only the lock holder
    // decides, so only it waits: two `/quit`s at once must not wait on each other.
    // A spared quit decides too (its `stay` line): it waits, or it would blame them.
    if ((lock || spared) && closeForAll && quit.saved && quit.sessionsKept === 0) {
      await othersLeft();
    }
    // 8. With nobody else, the run's last state; if the lock went elsewhere it
    // is that holder's to write.
    const lost = deleting && lock === null;
    if (others() === 0 && !lost) {
      writeRecord("idle");
    }
    // The transcript is on the laptop before any delete: not confirmed, no delete.
    const unsaved = await sessions.saver.drain();
    const saved = quit.saved && unsaved.length === 0;
    if (lost && existsSync(dir)) {
      write(say.info("attach.session_ended", `${shown} · another terminal is closing the run`));
    }
    // R2: never a silent detach. An unconfirmed save is said with `--rm` AND
    // without; "still in the workload" only when the daemon kept it.
    if (!saved) {
      const where =
        quit.sessionsKept > 0
          ? `the session is still in the ${noun}`
          : "the session ended, but its last save did not reach this laptop";
      write(
        say.warning("session.not_saved", {
          what: `${shown} · ${UNSAVED_NOTE}`,
          why: where,
          ...(quit.sessionsKept > 0 ? { next: `tentacle attach ${name}` } : {}),
        }),
      );
    }
    // 9. The ONE decision.
    const decided: QuitPlan =
      lock || spared
        ? quitPlan({
            rm: plan.rm,
            othersAttached: others(),
            othersOnSession: runQuit.othersOnSession(),
            saved,
            sessionsKept: quit.sessionsKept,
            use,
          })
        : { kind: "stay" };
    if (decided.kind === "stay") {
      if (decided.why !== undefined) {
        const detail = `not removed: ${decided.why} — tentacle rm ${name}`;
        write(notRemoved(decided.why));
        writeRecord("idle", detail);
      } else if (!saved) {
        // No `--rm`: no delete to hold, and `quitPlan` gives no `why`: the
        // record still says the run did not end, so `ps` agrees with the line.
        writeRecord("idle", UNSAVED_NOTE);
      }
      disarm();
      leave();
      if (saved) {
        lastOut();
      }
      lock?.release();
      return;
    }
    // 8. The ONE verified delete.
    const removal = await bounded(
      removeVerifiedKept(deps.entry, deps.keptFile, { hostFor: () => host }),
      deps.removeTimeoutMs ?? REMOVE_TIMEOUT_MS,
    ).catch((error: unknown): KeptRemoval => ({ kind: "failed", reason: message(error) }));
    const purge =
      removal.kind !== "unreachable" &&
      removal.kind !== "failed" &&
      removal.forgetError === undefined;
    if (removal.kind === "unreachable" || removal.kind === "failed") {
      const detail = `not removed: ${removal.reason} — tentacle rm ${name}`;
      write(notRemoved(removal.reason));
      writeRecord("idle", detail);
    } else if (removal.forgetError !== undefined) {
      // The workload's fate and its index entry are two facts (relay.ts).
      const detail = `${removalFate(removal.kind)}, but its entry in the kept index stayed: ${removal.forgetError} — tentacle rm ${name}`;
      write(
        say.warning("run.not_removed", {
          what: `${shown} · ${removalFate(removal.kind)}`,
          why: `its entry in the kept index stayed: ${removal.forgetError}`,
          next: `tentacle rm ${name}`,
        }),
      );
      writeRecord("idle", detail);
    } else if (removal.kind === "removed") {
      (deps.info ?? write)(say.info("run.removed", `Removed ${shown}`));
    } else if (removal.kind !== "gone") {
      // `other`: the name now holds another tentacle workload (R3). Nothing was
      // deleted; the stale entry went with the run.
      write(
        say.info("run.removed", `${shown} · ${removalFate(removal.kind)} · nothing was removed`),
      );
    }
    // 10. The net LAST (§7); a completed removal takes the run dir — the lock
    // and my presence with it; else they go now.
    disarm();
    if (purge) {
      purgeRunDir(dir);
    } else {
      leave();
      lock?.release();
    }
  };
  return {
    kind: "joined",
    sessions: seeded,
    runtime,
    permissions,
    attached,
    finish,
    runQuit,
    createSession,
    autoAccept,
    wakePending,
    rm: plan.rm,
  };
}

/** S2b Q4 (b): the removal that clears the entry deletes the run dir. */
function purgeRunDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Left: `ps` shows it, `rm` clears it.
  }
}
