/**
 * docs/feat/session-apps-publish.md D3: the daemon offers a publish ask
 * allow-once or deny only. An option not offered is refused and the ask stays
 * pending, so no client can create an «always» rule. Mutation: drop
 * `app_publish` from `onceOnlyAsk` → red.
 */
import { describe, expect, test } from "bun:test";
import { APP_PUBLISH_TOOL, APP_SYNC_OPTION, type PermissionRequest } from "@tentacle/core";
import {
  choicesOf,
  permissionOptions,
  responseFor,
  toPermissionRequestUpdate,
} from "../src/permission-map.ts";
import { legacyOptionKind } from "./support/legacy-kind.ts";

const publish: PermissionRequest = {
  kind: "app_publish",
  tool: APP_PUBLISH_TOOL,
  level: "ask",
  title: 'Publish "Demo" as a public web page?',
  input: {},
};
const kinds = (options: ReturnType<typeof permissionOptions>) =>
  options.flatMap((o) => legacyOptionKind(o) ?? []);

describe("permission options of a publish ask", () => {
  test("allow once or deny, nothing else — a suggestion adds no «always»", () => {
    expect(kinds(permissionOptions(publish))).toEqual(["allow_once", "reject_once"]);
    expect(kinds(permissionOptions({ ...publish, suggestion: { prefix: "x" } }))).toEqual([
      "allow_once",
      "reject_once",
    ]);
  });

  test("a CREATE ask adds «Allow & keep updated», after the one-shot allow", () => {
    const req = { ...publish, appSync: true as const };
    const options = permissionOptions(req);
    expect(options.map((o) => [o.optionId, o.name, o.role, o.lasting === true])).toEqual([
      ["allow_once", "Allow once", "allow", false],
      [APP_SYNC_OPTION, "Allow & keep updated", "allow", true],
      ["reject_once", "Deny", "deny", false],
      ["reply", "No, let's talk about it", "reply", false],
    ]);
    // A lock screen's Approve is the quick allow: the one-shot.
    expect(options.find((o) => o.role === "allow" && o.quick)?.optionId).toBe("allow_once");
    const pick = (optionId: string) =>
      responseFor(choicesOf(req), { outcome: "selected", optionId });
    expect(pick(APP_SYNC_OPTION)).toEqual({ allowed: true, scope: "once", choice: "sync" });
    expect(pick("allow_once")).toEqual({ allowed: true, scope: "once" });
  });

  test("the wire ask carries the tool name the client rebuilds the kind from", () => {
    const update = toPermissionRequestUpdate("r1", "c1", publish);
    expect(update.tool).toBe("app_publish");
    expect(kinds(update.options)).toEqual(["allow_once", "reject_once"]);
  });
});
