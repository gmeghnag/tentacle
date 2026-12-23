/**
 * The hop's ordered sequence (docs/feat/session-hop.md D1) — pure in the sense
 * that matters: every EFFECT arrives as an injected function (a target factory,
 * a record reader, the commit hook, the leave hook), so this module decides
 * ORDER and nothing else. It never dials an engine, never writes a file, never
 * touches the terminal: a hop's output is a status sink and a notice sink (D6).
 *
 * The rule the whole file is built around: a session is never lost. The target
 * is opened BEFORE the old runtime is sealed or disposed, so a failure at any
 * step leaves the old one live and saving; and once the target holds the
 * session, NOTHING rolls back (review M3) — a dispose that fails or hangs is
 * one notice, never a half-moved session.
 *
 * A hop IS the existing `--resume` seed path (AGENTS §7, one session path): the
 * same `createLocalRuntime`, the same broker, the same saver, the laptop's own
 * record of the SAME uid.
 */
import type { LoadResult, SessionRecord } from "@tentacle/agent";
import { releaseRefusedText } from "@tentacle/daemon";
import {
  DomainErrorCode,
  type HandoverCarry,
  HandoverCarrySchema,
  JsonRpcErrorCode,
  type LogCursor,
  isReleaseRefusedReason,
} from "@tentacle/protocol";
import type { HopSpec } from "@tentacle/tui";
import type { KubeNamespace } from "./engine-select.ts";
import {
  type HopPlace,
  REMOTE_ALREADY_ON,
  REMOTE_LEAVE_DAEMON_FIRST,
  REMOTE_NOT_ON,
  ownUidVerdict,
  placeText,
  remoteFromWorkloadText,
} from "./hop-plan.ts";
import type { HopFolderFate } from "./hop-turn.ts";
import type { LocalRuntime, PersistingController } from "./local-runtime.ts";
import type { OwnUse } from "./relay-state.ts";

/** How long the commit lets the old runtime close before it gives up (D1 step 5). */
export const HOP_DISPOSE_TIMEOUT_MS = 3_000;

/**
 * What a target factory built: the runtime, where the session now is, and how
 * to undo the build. The factory owns everything engine-side (provision, the
 * kept labels, the delete of what it created — D5); the orchestrator only calls
 * `rollback` when the hop fails, and never invents its own cleanup.
 */
export interface HopBuilt {
  readonly runtime: LocalRuntime;
  /** The badge's facts after the hop (`local` has no badge: D3). */
  readonly place: HopPlace;
  /**
   * Whether the laptop's folder is visible in the new place (docs/feat/session-hop-ux
   * OD6): `shared` (a container built WITH the mount), `not shared` (a pod, or an
   * existing workload nobody mounted for), `local` (it IS the laptop's). The one
   * fact the wake-up message could not otherwise state, since it comes from the
   * container build's plan (`plan.kind === "mount"`), which is not on `HopPlace`.
   */
  readonly folder: HopFolderFate;
  /** The daemon runs in a pod: spilled output is "saved in the pod". */
  readonly daemonInPod: boolean;
  /**
   * The daemon existed before this hop (any `attach`), so it may already hold
   * our uid — D1 step 4(a) then checks it first. A fresh worker or container
   * cannot, so it skips.
   */
  readonly preexisting: boolean;
  /**
   * Undo the build: dispose the runtime and remove the workload THIS hop
   * created (never a user-owned one). Never throws — a rollback that failed is
   * one notice, not a second failure of the hop.
   */
  readonly rollback: () => Promise<void>;
  /**
   * OD3: the k8s namespace's PROVENANCE (`namespace ns (from context; …)`) when
   * the build resolved one. It rides the outcome line because under auto-accept
   * NO prompt is shown and a typed `/move` never asks — the transcript is then
   * the only place the owner can read why that namespace was dialled.
   */
  readonly trace?: string;
}

export type HopBuild =
  | { readonly kind: "built"; readonly built: HopBuilt }
  /** It could not be built (a pull, an inject, a refused dial): the old session is untouched. */
  | { readonly kind: "failed"; readonly notice: string };

export interface HopRequest {
  readonly spec: HopSpec;
  /**
   * The uid of the session being moved: the SAME id on the target, so the
   * laptop's `<uid>.jsonl` continues (never a new session).
   */
  readonly sessionId: string | null;
  /**
   * Where the session is NOW (the facade's `view.place`): what `hopMode`
   * decides the kind of transition from. The facade always fills it; a caller
   * that does not is on the laptop (`local`), which is the only origin the
   * pre-RA3′ surface had.
   */
  readonly from: HopPlace;
  /**
   * The owner's approval already carried the mount gate's warning (a PROPOSED
   * move's prompt merged it, D9/M6): the build must not ask a second time
   * (H5 review finding 2). A typed `/move` never sets it.
   */
  readonly gateAnswered?: true;
  /**
   * OD3: the PROVENANCE of the namespace the spec was PINNED with (a proposal's
   * turn-end resolution). It rides the request so the build states WHY, instead
   * of re-resolving the value the pin already wrote — a re-resolution always
   * answers `explicit`, which hid the real source (fix round 2, finding 1).
   */
  readonly namespace?: KubeNamespace;
}

/**
 * The laptop store's ownership facts (docs/feat/remote-access-ra3.md design):
 * the two flips and the sidecar re-read, injected so this module still touches
 * no file. Exactly one of `handToDaemon`+`claim` (the daemon's adopt) and
 * `takeBack` can win — both are CASes under the session's lock (AGENTS §7,
 * `session-log-store.ts`), which is what makes the adopt the commit point.
 */
export interface HopOwner {
  /**
   * Write the `host: "daemon"` marker under the lock, carrying what moves with
   * the session (docs/feat/hop-carry-schedules.md D4); resolves the head the
   * daemon's claim compares.
   */
  handToDaemon(uid: string, carry?: HandoverCarry): Promise<LogCursor>;
  /** Put the `host: "laptop"` marker back, only while the daemon's marker is still pinned at `head`. */
  takeBack(uid: string, head: LogCursor): Promise<void>;
  /**
   * Re-read `<uid>.state.json`: the U0c answer to a lost one, plus the carry the
   * marker names (D5.3 — the daemon's release wrote its wakes + auto-accept there).
   */
  ownerOf(
    uid: string,
  ): Promise<{ readonly owner: "laptop" | "daemon" | "unknown"; readonly carry?: HandoverCarry }>;
}

export interface HopDeps {
  /**
   * Build the target runtime (H4's factories): the ONLY effect this module
   * cannot do itself. `sessionId` is the uid the target must take — the record
   * carries it when something was persisted, and it must still be the SAME uid
   * when nothing was (D1 step 3: `resume: null` PLUS the minted uid).
   */
  readonly build: (
    spec: HopSpec,
    sessionId: string,
    opts: { readonly gateAnswered?: true; readonly namespace?: KubeNamespace },
  ) => Promise<HopBuild>;
  /** The laptop record of a uid — the seed (`LogSessionStore.load`). */
  readonly load: (uid: string) => Promise<LoadResult>;
  /** A phase line (`moving to docker:box — saving the session`). Never the terminal (D6). */
  readonly status?: (line: string) => void;
  /**
   * Step 5's commit point, after the old controllers are sealed and before the
   * old runtime is disposed: the facade swaps to the target, the TUI moves its
   * controller, auto-accept is turned off (D2, D3, D9). Awaited, so the order
   * above is not a comment. A throw here does NOT roll back (the target holds
   * the session): it becomes the notice, and the old runtime is still disposed.
   */
  readonly onCommit?: (built: HopBuilt, facts: { readonly cwd?: string }) => void | Promise<void>;
  /**
   * After the old runtime was disposed: the D5 decision for the place we left
   * (D1 step 5). Resolves an optional notice (a kept workload, a delete that
   * could not be verified).
   */
  readonly afterLeave?: (spec: HopSpec) => Promise<string | null>;
  /**
   * The store's hand-over flips (docs/feat/remote-access-ra3.md design 4).
   * REQUIRED for a hop that changes the writer class and absent elsewhere: a
   * daemon transition without it is refused, never attempted half-way.
   */
  readonly owner?: HopOwner;
}

export type HopOutcome =
  | {
      readonly kind: "moved";
      readonly built: HopBuilt;
      /**
       * The session on the target, opened seeded under the SAME uid: the one
       * controller the TUI takes (never the target's `createSession`, F2).
       */
      readonly controller: PersistingController;
      /** The whole outcome in one line (`moved to docker:box — …`). */
      readonly notice: string;
      /**
       * Only the suffixes of `notice` (`the old session did not close`, a leave
       * notice): the TUI's own moved line carries them (D2 of
       * docs/fix/session-hop-live.md). Absent when the hop was clean.
       */
      readonly note?: string;
    }
  /** Nothing moved: the old runtime is live and saving, the notice says why. */
  | { readonly kind: "failed"; readonly notice: string };

/** `not moved: …` — the one shape of a refusal (`hopPlan`'s is the pre-flight one). */
export const notMoved = (why: string): HopOutcome => ({
  kind: "failed",
  notice: `not moved: ${why}`,
});

/** What `closeOrRefuseOwn` decided about our own uid on the target (D1 4(a)). */
type OwnVerdict = "ok" | "busy" | "unknown";

/**
 * The KIND of hop a `from`+`spec` pair asks for (docs/feat/remote-access-ra3.md
 * design 1): the daemon transitions are their own ordered sequence, a refusal is
 * this orchestrator's own guard (so a daemon transition is safe even though
 * `hopPlan` has no production caller yet), and everything else is the seed path.
 */
export type HopMode =
  /** laptop → the project's daemon: freeze, flip, adopt. */
  | { readonly kind: "toDaemon" }
  /** the daemon → the laptop: release, then open the seed here. */
  | { readonly kind: "fromDaemon" }
  /** today's path, unchanged. */
  | { readonly kind: "seed" }
  | { readonly kind: "refuse"; readonly text: string };

/**
 * `hopMode`: the one decision of what a hop IS. The texts are `hopPlan`'s, from
 * one constant each — a guard that reworded them would answer the same question
 * two ways.
 */
export function hopMode(from: HopPlace, spec: HopSpec): HopMode {
  if (spec.target === "daemon") {
    if (from.kind === "daemon") {
      return { kind: "refuse", text: REMOTE_ALREADY_ON };
    }
    if (from.kind === "workload") {
      return { kind: "refuse", text: remoteFromWorkloadText(from) };
    }
    return { kind: "toDaemon" };
  }
  if (from.kind === "daemon") {
    // `off` (a `local` spec with `remoteOff`), or a plain `/move local`: both are
    // the release. Any other target first leaves the daemon (row 6).
    return spec.target === "local"
      ? { kind: "fromDaemon" }
      : { kind: "refuse", text: REMOTE_LEAVE_DAEMON_FIRST };
  }
  if (spec.target === "local" && spec.remoteOff === true) {
    return { kind: "refuse", text: REMOTE_NOT_ON };
  }
  return { kind: "seed" };
}

/**
 * D1: move `old`'s session to the target the factory builds. The caller has
 * already decided the hop may run (`hopPlan`) and measured the facts; this
 * function is the ordered sequence, and every step's failure mode is one of
 * the `notMoved` lines below.
 */
export async function hopSession(
  old: LocalRuntime,
  request: HopRequest,
  deps: HopDeps,
): Promise<HopOutcome> {
  const { spec, sessionId } = request;
  if (sessionId === null) {
    return notMoved("this session has no id yet");
  }
  const mode = hopMode(request.from, spec);
  if (mode.kind === "refuse") {
    return notMoved(mode.text);
  }
  if (mode.kind === "toDaemon") {
    return toDaemon(old, sessionId, spec, deps);
  }
  if (mode.kind === "fromDaemon") {
    return fromDaemon(old, sessionId, spec, deps);
  }
  return seedHop(old, request, deps);
}

async function seedHop(old: LocalRuntime, request: HopRequest, deps: HopDeps): Promise<HopOutcome> {
  const { spec, sessionId } = request;
  if (sessionId === null) {
    return notMoved("this session has no id yet");
  }
  // ---- step 2: prepare (reversible; the old runtime is not touched) --------
  // The record is read FIRST, so a copy that cannot be read refuses the hop
  // before a container is created for it (moving now would lose the very
  // conversation the hop exists to carry).
  const stored = await deps.load(sessionId);
  if (stored.status === "unreadable") {
    return notMoved(`the laptop copy of this session could not be read (${stored.reason})`);
  }
  // An ABSENT file means "nothing persisted" (M2) only when this runtime holds
  // no controller for the uid. A session WITH turns whose save failed (a lock,
  // EACCES, ENOSPC) has no file either, and a STALE file (an earlier save
  // landed, a later one failed) is just as wrong a seed: the record is read
  // again AFTER the freeze, which is what heals it (review H2 round 2, HIGH).
  const holdsIt = old.holdsSession(sessionId);
  deps.status?.(`moving to ${targetText(spec)} — preparing the target`);
  const built = await deps.build(spec, sessionId, {
    ...(request.gateAnswered === true ? { gateAnswered: true as const } : {}),
    ...(request.namespace === undefined ? {} : { namespace: request.namespace }),
  });
  if (built.kind === "failed") {
    return { kind: "failed", notice: built.notice };
  }
  const target = built.built;
  const failed = async (why: string): Promise<HopOutcome> => {
    await target.rollback();
    return notMoved(why);
  };

  // ---- step 3: freeze (the old runtime stays live: nothing is sealed) ------
  // The record read above only GUARDED this step (an unreadable copy must not
  // create a container); the SEED below is read after it, because the freeze is
  // what puts the latest history on disk.
  let seed: SessionRecord | null = null;
  if (stored.status === "ok" || holdsIt) {
    deps.status?.(`moving to ${targetText(spec)} — saving the session`);
    // THIS uid only (review M1): another session's failed save is not a reason
    // to refuse, and a hop never moves a session it could not put on disk.
    if (!(await old.freeze(sessionId))) {
      return failed("the session could not be saved");
    }
    // Only a read taken AFTER the freeze can say what the session holds: an
    // absent file may exist now, and a stale one may have been healed. Still
    // absent with a controller held means the save is what failed (refused
    // above); still absent with none really is an empty session (M2), and the
    // target opens the SAME uid unseeded.
    const again = await deps.load(sessionId);
    if (again.status === "unreadable") {
      return failed(`the laptop copy of this session could not be read (${again.reason})`);
    }
    if (again.status === "ok") {
      seed = again.record;
    }
  }

  // ---- step 4(a): a pre-existing target may already hold our uid ----------
  if (target.preexisting) {
    let own: OwnVerdict;
    try {
      own = await closeOrRefuseOwn(target, sessionId);
    } catch (error) {
      // A dropped link or a daemon error is still a refusal with the target
      // rolled back: the caller must answer the TUI, never see a rejection
      // that skips the rollback (review H2 round 2, MEDIUM).
      return failed(
        `can't tell whether ${targetText(spec)} holds this session — not joining it (${errorText(error, "no answer")})`,
      );
    }
    if (own === "busy") {
      return failed(`${targetText(spec)} still holds an older copy of this session`);
    }
    if (own === "unknown") {
      return failed(`can't tell whether ${targetText(spec)} holds this session — not joining it`);
    }
  }
  // D7's "someone else is already there" belongs to the FACTORY: it measures
  // the resident before it opens anything and reports a refusal instead of a
  // runtime, so by the time a hop gets here that check has passed (H6 wires
  // `attachVerdict` into it — and a check that must precede every open cannot
  // live after one).

  // ---- step 4(b): open on the target, then require its save ---------------
  deps.status?.(`moving to ${targetText(spec)} — opening the session`);
  let controller: PersistingController;
  try {
    // `openSeeded(null)` would CLEAR the runtime's own seed: the
    // nothing-persisted case passes `undefined`, so the factory's
    // `resume: null` + the uid it was given is what opens (M2). `claim`: the
    // seeded controller is handed over only through the outcome — a
    // `createSession` racing in (a TUI's foreign-close path, a `/clear`) gets
    // a fresh session and can never steal it (docs/fix/session-hop-live.md F2).
    controller = await target.runtime.openSeeded(seed === null ? undefined : seed, {
      claim: true,
    });
  } catch (error) {
    return failed(errorText(error, "the session could not be opened there"));
  }
  if (!target.runtime.saveConfirmedFor(sessionId)) {
    // Review M1: the open's own save must have LANDED, or the target's copy is
    // not the truth and the move would lose this turn.
    return failed("the session could not be saved there");
  }
  // D4 (docs/fix/session-hop-live.md): where the session's tools now run, as
  // the target daemon reports it. Cosmetic: a miss (`null`) keeps the laptop's.
  const cwd = await target.runtime.sessionCwd(sessionId).catch(() => null);

  // ---- step 5: commit — from here NOTHING rolls back (review M3) ----------
  const notes: string[] = [];
  try {
    // Seal BEFORE the swap and only after the target holds the session: a read
    // of the old runtime still in flight reports nothing from here on.
    old.sealSessions();
    await deps.onCommit?.(target, cwd === null ? {} : { cwd });
  } catch (error) {
    notes.push(errorText(error, "the view could not be switched"));
  }
  // Bounded: a hung daemon must not freeze the TUI on a hop it already made.
  if (!(await closesWithin(old, HOP_DISPOSE_TIMEOUT_MS))) {
    notes.push("the old session did not close");
  }
  try {
    const left = await deps.afterLeave?.(spec);
    if (left !== null && left !== undefined) {
      notes.push(left);
    }
  } catch (error) {
    // The session IS on the target: a cleanup that threw is one notice, not a
    // `moved` hop turned into a rejection (review H2 round 2, MEDIUM).
    notes.push(errorText(error, "the old place could not be tidied"));
  }
  const notice = [`moved to ${placeText(target.place)}`, ...notes].join(" — ");
  // OD3: the provenance rides the outcome too (a hop shows no prompt when
  // auto-accept answered it, and a typed `/move` never shows one at all), so a
  // live test reads "why that namespace" from the line it already keeps.
  const trace = target.trace === undefined ? [] : [target.trace];
  const note = [...notes, ...trace].join(" — ");
  return { kind: "moved", built: target, controller, notice, ...(note === "" ? {} : { note }) };
}

/**
 * docs/feat/remote-access-ra3.md design 5: laptop → the project's daemon —
 * freeze, flip, ADOPT. From the moment the adopt resolves nothing rolls back
 * (the load-bearing assumption): the daemon claimed the file under its lock, so
 * its claim IS the save and it is the only writer.
 */
async function toDaemon(
  old: LocalRuntime,
  uid: string,
  spec: HopSpec,
  deps: HopDeps,
): Promise<HopOutcome> {
  const owner = deps.owner;
  if (owner === undefined) {
    // Fail CLOSED: without the flips there is no hand-over, and an attempt
    // would leave a `daemon` marker nobody claims.
    return notMoved("this terminal cannot hand a session to the daemon");
  }
  // ---- step 2: is there anything to expose, and a daemon to expose it to ----
  const stored = await deps.load(uid);
  if (stored.status === "unreadable") {
    return notMoved(`the laptop copy of this session could not be read (${stored.reason})`);
  }
  if (stored.status === "absent" && !old.holdsSession(uid)) {
    // `handToDaemon` refuses a log with no entry: say it before a target exists.
    return notMoved("nothing to expose yet — send a message first");
  }
  deps.status?.(`moving to ${targetText(spec)} — preparing the target`);
  const built = await deps.build(spec, uid, {});
  if (built.kind === "failed") {
    return { kind: "failed", notice: built.notice };
  }
  const target = built.built;
  const failed = async (why: string): Promise<HopOutcome> => {
    await target.rollback();
    return notMoved(why);
  };
  // ---- step 3: freeze — the daemon's adopt reads the FILE, not the worker ---
  deps.status?.(`moving to ${targetText(spec)} — saving the session`);
  if (!(await old.freeze(uid))) {
    return failed("the session could not be saved");
  }
  // ---- step 3a: hold the wakes (D4) — the worker never fires after this -----
  // The carry is answered AS OF the hold; the table stays in memory, so a `hold
  // off` (any path that leaves the session here) re-arms exactly what it was.
  let carry: HandoverCarry;
  try {
    carry = await old.hold(uid, true);
  } catch (error) {
    await old.hold(uid, false).catch(() => undefined);
    return failed(
      `can't hold the scheduled wakes (${errorText(error, "no answer")}) — the daemon would not get them`,
    );
  }
  const letGo = async (): Promise<void> => {
    try {
      await old.hold(uid, false);
    } catch {
      // The old runtime is going away; nothing left to re-arm.
    }
  };
  const stopped = async (why: string): Promise<HopOutcome> => {
    await letGo();
    return failed(why);
  };
  // ---- step 3b: what the local agent is still doing (D8) -------------------
  // ONE `session/list` read, AFTER the freeze and the hold: the daemon inherits
  // none of this work, and no wake can slip out between the hold and the flip.
  let use: OwnUse | null;
  try {
    use = await old.ownUse(uid);
  } catch {
    use = null;
  }
  if (use === null) {
    // A doubt is a refusal (as `ownUidVerdict`): a busy session must never be
    // flipped out from under its own turn.
    return stopped("can't tell what the local agent is still doing");
  }
  const busy = use.own;
  if (busy !== null) {
    if (busy.running) {
      return stopped("a turn is still running in the local agent");
    }
    if (busy.jobs > 0) {
      return stopped("a background job or sub-agent is still running");
    }
  }
  // ---- step 4(a): the flip — the laptop's LAST write of this uid -----------
  let head: LogCursor;
  try {
    head = await owner.handToDaemon(uid, carry);
  } catch (error) {
    // Its text is the store's own (`OwnerRefusedError`): an open turn, a pending
    // fork, an empty log. Nothing was written.
    return stopped(errorText(error, "the session could not be handed over"));
  }
  // ---- step 4(b): the daemon claims it — the commit point -----------------
  deps.status?.(`moving to ${targetText(spec)} — opening the session`);
  let controller: PersistingController;
  try {
    controller = await target.runtime.adopt(uid);
  } catch (error) {
    return adoptFailed(old, target, owner, uid, head, error, spec, deps);
  }
  return commitHop(old, target, controller, "dispose", deps, carryNotes(carry, controller));
}

/**
 * D5: the adopt did not (provably) happen. Exactly one of `takeBack` and the
 * daemon's `claim` can win — both are CASes under the session's lock — so the
 * take-back is what decides. A take-back that did not win is TWO cases, and
 * only the sidecar tells them apart (review round 2, MEDIUM): a CAS refusal
 * (the daemon claimed the file) and an I/O fault (`tookBack` reports both as
 * `false`). Reading the marker decides; a guessed "the daemon has it" could
 * seal a worker in front of a session nobody holds.
 */
async function adoptFailed(
  old: LocalRuntime,
  target: HopBuilt,
  owner: HopOwner,
  uid: string,
  head: LogCursor,
  error: unknown,
  spec: HopSpec,
  deps: HopDeps,
): Promise<HopOutcome> {
  const reason = errorText(error, "no answer");
  const staysHere = async (): Promise<HopOutcome> => {
    // D4: the session stays on the laptop, so the held wakes must be armed again.
    try {
      await old.hold(uid, false);
    } catch {
      // The host is gone with this runtime; nothing to re-arm.
    }
    await target.rollback();
    return notMoved(`the daemon did not take the session (${reason}) — it stays here`);
  };
  if (await tookBack(owner, uid, head)) {
    return staysHere();
  }
  // The take-back did not win. `ownerOf` is the re-read U0c's client doc asks
  // for: `laptop` means the file is OURS (the take-back landed and its answer
  // was lost, or the flip never took), so the worker's saves still land and a
  // retried adopt would hand a live session away.
  const who = await ownerOfQuietly(owner, uid);
  if (who.owner === "laptop") {
    return staysHere();
  }
  deps.status?.(`moving to ${targetText(spec)} — the daemon has it`);
  try {
    const controller = await target.runtime.adopt(uid);
    return await commitHop(
      old,
      target,
      controller,
      "dispose",
      deps,
      who.carry === undefined ? [] : carryNotes(who.carry, controller),
    );
  } catch (retry) {
    // The retried adopt was REFUSED by code, so the daemon answered and never
    // claimed: the earlier take-back failed on I/O alone, and its CAS still
    // holds — take it back now that we know nobody holds the file.
    if (answeredWithCode(retry) && (await tookBack(owner, uid, head))) {
      return staysHere();
    }
    // The file is the daemon's (or nobody can say) and complete; the worker's
    // further saves are refused by the store with its one notice. Never a
    // second hand-over.
    old.sealSessions();
    await target.rollback();
    const why = errorText(retry, "no answer");
    return notMoved(
      who.owner === "daemon"
        ? `the daemon holds this session but it could not be opened here — reopen it with tentacle attach (${why})`
        : `the hand-over was never confirmed and neither copy says who owns this session — reopen it with tentacle attach (${why})`,
    );
  }
}

/**
 * docs/feat/remote-access-ra3.md design 7: the daemon → the laptop — RELEASE,
 * then open the seed here. A release that landed has already written
 * `host: "laptop"`, so the session is a complete laptop session on disk.
 */
async function fromDaemon(
  old: LocalRuntime,
  uid: string,
  spec: HopSpec,
  deps: HopDeps,
): Promise<HopOutcome> {
  deps.status?.(`moving to ${targetText(spec)} — preparing the target`);
  const built = await deps.build(spec, uid, {});
  if (built.kind === "failed") {
    return { kind: "failed", notice: built.notice };
  }
  const target = built.built;
  const failed = async (why: string): Promise<HopOutcome> => {
    await target.rollback();
    return notMoved(why);
  };
  // ---- step 3: the release — the daemon's LAST write of this uid -----------
  deps.status?.(`moving to ${targetText(spec)} — taking the session back`);
  // The carry the daemon writes into the marker it flips (D5.2): its wakes and
  // its auto-accept, read back from the marker rather than taken off the answer
  // (a lost answer still has the file — D5.3).
  let carry: HandoverCarry | undefined;
  try {
    await old.releaseOwn(uid);
    carry = await readCarry(deps.owner, uid);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === DomainErrorCode.ReleaseRefused) {
      const data = (error as { data?: { reason?: unknown } } | null)?.data;
      return failed(
        isReleaseRefusedReason(data?.reason)
          ? releaseRefusedText(data.reason)
          : "the daemon could not let go of this session",
      );
    }
    if (code === DomainErrorCode.UnknownSession || code === JsonRpcErrorCode.InvalidParams) {
      // A refused release changed nothing: the daemon does not hold this uid.
      return failed("the daemon does not hold this session");
    }
    // A LINK error: the answer was lost, never the request. Only the sidecar
    // says whether it landed (D6) — a retried release would read as failure.
    const owner = deps.owner;
    if (owner === undefined) {
      return failed("the daemon did not answer — the session stays there; retry");
    }
    const who = await ownerOfQuietly(owner, uid);
    if (who.owner === "laptop") {
      // It landed: the file is the laptop's, and the marker names what moves.
      carry = who.carry;
    } else if (who.owner === "daemon") {
      return failed("the daemon did not answer — the session stays there; retry");
    } else {
      return failed("the daemon did not answer, and neither copy can say who owns it");
    }
  }
  // ---- step 4: open the laptop's copy of the SAME file ---------------------
  deps.status?.(`moving to ${targetText(spec)} — opening the session`);
  const stored = await deps.load(uid);
  if (stored.status !== "ok") {
    return backOnDisk(
      old,
      target,
      uid,
      stored.status === "unreadable"
        ? `the laptop copy could not be read (${stored.reason})`
        : "the session is not on this laptop's disk",
    );
  }
  // A carry this build cannot read is DROPPED, never half-applied (FM): the
  // session opens without its wakes and the moved line says so (OD3).
  const parsed = carry === undefined ? undefined : HandoverCarrySchema.safeParse(carry);
  const usable = parsed?.success === true ? parsed.data : undefined;
  const notes: string[] = [];
  if (carry !== undefined && usable === undefined) {
    notes.push("its scheduled wakes did not move");
  }
  let controller: PersistingController;
  try {
    controller = await target.runtime.openSeeded(stored.record, {
      claim: true,
      ...(usable === undefined ? {} : { carry: usable }),
    });
  } catch (error) {
    return backOnDisk(old, target, uid, errorText(error, "the session could not be opened here"));
  }
  if (!target.runtime.saveConfirmedFor(uid)) {
    return backOnDisk(old, target, uid, "the session could not be saved here");
  }
  if (usable !== undefined) {
    notes.push(...carryNotes(usable, controller));
  }
  return commitHop(old, target, controller, "release", deps, notes);
}

/**
 * D7: the release landed but the laptop could not open it. The session is
 * complete on disk and is NOT re-exposed (a second hand-over inside a failure
 * path doubles the states; the disk that failed would fail it too).
 */
async function backOnDisk(
  old: LocalRuntime,
  target: HopBuilt,
  uid: string,
  reason: string,
): Promise<HopOutcome> {
  old.sealSessions();
  await target.rollback();
  return notMoved(
    `the session is back on this laptop's disk but could not be opened here (${reason}) — reopen it: tentacle --resume ${uid.slice(0, 8)}`,
  );
}

/**
 * D1 step 5 for a daemon transition: seal, swap, then leave the old runtime
 * inside a bound. `leave` is `release` when the old place is the DAEMON —
 * detaching, never closing, which would archive a session the person still has
 * (D3).
 */
async function commitHop(
  old: LocalRuntime,
  target: HopBuilt,
  controller: PersistingController,
  leave: "dispose" | "release",
  deps: HopDeps,
  extra: readonly string[] = [],
): Promise<HopOutcome> {
  const notes: string[] = [...extra];
  try {
    old.sealSessions();
    await deps.onCommit?.(target, {});
  } catch (error) {
    notes.push(errorText(error, "the view could not be switched"));
  }
  const settled = await settlesWithin(
    () => (leave === "release" ? old.release() : old.dispose()),
    HOP_DISPOSE_TIMEOUT_MS,
  );
  if (!settled) {
    notes.push("the old session did not close");
  }
  const notice = [`moved to ${placeText(target.place)}`, ...notes].join(" — ");
  const note = notes.join(" — ");
  return { kind: "moved", built: target, controller, notice, ...(note === "" ? {} : { note }) };
}

/** Did the take-back win? (A second CAS, so the answer is the flock's, never a guess.) */
async function tookBack(owner: HopOwner, uid: string, head: LogCursor): Promise<boolean> {
  try {
    await owner.takeBack(uid, head);
    return true;
  } catch {
    return false;
  }
}

/** The sidecar's answer, or `unknown` when it cannot be read (never a guess). */
async function ownerOfQuietly(
  owner: HopOwner,
  uid: string,
): Promise<{ readonly owner: "laptop" | "daemon" | "unknown"; readonly carry?: HandoverCarry }> {
  try {
    return await owner.ownerOf(uid);
  } catch {
    return { owner: "unknown" };
  }
}

/** The daemon ANSWERED — a coded refusal changed nothing, a link error changed nothing either (`code` absent). */
function answeredWithCode(error: unknown): boolean {
  return typeof (error as { code?: unknown } | null)?.code === "number";
}

/** The carry the daemon's release marker names (D5.3): one re-read, `undefined` when it cannot be read. */
async function readCarry(
  owner: HopOwner | undefined,
  uid: string,
): Promise<HandoverCarry | undefined> {
  if (owner === undefined) {
    return undefined;
  }
  return (await ownerOfQuietly(owner, uid)).carry;
}

/**
 * D6: did the target take the auto-accept the carry asked for? One note when it
 * did not — the target's own value (off) stands, never a retry loop.
 */
function carryNotes(carry: HandoverCarry, controller: PersistingController): string[] {
  if (carry.mode === undefined) {
    return [];
  }
  // decision-guard R4.1 P3: a `guarded` switch never moves as plain `on`. It
  // stays guarded only on a target that can guard (it says so after the claim
  // or the seed); anywhere else it landed OFF, and the line says why.
  if (carry.mode === "guarded") {
    return controller.autoAccept.shared() && controller.autoAccept.current() === "guarded"
      ? []
      : ["guardrail unavailable here: auto-accept off"];
  }
  if (controller.autoAccept.shared() && controller.autoAccept.current() === "on") {
    return [];
  }
  return ["auto-accept could not move — it is off"];
}

/** The target as the status row and the refusals say it (D3's badge wording, in words). */
function targetText(spec: HopSpec): string {
  if (spec.target === "local") {
    return "local";
  }
  if (spec.target === "attach") {
    return placeText({ kind: "workload", ...spec.workload });
  }
  // RA1: `/remote-control`'s own target, in the user-facing word.
  if (spec.target === "daemon") {
    return "the daemon";
  }
  return spec.image === undefined ? "a container" : `a container (${spec.image})`;
}

/** D1 step 4(a)/D7c: our own uid on the target — seed, close it first, or refuse. */
async function closeOrRefuseOwn(target: HopBuilt, sessionId: string): Promise<OwnVerdict> {
  const verdict = ownUidVerdict(await target.runtime.ownUse(sessionId));
  switch (verdict.kind) {
    case "absent":
      return "ok";
    case "unknown":
      return "unknown";
    case "busy":
      return "busy";
    case "close":
      // The daemon's `open` would ATTACH this copy and ignore the seed (review
      // H1), so it is closed first — and only a fresh read may say it is gone.
      return (await target.runtime.closeOwn(sessionId)) ? "ok" : "busy";
  }
}

/** `old.dispose()` inside a bound: `true` when it settled, `false` on a throw or a timeout. */
async function closesWithin(old: LocalRuntime, ms: number): Promise<boolean> {
  return settlesWithin(() => old.dispose(), ms);
}

/** Any teardown inside a bound (a dispose, a release): `false` on a throw or a timeout. */
async function settlesWithin(run: () => Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    const closed = run().then(
      () => true,
      () => false,
    );
    return await Promise.race([closed, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** One line, no raw daemon text: an error's message is container-supplied (AGENTS §7). */
export function errorText(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? fallback : message;
}
