/**
 * docs/feat/session-apps-container-ports.md: a `container_share` ask over the
 * wire — the daemon's options, and what the person's answer sends back. The
 * default approval is the secret link; public only by the explicit choice.
 * Mutation: map an approval to the first `allow_once` of any kind → public by
 * choice is lost.
 */
import { describe, expect, test } from "bun:test";
import { type PermissionRequest, type PermissionResponse, autoApproves } from "@tentacle/core";
import {
  choicesOf,
  responseFor,
  toPermissionRequestUpdate,
} from "../../daemon/src/permission-map.ts";
import { PermissionRouter, toPermissionRequest } from "../src/permission-router.ts";

const shareRequest: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put it on the INTERNET?",
  input: {},
};
const update = toPermissionRequestUpdate("r1", "c1", shareRequest);

const answered = (response: PermissionResponse): string[] => {
  const router = new PermissionRouter();
  router.request("s", update);
  return router
    .answered("s", "r1", response)
    .flatMap((action) => (action.kind === "send" ? [action.optionId] : []));
};

describe("a container_share ask over the wire", () => {
  test("offers the secret link first, public second, never «always»", () => {
    expect(update.options.map((o) => [o.optionId, o.role, o.lasting === true])).toEqual([
      ["share_link", "allow", false],
      ["share_public", "allow", false],
      ["reject_once", "deny", false],
      ["reply", "reply", false],
    ]);
    expect(update.options[1]?.name).toContain("PUBLIC");
    // A legacy auto-answer says `allow_once`: not offered, so it decides nothing.
    expect(update.options.some((o) => o.optionId === "allow_once")).toBe(false);
  });

  test("rebuilds as a container_share request, which auto-accept never answers", () => {
    const request = toPermissionRequest(update);
    expect(request.kind).toBe("container_share");
    expect(autoApproves(request)).toBe(false);
  });

  test("an approval is the secret link unless public was chosen", () => {
    expect(answered({ allowed: true, scope: "once" })).toEqual(["share_link"]);
    // No lasting option is offered: an «always» answer sends nothing (it never
    // silently becomes another approval — generic-ask-wire).
    expect(answered({ allowed: true, scope: "session" })).toEqual([]);
    expect(answered({ allowed: true, optionId: "share_public" })).toEqual(["share_public"]);
    expect(answered({ allowed: true, choice: "public" })).toEqual([]);
    expect(answered({ allowed: false, choice: "public" })).toEqual(["reject_once"]);
  });

  test("the daemon reads each option back; only share_public is public", () => {
    const read = (optionId: string) =>
      responseFor(choicesOf(shareRequest), { outcome: "selected", optionId });
    expect(read("share_link")).toEqual({ allowed: true, scope: "once" });
    expect(read("share_public")).toEqual({ allowed: true, scope: "once", choice: "public" });
    expect(read("reject_once")).toEqual({ allowed: false });
  });

  test("`choice` on any other ask selects nothing: not sent, the ask stays", () => {
    const other = toPermissionRequestUpdate("r2", "c2", {
      tool: "shell",
      level: "ask",
      title: "t",
      input: {},
    });
    const router = new PermissionRouter();
    router.request("s", other);
    const sent = router.answered("s", "r2", { allowed: true, scope: "once", choice: "public" });
    expect(sent.some((a) => a.kind === "send")).toBe(false);
    expect(sent).toContainEqual(expect.objectContaining({ kind: "unoffered" }));
  });
});
