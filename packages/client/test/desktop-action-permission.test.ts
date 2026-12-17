/**
 * docs/feat/desktop-control.md, slice D0: a `desktop_action` ask is read off the
 * wire tool (like `browser_action`), never auto-accepted and once-only.
 * docs/feat/desktop-control-d4b.md adds its two approvals: the OFFERED option
 * (`desktop_lease`) is the one source of truth for the request's `desktopLease`
 * flag, and a `choice:"lease"` approval becomes that option id — never on an ask
 * that did not offer it.
 *
 * Mutations, each proven red: drop the spread in `toPermissionRequest` → the kind
 * is `tool` and auto-accept answers a keystroke on the person's desktop; drop the
 * offer test → a planted field or another tool decides; drop the `decide`
 * mapping → «Allow 10 min» is sent as `allow_once` and opens no lease.
 */
import { describe, expect, test } from "bun:test";
import {
  DESKTOP_ACTION_TOOL,
  DESKTOP_LEASE_OPTION,
  autoApproves,
  onceOnlyAsk,
} from "@tentacle/core";
import type { PermissionRequestUpdate } from "@tentacle/protocol";
import {
  PermissionRouter,
  type RouterAction,
  toPermissionRequest,
} from "../src/permission-router.ts";

const update = (
  tool: string,
  over: Partial<PermissionRequestUpdate> = {},
): PermissionRequestUpdate => ({
  type: "permission_request",
  requestId: "r1",
  toolCallId: "c1",
  tool,
  title: "Type into “Notes — scratch”",
  options: [
    { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
    { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
  ],
  ...over,
});

/** The grant ask's three options, as the daemon offers them (d4b). */
const GRANT = [
  { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
  {
    optionId: DESKTOP_LEASE_OPTION,
    name: "Allow 10 min",
    role: "allow",
    field: { kind: "minutes", min: 1, max: 240, default: 10, unit: "min" },
  },
  { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
];

/** Actions, compacted to what a test reads (`send S/r1 allow_once`, `unoffered S/r1`). */
const show = (actions: readonly RouterAction[]): string[] =>
  actions.map((a) =>
    a.kind === "send"
      ? `send ${a.sessionId}/${a.requestId} ${a.optionId}`
      : `${a.kind} ${a.sessionId}/${a.requestId}`,
  );

describe("desktop_action on the client", () => {
  test("maps to kind desktop_action, which auto-accept refuses and which is once-only", () => {
    const req = toPermissionRequest(update(DESKTOP_ACTION_TOOL));
    expect(req.kind).toBe("desktop_action");
    expect(autoApproves(req, true)).toBe(false);
    expect(onceOnlyAsk(req)).toBe(true);
  });

  // A pod must never plant a lease, an extension or an auto-answer slack in the
  // ask (AGENTS §7: `toPermissionRequest` rebuilds from an allowlist).
  test("no lease field comes off the wire, even when planted", () => {
    // Mutation: spread the update into the request → the planted fields survive.
    const planted = {
      ...update(DESKTOP_ACTION_TOOL),
      kind: "tool",
      lease: { window: { app: "Notes", id: "w1", title: "Notes" } },
      extend: true,
    } as unknown as PermissionRequestUpdate;
    const req = toPermissionRequest(planted);
    expect(req.kind).toBe("desktop_action");
    expect("lease" in req).toBe(false);
    expect("extend" in req).toBe(false);
  });

  test("an ordinary tool ask is unchanged", () => {
    const req = toPermissionRequest(update("desktop_look"));
    expect(req.kind).toBeUndefined();
    expect(autoApproves(req, true)).toBe(true);
    expect(onceOnlyAsk(req)).toBe(false);
  });
});

describe("the desktop lease offer comes from the OFFERED options (d4b)", () => {
  // Mutation: set the flag from the tool alone → a hard ask (two options) would
  // show «Allow 10 min» and the daemon would refuse the answer → red.
  test("desktopLease iff the desktop tool AND its option is offered", () => {
    expect(toPermissionRequest(update(DESKTOP_ACTION_TOOL, { options: GRANT })).desktopLease).toBe(
      true,
    );
    // The same tool, offered only the two (a hard ask): no third answer.
    expect(toPermissionRequest(update(DESKTOP_ACTION_TOOL)).desktopLease).toBeUndefined();
  });

  // Mutation: read the flag off ANY tool's update → another tool could borrow the
  // desktop lease's wording → red.
  test("another tool offering the id gets no desktopLease", () => {
    const req = toPermissionRequest(update("shell", { options: GRANT }));
    expect(req.kind).toBeUndefined();
    expect(req.desktopLease).toBeUndefined();
  });

  // A daemon cannot talk the client into the third answer for a hard ask: the
  // flag is the offered option's, never a field of its own (allowlist, §7).
  test("a planted desktopLease field does not survive when the option is not offered", () => {
    const planted = { ...update(DESKTOP_ACTION_TOOL), desktopLease: true };
    expect(toPermissionRequest(planted as PermissionRequestUpdate).desktopLease).toBeUndefined();
  });

  // docs/fix/desktop-app-grant-repeat.md D2: the offered NAME is the only source
  // of the session-scope flag (display only: the option id and the answer stay
  // `allow_once`). Mutation: read it off any option or any tool → red.
  test("desktopSession iff the offered allow_once is named for the session", () => {
    const named = GRANT.map((o) =>
      o.optionId === "allow_once" ? { ...o, name: "Allow for this session" } : o,
    );
    const req = toPermissionRequest(update(DESKTOP_ACTION_TOOL, { options: named }));
    expect(req.desktopSession).toBe(true);
    expect(req.desktopLease).toBe(true);
    // The plain wording, or another tool, sets nothing.
    expect(
      toPermissionRequest(update(DESKTOP_ACTION_TOOL, { options: GRANT })).desktopSession,
    ).toBeUndefined();
    expect(toPermissionRequest(update("shell", { options: named })).desktopSession).toBeUndefined();
  });
});

describe("decide: the two desktop approvals", () => {
  // Mutation: drop the mapping → «Allow 10 min» goes out as `allow_once` and the
  // tool opens a one-shot instead of the lease → red.
  test("choice:lease is sent as desktop_lease where it is offered", () => {
    const r = new PermissionRouter();
    r.request("S", update(DESKTOP_ACTION_TOOL, { options: GRANT }));
    expect(show(r.answered("S", "r1", { allowed: true, scope: "once", choice: "lease" }))).toEqual([
      "send S/r1 desktop_lease",
    ]);
  });

  // The narrow answer: no choice (a quick key, a notification, a Live Activity)
  // is «Allow once» — never the lease.
  test("an approval with no choice stays allow_once", () => {
    const r = new PermissionRouter();
    r.request("S", update(DESKTOP_ACTION_TOOL, { options: GRANT }));
    expect(show(r.answered("S", "r1", { allowed: true, scope: "once" }))).toEqual([
      "send S/r1 allow_once",
    ]);
    // A lock-screen approve (`answerById`, `{allowed, once}`, no choice) too.
    const byId = new PermissionRouter();
    byId.request("S", update(DESKTOP_ACTION_TOOL, { options: GRANT }));
    expect(show(byId.answerById("S", "r1", { allowed: true, scope: "once" }))).toEqual([
      "abort S/r1",
      "send S/r1 allow_once",
    ]);
  });

  // Failure mode "hard ask answered lease": the third stop (§7 — the client
  // refuses what was not offered), nothing sent, the ask stays answerable.
  // Mutation: map the choice without the offer check → red.
  test("choice:lease on a hard ask is unoffered, and nothing is sent", () => {
    const r = new PermissionRouter();
    r.request("S", update(DESKTOP_ACTION_TOOL));
    expect(
      show(r.answerById("S", "r1", { allowed: true, scope: "once", choice: "lease" })),
    ).toEqual(["unoffered S/r1"]);
    // Still pending: the two real answers work (`answerById` keeps it held).
    expect(show(r.answerById("S", "r1", { allowed: true, scope: "once" }))).toEqual([
      "abort S/r1",
      "send S/r1 allow_once",
    ]);
  });
});
