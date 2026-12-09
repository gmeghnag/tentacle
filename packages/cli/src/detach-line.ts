/**
 * docs/feat/tui-detach.md D6 — what a detach leaves on the terminal, printed
 * AFTER Ink unmounted (AGENTS §7: never a raw write while the TUI owns the
 * screen). Pure: the caller supplies the facts it alone has (the session's uid,
 * whether its relay is on, or the workload), so the forms are pinned here and
 * `main.ts` assembles nothing; it renders them with its voice (say.ts).
 */
import { oneLine, workloadText } from "@tentacle/tui";
import { type Message, msg } from "./say.ts";

/**
 * Two `/detach` refusals the CLI alone can word, because they are the run
 * lifecycle's (docs/feat/tui-detach.md D5): a detach must never delete a
 * workload and must never leave a delete net armed behind it.
 */
export const DETACH_REFUSE_RM =
  "started with --rm: /detach would delete the workload — /quit ends it; run without --rm to detach";
export const DETACH_REFUSE_DETACHED_RM =
  "this run was started with --rm — /quit ends it; close the window to leave it to another terminal";

/**
 * What `/detach` may do on a `run`/`attach` TUI (D4/D5): always `leave` (the
 * pod's resident daemon and the workload stay), except on an `--rm` run, where
 * the exit net would delete the workload. `detachedRun` picks the wording: a
 * detached run's TUI owns that net, a plain `run --rm`'s deletes by itself.
 *
 * `keepsTurn: false` is the pod's own fact: its daemon gets the model through
 * this window (`--model-proxy`), so it cancels the hosted turn when its last
 * client leaves — `/detach` must not exit mid-turn there.
 */
export function workloadDetachMode(input: {
  readonly removes: boolean;
  readonly detachedRun: boolean;
}):
  | { readonly mode: "leave"; readonly keepsTurn: false }
  | { readonly mode: "refuse"; readonly text: string } {
  if (!input.removes) {
    return { mode: "leave", keepsTurn: false };
  }
  return {
    mode: "refuse",
    text: input.detachedRun ? DETACH_REFUSE_DETACHED_RM : DETACH_REFUSE_RM,
  };
}

/** What stayed behind, and how to come back. */
export type DetachLineInput =
  | {
      /** The local worker's session now lives in the project's daemon. */
      readonly kind: "daemon";
      /** The session's uid: what `attach` wants, in full (docs/feat/session-verbs.md D1). */
      readonly uid: string;
      /** The daemon dials a relay: a paired phone can follow the session. */
      readonly relay?: boolean;
    }
  | {
      /**
       * A pod/container TUI left: the workload (and its resident daemon) stays.
       * Not "keeps running": nothing runs in there without a window — the pod's
       * daemon takes its model from the window that just left.
       */
      readonly kind: "workload";
      readonly engine: "kubernetes" | "docker" | "podman";
      readonly name: string;
      readonly container?: string;
      readonly namespace?: string;
    };

/**
 * The lines (docs/feat/cli-voice.md D6): what stayed (grey), then the ONE
 * command that brings it back — `tentacle attach <uid|name>`
 * (docs/feat/session-verbs.md: ONE verb for "get into a live session"), never a
 * `/remote-control` or a URL — alone, last. The folder and the daemon's pid are
 * not said: the reader is in that folder and acts through the command.
 */
export function detachedLine(input: DetachLineInput): Message[] {
  if (input.kind === "workload") {
    const shown = workloadText({
      engine: input.engine,
      name: input.name,
      ...(input.container === undefined ? {} : { container: input.container }),
      ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
    });
    // The workload's own name is pod-supplied, so BOTH the label and the one
    // plain word after `attach` go through `oneLine` (AGENTS §7): a name with a
    // newline in it must never break the line into two.
    return [
      msg.info("detach.workload", `Detached · ${shown} stays`),
      msg.command("detach.workload", `tentacle attach ${oneLine(input.name)}`),
    ];
  }
  const relay = input.relay === true ? " · paired phones can follow it" : "";
  return [
    msg.info("detach.daemon", `Detached · the session runs in the daemon${relay}`),
    msg.command("detach.daemon", `tentacle attach ${input.uid}`),
  ];
}
