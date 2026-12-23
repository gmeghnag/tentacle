import { isUnidentified } from "./desktop-window-view.ts";
/**
 * THE one way to the desktop helper (docs/feat/browser-asks-simplify.md R2-3): every
 * call the desktop toolset makes to its helper passes here, and a new helper op does
 * not compile until {@link OP_CLASS} says what it is. A LOOK (`shot`, `tree`, a live
 * picture's start) and an ACT (`input`, `focus`, `close`) name their window; a `plain`
 * op sees no window and acts on none, and may not be used for one that does.
 *
 * It was the desktop page gate's job too (feat/never-capture-origins); the desktop
 * knows no sites any more (owner, R2-3): no page is asked, a browser window is an
 * app's window like any other. PURE but for the injected `call`.
 */
import {
  type DesktopHelperOp,
  type DesktopWindowInfo,
  DesktopWindowsResult,
} from "./desktop-wire.ts";

/** What each helper op is to the door. */
export const OP_CLASS = {
  windows: "list",
  shot: "look",
  tree: "look",
  stream_start: "look",
  input: "act",
  focus: "act",
  close: "act",
  // These see no window and act on none.
  probe: "plain",
  presence: "plain",
  resolve: "plain",
  arm: "plain",
  disarm: "plain",
  launch: "plain",
  clipboard_read: "plain",
  clipboard_write: "plain",
  stream_stop: "plain",
  pause_show: "plain",
  pause_clear: "plain",
  watch: "plain",
  unwatch: "plain",
  asking: "plain",
} as const satisfies Record<DesktopHelperOp, "list" | "look" | "act" | "plain">;

type OpsOf<C extends string> = {
  [K in DesktopHelperOp]: (typeof OP_CLASS)[K] extends C ? K : never;
}[DesktopHelperOp];
export type DesktopLookOp = OpsOf<"look">;
export type DesktopActOp = OpsOf<"act">;
export type DesktopPlainOp = OpsOf<"plain">;

export const isDesktopActOp = (op: DesktopHelperOp): op is DesktopActOp => OP_CLASS[op] === "act";

export type HelperCall = (
  op: DesktopHelperOp,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

export interface HelperDoor {
  /** The windows on screen. One nobody can identify is refused whole: no title. */
  windows(signal?: AbortSignal): Promise<DesktopWindowInfo[]>;
  /** One look at window `id`. A live picture's window is its token's: the request names none. */
  look(
    op: DesktopLookOp,
    id: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** One act on window `id`. */
  act(
    op: DesktopActOp,
    id: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** An op that sees no window and acts on none. */
  plain(op: DesktopPlainOp, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

export function createHelperDoor(call: HelperCall): HelperDoor {
  return {
    async windows(signal) {
      const parsed = DesktopWindowsResult.safeParse(await call("windows", {}, signal));
      if (!parsed.success) throw new Error("the desktop helper sent a malformed reply");
      return parsed.data.windows.map((info) =>
        isUnidentified(info) ? { ...info, title: "" } : info,
      );
    },
    look(op, id, args, signal) {
      return call(op, op === "stream_start" ? args : { ...args, window: id }, signal);
    },
    act(op, id, args, signal) {
      return call(op, { ...args, window: id }, signal);
    },
    async plain(op, args, signal) {
      if (OP_CLASS[op] !== "plain") throw new Error(`${op} does not pass the door this way`);
      return call(op, args, signal);
    },
  };
}
