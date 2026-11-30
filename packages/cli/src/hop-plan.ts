/**
 * The hop's decisions (docs/feat/session-hop.md, slice H1), pure: may this
 * `/move` run now (D1 step 1), may this workload be joined (D7), and what
 * happens to a hop-created container on the way back (D5). No IO, no React, no
 * engine: the orchestrator (`session-hop.ts`) only executes what is decided here.
 */
import type { HopSpec, HopWorkload } from "@tentacle/tui";
import { workloadText as hopWorkloadText } from "@tentacle/tui";
import type { OwnUse, ResidentUse } from "./relay-state.ts";
import { untrustedText } from "./untrusted-text.ts";

/** Where the session is now (the badge has no "local" word: this is the plan's). */
export type HopPlace =
  | { readonly kind: "local" }
  | {
      readonly kind: "workload";
      readonly engine: HopWorkload["engine"];
      readonly name: string;
      readonly container?: string;
      /** k8s only (OD1): the namespace the session's pod is in. */
      readonly namespace?: string;
    }
  /**
   * The project's `tentacle daemon` (docs/feat/remote-access.md RA1): the place
   * `/remote-control` hops to. No fields — the record and the URL it dials are
   * the target's (`cli/src/serve-pick.ts`), never the place's.
   */
  | { readonly kind: "daemon" };

export interface HopPlanInput {
  readonly spec: HopSpec;
  readonly current: HopPlace;
  /** The origin is hop-capable (D8). */
  readonly capable: boolean;
  /** A hop is already running (`/move cancel` aborts it, nothing else starts). */
  readonly hopping: boolean;
  /** The link is up (a hop is refused while it is not). */
  readonly linkUp: boolean;
  /** A session switch is in flight. */
  readonly switching: boolean;
  /** A compaction holds the session. */
  readonly compacting: boolean;
  /** Background sub-agents still running (Q2: refused, never killed). */
  readonly subagents: number;
  /** The session's running background shell jobs (Q2). */
  readonly jobs: number;
  /** Our own turn runs. */
  readonly running: boolean;
  /** Messages queued daemon-side (D4: they run first). */
  readonly queued: number;
  /**
   * The clients ATTACHED to the daemon session other than this TUI
   * (docs/feat/remote-access.md RA1, D10): read only for the hop back from the
   * daemon; every other caller passes 0. `null` = the caller could not tell, and
   * a doubt is a refusal (as `ownUidVerdict`). RA3′ measures it as own
   * `attached - 1` from `ownUseOf` (`cli/src/relay-state.ts`).
   */
  readonly attachedOthers: number | null;
}

export type HopPlan =
  | { readonly kind: "hop" }
  /** D4: the hop takes the first true idle; nothing is built yet. */
  | { readonly kind: "queue" }
  /** One line, and nothing happens. */
  | { readonly kind: "notice"; readonly text: string };

/**
 * RA1 rows 2/3/5/6's texts, ONE wording site: `hopPlan` answers them before a
 * hop is built, `hopMode` (`session-hop.ts`) is the orchestrator's own guard and
 * must not say the same thing in other words (docs/feat/remote-access-ra3.md 1).
 */
export const REMOTE_NOT_ON = "remote control is not on";
export const REMOTE_ALREADY_ON = "remote control is already on";
export const REMOTE_LEAVE_DAEMON_FIRST = "can't move from the daemon: /remote-control off first";
/** Row 5: the daemon is reachable only from the laptop (a pod is not trusted, AGENTS §7). */
export const remoteFromWorkloadText = (place: HopPlace): string =>
  `can't use remote control from ${placeText(place)}: /move local first`;

/**
 * `docker:box`, `kubernetes:<ns>/web-0/app` — the workload as the badge and every
 * notice say it. ONE label function (OD1, `workloadText`), whose names go through
 * `oneLine` because a proposed `move_session` supplies them (AGENTS §7).
 */
export function workloadText(workload: HopWorkload): string {
  return hopWorkloadText(workload);
}

/** Purely structural: is this the same workload, byte for byte? */
function workloadKey(workload: HopWorkload): string {
  return workload.container === undefined
    ? `${workload.engine}:${workload.name}`
    : `${workload.engine}:${workload.name}/${workload.container}`;
}

/** The same, for the place the session is at now (`local` has no badge). */
export function placeText(place: HopPlace): string {
  if (place.kind === "local") {
    return "local";
  }
  // RA1: the daemon has no engine and no workload name — the user-facing word.
  return place.kind === "daemon" ? "daemon" : workloadText(place);
}

/** Is `spec` asking for the place we are already at? (An exact place: a k8s container is part of it.) */
function samePlace(spec: HopSpec, current: HopPlace): boolean {
  if (spec.target === "local") {
    return current.kind === "local";
  }
  if (spec.target === "daemon") {
    return current.kind === "daemon";
  }
  if (spec.target !== "attach" || current.kind !== "workload") {
    return false;
  }
  return workloadKey(spec.workload) === workloadKey(current);
}

/**
 * D1 step 1: may this `/move` run now, be queued, or be refused with one line?
 * The refusals come first and are about FACTS the caller measured (never about
 * the target, which fails later, in step 2); a running turn and a daemon queue
 * only ever defer, and nothing is built before the first true idle (D4).
 */
export function hopPlan(input: HopPlanInput): HopPlan {
  const notice = (text: string): HopPlan => ({ kind: "notice", text });
  if (!input.capable) {
    return notice("not available here");
  }
  if (input.hopping) {
    return notice("a move is already running");
  }
  if (!input.linkUp) {
    return notice("can't move: the link is down");
  }
  if (input.switching) {
    return notice("can't move: switching sessions");
  }
  if (input.compacting) {
    return notice("can't move: a compaction is running");
  }
  // RA1 row 2 (D2): `off` is only about the daemon. It must come BEFORE the
  // already-there row, or `off` from local would read `already local`.
  if (input.spec.target === "local" && input.spec.remoteOff === true) {
    if (input.current.kind !== "daemon") {
      return notice(REMOTE_NOT_ON);
    }
  }
  // RA1 row 3: nothing to do, and nothing is built.
  if (input.spec.target === "daemon" && input.current.kind === "daemon") {
    return notice(REMOTE_ALREADY_ON);
  }
  if (samePlace(input.spec, input.current)) {
    return notice(
      input.current.kind === "local" ? "already local" : `already in ${placeText(input.current)}`,
    );
  }
  // RA1 row 5: the daemon is a single place, reachable only from the laptop —
  // a pod's session goes home first (the pod is not trusted, AGENTS §7).
  if (input.spec.target === "daemon" && input.current.kind === "workload") {
    return notice(remoteFromWorkloadText(input.current));
  }
  // RA1 row 6 (D4): releasing the daemon and moving on are two steps, never one.
  if (
    input.current.kind === "daemon" &&
    (input.spec.target === "container" || input.spec.target === "attach")
  ) {
    return notice(REMOTE_LEAVE_DAEMON_FIRST);
  }
  // RA1 rows 7/8 (D10): the hop back takes the session away from every client
  // attached to it, and the laptop cannot always see them. A doubt is a refusal.
  if (input.current.kind === "daemon" && input.spec.target === "local") {
    if (input.attachedOthers === null) {
      return notice("can't tell whether another client is attached — staying on the daemon");
    }
    if (input.attachedOthers > 0) {
      return notice(
        "another client is attached — close it, or quit (the session stays on the daemon)",
      );
    }
  }
  // Q2: closing the old daemon would kill this work silently, so it is refused
  // — never killed, and never quietly deferred behind a turn that may run it again.
  if (input.jobs > 0) {
    return notice("can't move: a background job is still running");
  }
  if (input.subagents > 0) {
    return notice("can't move: a background sub-agent is still running");
  }
  // D4: the turn in flight ends, and the messages the daemon already queued run
  // first; the hop takes the first idle nobody is using.
  if (input.running || input.queued > 0) {
    return { kind: "queue" };
  }
  return { kind: "hop" };
}

/** `/move cancel`: abort the hop in flight, or say there is none. Its own union:
 * a cancel is not a hop, and reusing `hopPlan`'s `hop` for it would mislead. */
export type HopCancelPlan =
  | { readonly kind: "cancel" }
  | { readonly kind: "notice"; readonly text: string };

export function hopCancelPlan(input: { readonly hopping: boolean }): HopCancelPlan {
  return input.hopping ? { kind: "cancel" } : { kind: "notice", text: "no move is running" };
}

export type AttachVerdict =
  | { readonly kind: "allowed" }
  /** Our own uid is live there and idle: close it, then seed (D1 step 4(a)). */
  | { readonly kind: "close-own" }
  | { readonly kind: "refuse"; readonly text: string };

/**
 * D1 step 4(a)/D7c: what to do about OUR OWN uid on a target, as its own
 * decision — the outcome the orchestrator needs (close it, refuse, or go on),
 * distinct from D7's "someone else is there". Pure, from one `session/list`
 * read (`OwnUse`).
 */
export type OwnUidVerdict =
  /** Not live there: seed normally. */
  | { readonly kind: "absent" }
  /** Live, idle and nobody attached: close it, then seed (the daemon's open would attach it). */
  | { readonly kind: "close" }
  /**
   * Ours, but in use: a turn is running, it holds jobs, or another client is
   * ATTACHED to it. Never killed — and never closed, which would end it under
   * that client just the same (H6 review fix round 1, finding 2: `attached`
   * alone is a client sitting in an otherwise idle session).
   */
  | { readonly kind: "busy" }
  /** The list is not the whole truth: a doubt is a refusal. */
  | { readonly kind: "unknown" };

export function ownUidVerdict(own: OwnUse | null): OwnUidVerdict {
  if (own === null) {
    return { kind: "unknown" };
  }
  if (own.own === null) {
    return { kind: "absent" };
  }
  return own.own.running ||
    own.own.jobs > 0 ||
    own.own.attached > 0 ||
    // A scheduled wake has no carrier in the laptop log (D9): closing this copy
    // would drop it, so an armed one counts as in use.
    own.own.schedules > 0
    ? { kind: "busy" }
    : { kind: "close" };
}

export interface AttachVerdictInput {
  readonly workload: HopWorkload;
  /** A laptop detached run owns this workload (`detachedRunOf` ≠ null). */
  readonly detachedRun: boolean;
  /**
   * Our OWN uid on the target, from the same `session/list` read that gives
   * `use` (docs/feat/session-hop.md D1 step 4(a), review H1): `null` = not
   * live there. A live copy is NEVER joined — the daemon's `open` would attach
   * it and ignore the seed — so it is closed first when idle AND nobody is
   * attached; a copy another client sits in is someone's (D7, H6 fix round 1).
   */
  readonly own: {
    readonly running: boolean;
    readonly jobs: number;
    readonly attached: number;
    /**
     * Armed scheduled wakes (`OwnUse.own.schedules`, D9): the daemon keeps them,
     * so a copy holding any is in use. Absent reads as none.
     */
    readonly schedules?: number;
  } | null;
  /** `residentUse` after the handshake, BEFORE any open; `null`: not the whole truth. */
  readonly use: ResidentUse | null;
}

/**
 * D7: may this hop JOIN an existing workload? A resident pod daemon is ONE per
 * workload, so a workload with another live client is not ours to share (that
 * client can already answer its pod-side asks). Check (b) reads pod-supplied
 * data, so it is UX, never security — the model key, the approvals and the
 * history all stay laptop-gated (P2, D9). A doubt is a refusal: joining a busy
 * resident is the one mistake this cannot undo.
 *
 * Our OWN uid comes before `others` (review H1): it is not "another session",
 * and attaching it would silently keep the daemon's stale copy instead of the
 * laptop's — so an idle one is closed and the session seeded again.
 */
export function attachVerdict(input: AttachVerdictInput): AttachVerdict {
  const shown = workloadText(input.workload);
  if (input.detachedRun) {
    return { kind: "refuse", text: `${shown} is in use by another session` };
  }
  if (input.use === null) {
    return { kind: "refuse", text: `can't tell whether ${shown} is in use — not joining it` };
  }
  // Our OWN uid comes before `others` (review H1): it is not "another session",
  // and attaching it would silently keep the daemon's stale copy instead of the
  // laptop's — so an idle one is closed and the session seeded again.
  const own = ownUidVerdict(
    input.own === null
      ? { own: null, others: 0 }
      : { own: { ...input.own, schedules: input.own.schedules ?? 0 }, others: 0 },
  );
  if (own.kind === "busy") {
    // A copy nobody runs AND nobody sits in can be closed and reseeded; one that
    // is running, holds jobs, or has a client ATTACHED is someone's live work —
    // refuse, never kill it (D7c/D7). `attached` counts here for the same reason
    // `running` does: closing an idle copy under an attached TUI ends its
    // session just as surely as killing a turn (H6 review fix round 1, finding 2).
    return { kind: "refuse", text: `${shown} still holds an older copy of this session` };
  }
  if (own.kind === "close") {
    return { kind: "close-own" };
  }
  if (input.use.others > 0) {
    return { kind: "refuse", text: `${shown} is in use by another session` };
  }
  return { kind: "allowed" };
}

export type HopDelete =
  | { readonly kind: "keep"; readonly notice?: string }
  | { readonly kind: "delete" };

export interface HopDeleteInput {
  readonly workload: HopWorkload;
  /** `keep` as asked (default true). */
  readonly keep: boolean;
  /** This hop created the workload itself (D5's laptop index entry). */
  readonly createdByHop: boolean;
}

/**
 * D5: what the hop does with the workload it LEAVES. Deletion is explicit
 * (decision 5), never of a user-owned workload (`attach`ed: `keep` is ignored
 * with a notice), and only ever through the verified delete — the caller
 * runs `removeVerifiedKept`, nothing here dials.
 */
export function hopDelete(input: HopDeleteInput): HopDelete {
  if (input.keep) {
    return { kind: "keep" };
  }
  if (!input.createdByHop) {
    return {
      kind: "keep",
      notice: `${untrustedText(input.workload.name)} is not ours: left alone`,
    };
  }
  return { kind: "delete" };
}
