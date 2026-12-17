/**
 * The phone's answers to a `container_share` ask
 * (docs/feat/session-apps-container-ports.md): the secret link is the accent,
 * PUBLIC is drawn and never the accent, no «always».
 */
import { describe, expect, test } from "bun:test";
import { type PermissionRequest, standardOptions, wireOption } from "@tentacle/core";
import { askLayout } from "../src/ask-options.ts";
import { offeredBy, tapOn } from "./support/ask-view.ts";

const ask: PermissionRequest = {
  kind: "container_share",
  tool: "container_share",
  level: "ask",
  title: "Put it on the INTERNET?",
  input: {},
};

describe("a container_share ask on the phone", () => {
  test("secret link, public, deny: the daemon's words and order, never «always»", () => {
    expect(offeredBy(ask).map((o) => [o.optionId, o.label])).toEqual([
      ["share_link", "Share with a secret link"],
      ["share_public", "Share PUBLICLY: anyone with the address"],
      ["reject_once", "Deny"],
    ]);
  });

  test("each approval answers by its own id", async () => {
    expect(await tapOn(ask, "share_link")).toEqual({
      allowed: true,
      scope: "once",
      optionId: "share_link",
    });
    expect(await tapOn(ask, "share_public")).toEqual({
      allowed: true,
      scope: "once",
      optionId: "share_public",
    });
  });

  test("public is never the accent", () => {
    const layout = askLayout(
      { options: standardOptions(ask, false).map(wireOption), undrawn: 0 },
      { leaseField: false },
    );
    expect(layout.capsules.filter((c) => c.accent).map((c) => c.optionId)).toEqual(["share_link"]);
  });
});
