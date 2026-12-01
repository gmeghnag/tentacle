/**
 * docs/feat/tui-detach.md D6 — the ONE line a detach leaves on the terminal,
 * printed AFTER Ink unmounted (AGENTS §7: never a raw write while the TUI owns
 * the screen). Pure: the caller supplies the facts it alone has (the session's
 * uid, the folder, the daemon's pid at that moment, whether its relay is on, or
 * the workload), so the three forms are pinned here and `main.ts` assembles
 * nothing.
 */
import { oneLine, workloadText } from "@tentacle/tui";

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
      /** The project folder, already written `~`-relative by the caller. */
      readonly cwd: string;
      /** The daemon's pid, when a record was found: omitted when it is not known. */
      readonly pid?: number;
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
 * The line. One wording, three facts: WHERE the session is, WHAT it is, and the
 * ONE command that brings it back — `tentacle attach <uid|name>`
 * (docs/feat/session-verbs.md: ONE verb for "get into a live session"), never a
 * `/remote-control` or a URL.
 */
export function detachedLine(input: DetachLineInput): string {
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
    return `detached · ${shown} stays · back: tentacle attach ${oneLine(input.name)}`;
  }
  const pid = input.pid === undefined ? "" : ` (pid ${input.pid})`;
  const relay = input.relay === true ? " · paired phones can follow it" : "";
  return `detached · session ${input.uid} runs in the daemon for ${input.cwd}${pid} · back: tentacle attach ${input.uid}${relay}`;
}
