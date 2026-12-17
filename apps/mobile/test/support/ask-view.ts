/** What the sheet offers for a request, and what a tap on one option sends. */
import type { PermissionRequest, PermissionResponse } from "@tentacle/core";
import { createPermissionSheet } from "../../src/permission-sheet.ts";

export function offeredBy(req: PermissionRequest): { optionId: string; label: string }[] {
  const sheet = createPermissionSheet({ now: () => 0, armMs: 0 });
  void sheet.requester(req, {});
  const state = sheet.view();
  if (state.kind !== "asking") throw new Error("the sheet is not asking");
  return state.options.options.map((o) => ({ optionId: o.optionId, label: o.name }));
}

export async function tapOn(req: PermissionRequest, optionId: string): Promise<PermissionResponse> {
  const sheet = createPermissionSheet({ now: () => 0, armMs: 0 });
  const answer = sheet.requester(req, {});
  if (sheet.answer(optionId) !== "sent") throw new Error(`${optionId} was not sent`);
  return answer;
}
