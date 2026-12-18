/** The dialog's menu for a laptop-built (or standard) ask, as the App builds it. */
import type { PermissionRequest } from "@tentacle/core";
import { type AskMenu, type PermissionChoice, askMenu, askSourceOf } from "../src/ask-menu.ts";

export function menuFor(req: PermissionRequest, leaseMinutes = "", browserSwitch = false): AskMenu {
  return askMenu(askSourceOf(req), { req, leaseMinutes, browserSwitch });
}

/** A plain menu of these labels (first allow, the rest deny): for render and row-count tests. */
export function menuOf(labels: readonly string[]): AskMenu {
  return {
    rows: labels.map((_label, index) => ({ kind: "choice", index })),
    choices: labels.map((label, i) => ({
      label,
      optionId: `o${i}`,
      response: i === 0 ? { allowed: true, scope: "once" } : { allowed: false },
    })),
    preselect: 0,
    keys: { y: 0, ...(labels.length > 1 ? { n: labels.length - 1 } : {}) },
    answersByText: false,
    nothingDrawable: false,
  };
}

/** The rows without their option ids: what the older per-kind tests assert. */
export function choicesFor(
  req: PermissionRequest,
  leaseMinutes = "",
  browserSwitch = false,
): (Omit<PermissionChoice, "optionId"> & { optionId?: string })[] {
  return menuFor(req, leaseMinutes, browserSwitch).choices.map(({ optionId: _id, ...rest }) => {
    const { optionId: _answerId, ...response } = rest.response;
    return { ...rest, response };
  });
}
