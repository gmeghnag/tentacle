/**
 * docs/fix/apps-down-on-exit.md S4: a first publish ask over the wire —
 * «Allow & keep updated» is its own option, sent only by its id; auto-accept
 * never answers either.
 */
import { describe, expect, test } from "bun:test";
import { type PermissionResponse, autoApproves } from "@tentacle/core";
import { toPermissionRequestUpdate } from "../../daemon/src/permission-map.ts";
import { PermissionRouter, toPermissionRequest } from "../src/permission-router.ts";

const ask = {
  kind: "app_publish",
  tool: "app_publish",
  level: "ask",
  title: "Publish?",
  input: {},
} as const;
const first = toPermissionRequestUpdate("r1", "c1", { ...ask, appSync: true });
const later = toPermissionRequestUpdate("r2", "c2", ask);

const answered = (update: typeof first, response: PermissionResponse): string[] => {
  const router = new PermissionRouter();
  router.request("s", update);
  return router
    .answered("s", update.requestId, response)
    .flatMap((action) => (action.kind === "send" ? [action.optionId] : []));
};

describe("a publish ask over the wire", () => {
  test("a publish ask is a person's, and no flag is rebuilt from the option's id", () => {
    expect(toPermissionRequest(first).kind).toBe("app_publish");
    expect(toPermissionRequest(first).appSync).toBeUndefined();
    expect(autoApproves(toPermissionRequest(first), true)).toBe(false);
  });

  test("a plain yes publishes once; only the option's id keeps it updated", () => {
    expect(answered(first, { allowed: true, scope: "once" })).toEqual(["allow_once"]);
    expect(answered(first, { allowed: true, optionId: "app_sync" })).toEqual(["app_sync"]);
    expect(answered(first, { allowed: true, choice: "sync" })).toEqual([]);
    expect(answered(first, { allowed: false, choice: "sync" })).toEqual(["reject_once"]);
  });

  test("on an ask that did not offer it, the id sends nothing", () => {
    expect(answered(later, { allowed: true, optionId: "app_sync" })).toEqual([]);
  });
});
