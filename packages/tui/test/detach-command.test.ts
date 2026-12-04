/**
 * docs/feat/tui-detach.md T4 — the pure half: every row of D1's table, the
 * cancel paths, the usage line, and a refusal text passed through verbatim.
 *
 * Each test names the mutation that must turn it red (AGENTS §9). No runtime, no
 * React: `detachStep` is a table, and this is the table.
 */
import { describe, expect, test } from "bun:test";
import type { HopPlaceView } from "../src/app-types.ts";
import {
  DETACH_CANCELLED_NOTICE,
  DETACH_QUEUED_NOTICE,
  DETACH_SPEC,
  DETACH_TURN_LINK_NOTICE,
  DETACH_UNAVAILABLE_NOTICE,
  DETACH_USAGE,
  type DetachMode,
  detachStep,
  parseDetach,
} from "../src/detach-command.ts";
import { words } from "./support/notice-plain.ts";
import { plain } from "./support/notice-plain.ts";

const LOCAL: HopPlaceView = { kind: "local" };
const DAEMON: HopPlaceView = { kind: "daemon" };
const POD: HopPlaceView = { kind: "workload", engine: "docker", name: "box" };

const HOP: DetachMode = { kind: "hop" };
const LEAVE: DetachMode = { kind: "leave", keepsTurn: true };
/** A pod's own window: leaving cancels the hosted turn (`--model-proxy`). */
const LEAVE_LINK: DetachMode = { kind: "leave", keepsTurn: false };
const REFUSE: DetachMode = { kind: "refuse", text: "started with --rm: nope" };

/** An idle, unqueued TUI: the row every test varies from. */
const idle = {
  hopping: false,
  hopQueued: false,
  running: false,
  queued: 0,
} as const;

function step(
  raw: string,
  over: {
    mode?: DetachMode | undefined;
    place?: HopPlaceView;
    hopping?: boolean;
    hopQueued?: boolean;
    running?: boolean;
    queued?: number;
  } = {},
) {
  return detachStep({
    mode: "mode" in over ? over.mode : HOP,
    parse: parseDetach(raw),
    place: over.place ?? LOCAL,
    hopping: over.hopping ?? idle.hopping,
    hopQueued: over.hopQueued ?? idle.hopQueued,
    running: over.running ?? idle.running,
    queued: over.queued ?? idle.queued,
  });
}

describe("D1 the grammar", () => {
  test("`/detach` is the daemon spec; `cancel` is a cancel; anything else is the usage", () => {
    // Mutation: accepting an extra word (`/detach now`) → the usage row goes red.
    expect(parseDetach("/detach")).toEqual({ kind: "spec", spec: DETACH_SPEC });
    expect(parseDetach("/detach cancel")).toEqual({ kind: "cancel" });
    expect(parseDetach("/detach cancel now")).toEqual({ kind: "error", text: DETACH_USAGE });
    expect(parseDetach("/detach now")).toEqual({ kind: "error", text: DETACH_USAGE });
    expect(parseDetach("/detach CANCEL")).toEqual({ kind: "error", text: DETACH_USAGE });
  });

  test("the spec is `/remote-control`'s daemon arm plus the detach flag", () => {
    // Mutation: `DETACH_SPEC` without `detach: true` → a detach becomes a plain
    // `/remote-control`: relay on, a "remote control on" line, no exit.
    expect(DETACH_SPEC).toEqual({ target: "daemon", keep: true, detach: true });
  });
});

describe("D1 the table, one row per place", () => {
  test("hop mode @ local, idle → the hop (start)", () => {
    // Mutation: `daemonTarget`'s spec swapped for `parseRemoteControl`'s → the
    // spec's `detach` is gone and the hop is a plain remote-control one.
    const result = step("/detach");
    expect(result).toEqual({ kind: "hop", spec: DETACH_SPEC });
  });

  test("hop mode @ local, a turn running → queued with the same spec", () => {
    // Mutation: starting mid-turn → `{kind:"hop"}`, and the turn is cut.
    expect(step("/detach", { running: true })).toEqual({ kind: "queue", spec: DETACH_SPEC });
    // The daemon's own queue counts too (`hopReady`'s second fact).
    expect(step("/detach", { queued: 2 })).toEqual({ kind: "queue", spec: DETACH_SPEC });
  });

  test("hop mode @ daemon → leave (only this client detaches)", () => {
    // Mutation: `hop` for the daemon place → a hop to where it already is.
    expect(step("/detach", { place: DAEMON })).toEqual({ kind: "leave" });
  });

  test("hop mode @ workload → one refusal naming `/move local first`", () => {
    // Mutation: leaving anyway → a laptop-saved session into an unsaved place.
    expect(step("/detach", { place: POD })).toEqual({
      kind: "notice",
      text: "can't detach from docker:box: /move local first",
    });
  });

  test("leave mode (`connect`, a pod without `--rm`), idle → leave", () => {
    // Mutation: routing `leave` through the hop → `connect` would try to hop to
    // the daemon it already talks to.
    expect(step("/detach", { mode: LEAVE, place: POD })).toEqual({ kind: "leave" });
    expect(step("/detach", { mode: LEAVE, place: LOCAL })).toEqual({ kind: "leave" });
  });

  test("leave mode @ a host that cannot keep the turn (a pod): idle leaves, mid-turn refuses", () => {
    // A pod's daemon gets the model through THIS window (`--model-proxy`), so its
    // last client leaving cancels the hosted turn (`hosted.cancel()`). There is
    // no hop to queue: the only honest answer mid-turn is one line.
    // Mutations: (a) `keepsTurn` ignored → the two mid-turn rows become `leave`
    // (and the turn is cut); (b) refusing idle too → the first row goes red;
    // (c) the boundary restated instead of `hopReady` → the `queued` row is lost.
    expect(step("/detach", { mode: LEAVE_LINK, place: POD })).toEqual({ kind: "leave" });
    expect(step("/detach", { mode: LEAVE_LINK, place: POD, running: true })).toEqual({
      kind: "notice",
      text: DETACH_TURN_LINK_NOTICE,
    });
    expect(step("/detach", { mode: LEAVE_LINK, place: POD, queued: 1 })).toEqual({
      kind: "notice",
      text: DETACH_TURN_LINK_NOTICE,
    });
    // A `connect` keeps the turn on the host: it leaves even mid-turn.
    expect(step("/detach", { mode: LEAVE, place: DAEMON, running: true })).toEqual({
      kind: "leave",
    });
  });

  test("refuse mode (`--rm`) → that text, verbatim, at any place", () => {
    // Mutation: dropping the mode's text for our own → the CLI's `--rm`
    // explanation (which knows the run) is lost.
    expect(step("/detach", { mode: REFUSE, place: POD })).toEqual({
      kind: "notice",
      text: "started with --rm: nope",
    });
    expect(step("/detach", { mode: REFUSE, place: LOCAL })).toEqual({
      kind: "notice",
      text: "started with --rm: nope",
    });
  });

  test("absent mode (`--plain`, a host with no feed) → not available here", () => {
    // Mutation: treating absent as `hop` → a one-shot run tries to hop.
    expect(step("/detach", { mode: undefined })).toEqual({
      kind: "notice",
      text: DETACH_UNAVAILABLE_NOTICE,
    });
  });
});

describe("D1/D5 the cancel paths", () => {
  test("a hop in flight is cancelled; one queued is cancelled; nothing → `nothing to cancel`", () => {
    // Mutation: `cancel` falling through to `leave` → `/detach cancel` exits.
    expect(step("/detach cancel", { hopping: true })).toEqual({ kind: "cancel" });
    expect(step("/detach cancel", { hopQueued: true })).toEqual({ kind: "cancel" });
    expect(step("/detach cancel")).toEqual({ kind: "notice", text: "nothing to cancel" });
  });

  test("a cancel is never a detach: leave mode and the daemon place say nothing to cancel", () => {
    // Mutation: `/detach cancel` at the daemon place leaving → cancelling exits.
    expect(step("/detach cancel", { mode: LEAVE, place: POD })).toEqual({
      kind: "notice",
      text: "nothing to cancel",
    });
    expect(step("/detach cancel", { place: DAEMON })).toEqual({
      kind: "notice",
      text: "nothing to cancel",
    });
    expect(step("/detach cancel", { place: POD })).toEqual({
      kind: "notice",
      text: "nothing to cancel",
    });
  });
});

describe("the refusals this command words itself", () => {
  test("a second `/detach` says a detach is already running or queued, never `/move`", () => {
    // Mutation: `detachStepText` deleted → `/detach` says "a move is already…".
    expect(step("/detach", { hopping: true })).toEqual({
      kind: "notice",
      text: "a detach is already running",
    });
    expect(step("/detach", { hopQueued: true })).toEqual({
      kind: "notice",
      text: "a detach is already queued",
    });
  });

  test("the usage line is shown for a bad word, whatever the mode or place", () => {
    // Mutation: `parse.kind === "error"` handled after the mode → a `--rm` run
    // answers the refusal for a line it did not even understand.
    expect(step("/detach bogus", { mode: REFUSE })).toEqual({
      kind: "notice",
      text: DETACH_USAGE,
    });
    expect(step("/detach bogus", { mode: undefined, place: DAEMON })).toEqual({
      kind: "notice",
      text: DETACH_USAGE,
    });
  });

  test("the queued and cancelled lines name THIS command and its cancel", () => {
    // Pinned: the doc's wording (D2/D5), one line each, no `/remote-control`.
    expect(plain(DETACH_QUEUED_NOTICE)).toContain("Detaching after this turn");
    expect(plain(DETACH_QUEUED_NOTICE)).toContain("/detach cancel");
    expect(words(DETACH_CANCELLED_NOTICE)).not.toContain("remote control");
  });
});
