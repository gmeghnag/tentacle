import { info, unavailableHere } from "@tentacle/core";
import type { DetachFeed, HopPlaceView } from "./app-types.ts";
/**
 * `/detach` (docs/feat/tui-detach.md D1): the pure grammar and the ONE decision
 * table of "leave this session working in the background". Nothing is built,
 * dialled or asked here — the hop it asks for is the SAME one `/remote-control`
 * uses (`hop-command.ts`'s parser and `hopStep`, `useHop.ts`'s machine), with
 * ONE extra field (`detach: true`, D2) and no "remote control" wording.
 *
 * The table (D1) is one row per place, because the same command means three
 * different things and only a pure function can be tested row by row:
 *
 * | mode (CLI)                                   | place      | →            |
 * |----------------------------------------------|------------|--------------|
 * | `hop` (the local worker TUI)                 | `local`    | the hop      |
 * | `hop`                                        | `daemon`   | leave        |
 * | `hop`                                        | `workload` | one refusal  |
 * | `leave` (`connect`, `run`/`attach` w/o `--rm`) | —        | leave        |
 * | `leave` + `keepsTurn: false` (a pod), turn running | — | one notice |
 * | `refuse:<text>` (`--rm` runs)                | —          | that text    |
 * | absent (`--plain`, one-shot)                 | —          | not available |
 */
import type { HopParse, HopSpec, HopStep } from "./hop-command.ts";
import { hopReady, hopStep } from "./hop-command.ts";
import { hopPlaceText } from "./hop-status.ts";

/** The one line every wrong `/detach` gets (`/move`'s rule: never a silent ignore). */
export const DETACH_USAGE = "Usage: /detach · /detach cancel";

/**
 * The spec a `/detach` asks for: `/remote-control`'s daemon arm plus D2's flag,
 * which makes the autostarted daemon LOCAL-ONLY and turns the settled hop into
 * an exit instead of a "remote control on" line. `keep: true` is not a choice
 * (there is no workload to leave behind), it is the arm's own field.
 */
export const DETACH_SPEC: HopSpec = { target: "daemon", keep: true, detach: true };

/** `/detach` / `/detach cancel` → the hop it names, or the line to show instead. */
export function parseDetach(raw: string): HopParse {
  // Same split as `parseRemoteControl`: the slash dispatch hands over the whole
  // line, so `tokens[0]` is the command itself and is dropped. Matching is
  // exact and lower-case (`CANCEL` is the usage, never a silent no-op).
  const args = raw
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "")
    .slice(1);
  const [word, ...rest] = args;
  if (word === undefined) {
    return { kind: "spec", spec: DETACH_SPEC };
  }
  if (word === "cancel") {
    return rest.length === 0 ? { kind: "cancel" } : { kind: "error", text: DETACH_USAGE };
  }
  return { kind: "error", text: DETACH_USAGE };
}

/**
 * What this TUI may do with `/detach` at all, decided by its HOST (the CLI knows
 * the run's `--rm`, whether it is a `connect`, a pod or the local worker). The
 * callback lives on the feed, never here: this module is pure (AGENTS §7).
 */
export type DetachMode =
  | { readonly kind: "hop" }
  /**
   * Leaving IS the detach. `keepsTurn` is the host's one extra fact: does a
   * running turn survive without this window? (`connect`: yes — the daemon dials
   * its own model. A pod: no — see `DETACH_TURN_LINK_NOTICE`.)
   */
  | { readonly kind: "leave"; readonly keepsTurn: boolean }
  | { readonly kind: "refuse"; readonly text: string };

/**
 * The host's feed (`DetachFeed`, `app-types.ts`) as the pure mode above: the
 * callback stays with the App, the DECISION stays here.
 */
export function detachModeOf(feed: DetachFeed | undefined): DetachMode | undefined {
  if (feed === undefined) {
    return undefined;
  }
  if (feed.mode === "hop") {
    return { kind: "hop" };
  }
  return feed.mode === "leave"
    ? { kind: "leave", keepsTurn: feed.keepsTurn }
    : { kind: "refuse", text: feed.text };
}

/** What a typed `/detach` does RIGHT NOW. */ export type DetachStep =
  /** Hand the (daemon, detach) spec to the hop's own machine. */
  | { readonly kind: "hop"; readonly spec: HopSpec }
  /** The turn in flight (or its queued messages) first; the detach waits. */
  | { readonly kind: "queue"; readonly spec: HopSpec }
  | { readonly kind: "cancel" }
  /** Leave now: only a detach of this TUI's own link, the session stays. */
  | { readonly kind: "leave" }
  /** One line, and nothing happens. */
  | { readonly kind: "notice"; readonly text: string };

/** The one line a `/detach` typed mid-turn gets (it is not forgotten). */
export const DETACH_QUEUED_NOTICE = info("Detaching after this turn · /detach cancel");

/** `/detach cancel`: nothing moved, the session stays HERE. */
export const DETACH_CANCELLED_NOTICE = info("Detach cancelled · the session stays here");

/** Where `/detach` means nothing at all (a `--plain`/one-shot run, a host with no feed). */
export const DETACH_UNAVAILABLE_NOTICE = unavailableHere("detaching");

/**
 * The line a `/detach` typed mid-turn gets on a host that CANNOT keep the turn
 * (a pod: its daemon gets the model through this window, `--model-proxy`, and
 * cancels the hosted turn when its last client leaves — `daemon/src/
 * connection.ts` `hosted.cancel()`). There is no hop to queue, so the honest
 * answer is one line and NO exit: leaving would cut the turn (D1/Decision 1).
 */
export const DETACH_TURN_LINK_NOTICE =
  "can't detach mid-turn: the model runs through this window, so leaving would cut the turn — /detach once it ends";

/** The refusal a place that cannot be detached from gets (D1 row 3). */
export function detachFromWorkloadText(place: HopPlaceView): string {
  return `can't detach from ${hopPlaceText(place)}: /move local first`;
}

/**
 * The turn-boundary refusals and the usage, worded for THIS command: `hopStep`
 * answers in `/move`'s words (`a move is already running`), so a `/detach` would
 * otherwise name the wrong command. Anything else is passed through unchanged.
 */
export function detachStepText(step: string): string {
  switch (step) {
    case "a move is already running":
      return "a detach is already running";
    case "a move is already queued":
      return "a detach is already queued";
    case "no move is running":
      return "nothing to cancel";
    case "not available here":
      return DETACH_UNAVAILABLE_NOTICE;
    default:
      return step;
  }
}

/**
 * `/detach …` → what to do now (D1's table). `mode` is the host's answer to "may
 * this TUI detach at all, and how"; the turn boundary is `hopStep`'s own rule
 * (`hopReady`), reused rather than restated, so `/detach` and `/remote-control`
 * can never disagree about when a hop may start.
 */
export function detachStep(input: {
  /** Absent: no `/detach` on this runtime (the CLI passed no feed). */
  readonly mode: DetachMode | undefined;
  readonly parse: HopParse;
  readonly place: HopPlaceView;
  readonly hopping: boolean;
  readonly hopQueued: boolean;
  readonly running: boolean;
  readonly queued: number;
}): DetachStep {
  // An unreadable line is the usage whatever the place: never accepted-and-ignored.
  if (input.parse.kind === "error") {
    return { kind: "notice", text: input.parse.text };
  }
  const mode = input.mode;
  if (mode === undefined) {
    return { kind: "notice", text: DETACH_UNAVAILABLE_NOTICE };
  }
  if (mode.kind === "refuse") {
    return { kind: "notice", text: mode.text };
  }
  if (mode.kind === "leave") {
    // `connect` and a pod without `--rm`: leaving IS the detach, so there is
    // never a hop to cancel or to wait for.
    if (input.parse.kind === "cancel") {
      return { kind: "notice", text: "nothing to cancel" };
    }
    // A host that does not keep the turn (a pod) loses it the moment this window
    // goes. Nothing is queued here — the turn is not ours to move — so refuse
    // while it runs, in the same boundary rule the hop uses (`hopReady`).
    if (!mode.keepsTurn && !hopReady(input)) {
      return { kind: "notice", text: DETACH_TURN_LINK_NOTICE };
    }
    return { kind: "leave" };
  }
  // The hop mode: only the local worker has a session to hand over.
  if (input.place.kind === "daemon") {
    if (input.parse.kind === "cancel") {
      return { kind: "notice", text: "nothing to cancel" };
    }
    // Already the daemon's: leaving only detaches this client (RA3 D8).
    return { kind: "leave" };
  }
  if (input.place.kind === "workload") {
    if (input.parse.kind === "cancel") {
      return { kind: "notice", text: "nothing to cancel" };
    }
    return { kind: "notice", text: detachFromWorkloadText(input.place) };
  }
  // `local`: the hop's OWN machine decides the boundary and its refusals.
  const step: HopStep = hopStep({
    parse: input.parse,
    available: true,
    hopping: input.hopping,
    hopQueued: input.hopQueued,
    running: input.running,
    queued: input.queued,
  });
  switch (step.kind) {
    case "start":
      return { kind: "hop", spec: step.spec };
    case "queue":
      return { kind: "queue", spec: step.spec };
    case "cancel":
      return { kind: "cancel" };
    case "notice":
      return { kind: "notice", text: detachStepText(step.text) };
  }
}
