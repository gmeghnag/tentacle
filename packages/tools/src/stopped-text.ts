/**
 * What the model and the person read after ⌃⌥⎋, the menu's Stop, or whatever else closed
 * everything (`DesktopLeases.kill`). Pure words, for the desktop's tools and the browser's.
 */
import type { HubOp } from "@tentacle/browser";
import type { DesktopKeysOs } from "@tentacle/core";
import type { DesktopKill } from "./desktop-leases.ts";

/** Why everything closed, in the words the model gets. */
export function killedText(
  by: DesktopKill,
  os: DesktopKeysOs,
  hand: "desktop" | "browser",
): string {
  const end = `Nothing more was done, and every permission to use the ${hand} is over: the next ${hand} action asks the person.`;
  if (by === "helper-exited") return `stopped: the desktop helper stopped. ${end}`;
  if (by === "controls-lost") {
    return `stopped: the system turned off what lets the person stop you by hand. ${end}`;
  }
  const how = by === "stop" ? "Stop" : os === "win32" ? "Ctrl+Alt+End" : "⌃⌥⎋";
  return `stopped: the person pressed ${how} to stop you using the ${hand}. ${end} Do not try again and do not look for another way: tell the person you stopped, and wait for what they say.`;
}

/** What a «yes» opens again in the browser: `read` only looks, `act` is everything. */
export type BrowserScope = "read" | "act";

/**
 * Why the browser asks again, and what a «yes» opens, in the question the person reads.
 * `turnStopped`: they stopped this very turn, so each action of it asks anyway.
 */
export function askedAgainReason(
  by: DesktopKill,
  scope: BrowserScope,
  turnStopped: boolean,
): string {
  const why =
    by === "kill-switch" || by === "stop"
      ? "you stopped everything"
      : "what lets you stop tentacle by hand went away";
  const opens =
    scope === "read"
      ? "a yes opens reading only (tabs, pages, pictures, traffic), and any action asks on its own"
      : `a yes opens the browser again, to read and to act${
          turnStopped ? "; until this turn ends every action still asks" : ""
        }`;
  return `${why}, so the browser asks you again: ${opens}`;
}

/**
 * An op that does something in the browser, named for the model when the stop found it
 * already gone (`undefined`: it only looks). It says nothing of the page.
 */
export function sentOp(op: HubOp): string | undefined {
  switch (op.op) {
    case "open":
      return `the opening of ${URL.canParse(op.url) ? new URL(op.url).host : "a page"}`;
    case "click":
      return op.probe === true ? undefined : `the click on tab ${op.tab}`;
    case "type":
      return op.probe === true ? undefined : `the typing on tab ${op.tab}`;
    case "scroll":
      return `the scroll on tab ${op.tab}`;
    case "close":
      return `the closing of tab ${op.tab}`;
    case "net":
      return op.action === "start" || op.action === "stop"
        ? `the ${op.action} of tab ${op.tab}'s tracing`
        : undefined;
    default:
      return undefined;
  }
}
