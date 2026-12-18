/**
 * docs/feat/desktop-control.md, slice D0, and docs/feat/desktop-control-d4b.md:
 * a desktop action is allow-once or deny — never a lasting answer (it acts on
 * the machine the person is sitting at) — and a GRANT ask offers a second
 * approval, the 10-minute lease, as its own option id.
 *
 * Mutations, each proven red:
 * - drop `desktop_action` from core's `onceOnlyAsk` → this offers `allow_always`.
 * - drop the `desktopLease` condition → a hard ask also offers `desktop_lease`.
 * - put the lease FIRST → the Live Activity's Approve (the first allow_once-kind
 *   option) would open a lease from a lock screen.
 */
import { describe, expect, test } from "bun:test";
import {
  DESKTOP_ACTION_TOOL,
  DESKTOP_LEASE_OPTION,
  type PermissionRequest,
  quickOf,
} from "@tentacle/core";
import {
  choicesOf,
  liveActivityAskOptions,
  permissionOptions,
  pushAskOptions,
  responseFor,
} from "../src/permission-map.ts";
import { legacyOptionKind } from "./support/legacy-kind.ts";

/** The daemon's lookup for a grant ask's answer (was `outcomeToResponse`). */
const answerOf = (optionId: string) =>
  responseFor(choicesOf(ask(true)), { outcome: "selected", optionId });

const ask = (desktopLease?: true, desktopSession?: true): PermissionRequest => ({
  kind: "desktop_action",
  tool: DESKTOP_ACTION_TOOL,
  level: "ask",
  title: "Type into “Notes — scratch”",
  input: {},
  ...(desktopLease === true ? { desktopLease } : {}),
  ...(desktopSession === true ? { desktopSession } : {}),
});

describe("permissionOptions for desktop_action", () => {
  test("offers no allow_always", () => {
    const kinds = permissionOptions(ask()).flatMap((o) => legacyOptionKind(o) ?? []);
    expect(kinds).toEqual(["allow_once", "reject_once"]);
  });

  // The grant ask's three answers, in the TUI's order (D3): the narrow one is
  // first, so a surface that approves the first allow_once (Live Activity,
  // notification, a quick key) always allows ONE action.
  test("a grant ask offers Deny · Allow once · Allow 10 min", () => {
    const options = permissionOptions(ask(true));
    expect(options.map((o) => o.optionId)).toEqual([
      "allow_once",
      DESKTOP_LEASE_OPTION,
      "reject_once",
      "reply",
    ]);
    expect(options[1]?.name).toBe("Allow 10 min");
    // The lease is turn-bound: the wire kind is `allow_once`, never `allow_always`.
    expect(options.flatMap((o) => legacyOptionKind(o) ?? [])).toEqual([
      "allow_once",
      "allow_once",
      "reject_once",
    ]);
  });

  test("a hard ask offers only the two", () => {
    expect(permissionOptions(ask()).map((o) => o.optionId)).toEqual([
      "allow_once",
      "reject_once",
      "reply",
    ]);
  });

  // fix/desktop-ask-buttons D1: a remembering ask offers three answers, and
  // every quick surface (lock screen, Live Activity) picks the narrow one.
  // Mutation: mark the session option quick → the push approves the app.
  test("a remembering ask offers once · for this session · deny", () => {
    const options = permissionOptions(ask(undefined, true));
    expect(options.map((o) => [o.optionId, o.name])).toEqual([
      ["allow_once", "Allow once"],
      ["desktop_session", "Allow for this session"],
      ["reject_once", "Deny"],
      ["reply", "No, let's talk about it"],
    ]);
    const choices = choicesOf(ask(undefined, true));
    const answer = (optionId: string) => responseFor(choices, { outcome: "selected", optionId });
    expect(answer("desktop_session")).toEqual({ allowed: true, scope: "session" });
    expect(answer("allow_once")).toEqual({ allowed: true, scope: "once" });
    expect(quickOf(pushAskOptions(options), "allow")?.optionId).toBe("allow_once");
    expect(liveActivityAskOptions(options).find((o) => o.role === "allow")?.optionId).toBe(
      "allow_once",
    );
  });
});

describe("the daemon lookup for the desktop answers", () => {
  // Mutation: map it to `allow_always`/`session` → the tool would arm a lasting
  // rule for a turn-bound lease → red.
  test("desktop_lease is an approval with choice:lease, scope once", () => {
    expect(answerOf(DESKTOP_LEASE_OPTION)).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
    });
  });

  test("allow_once is now the NARROW answer: an approval with no choice", () => {
    expect(answerOf("allow_once")).toEqual({
      allowed: true,
      scope: "once",
    });
  });
});
