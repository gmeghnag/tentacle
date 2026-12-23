/**
 * The standard option sets and the raise-time rules (docs/feat/generic-ask-wire.md
 * Design 2). The expected ids / labels / order are today's
 * `daemon/src/permission-map.ts:31-101` table, copied as literals: a set that
 * moved here must not change a word.
 */
import { describe, expect, test } from "bun:test";
import {
  type AskChoice,
  DESKTOP_SESSION_ALLOW_NAME,
  LEASE_MINUTES_FIELD,
  type PermissionRequest,
  askOptions,
  autoApproves,
  fieldDigits,
  parseFieldValue,
  parseLeaseMinutes,
  quickOf,
  standardOptions,
  validateAskChoices,
  wireOption,
} from "../src/index.ts";

test("a field's text is digits, no longer than max's, inside the bounds", () => {
  for (const bad of ["", "0", "241", "1000", "0010", "1.5", "-1", "1e1", "ten"]) {
    expect(parseFieldValue(LEASE_MINUTES_FIELD, bad)).toBeNull();
    expect(parseLeaseMinutes(bad)).toBeNull();
  }
  for (const [text, value] of [
    ["1", 1],
    [" 10 ", 10],
    ["240", 240],
  ] as const) {
    expect(parseFieldValue(LEASE_MINUTES_FIELD, text)).toBe(value);
    expect(parseLeaseMinutes(text)).toBe(value);
  }
  const other = { min: 5, max: 30 };
  expect(parseFieldValue(other, "4")).toBeNull();
  expect(parseFieldValue(other, "5")).toBe(5);
  expect(parseFieldValue(other, "31")).toBeNull();
  expect(parseFieldValue(other, "015")).toBeNull();
  expect(fieldDigits(other)).toBe(2);
});

const base: PermissionRequest = { tool: "shell", level: "ask", title: "Run", input: {} };
const rows = (choices: readonly AskChoice[]) =>
  choices.map((c) => [c.id, c.label, c.role, c.quick === true, c.lasting === true]);
const REPLY = ["reply", "No, let's talk about it", "reply", false, false];
const DENY = ["reject_once", "Deny", "deny", true, false];
const ONCE = ["allow_once", "Allow once", "allow", true, false];

describe("standardOptions: today's six sets, plus the reply option", () => {
  test("default tool ask: once · always (the rule's words) · deny · reply", () => {
    expect(rows(standardOptions(base))).toEqual([
      ONCE,
      ["allow_always", "Allow for the rest of this session", "allow", false, true],
      DENY,
      REPLY,
    ]);
    expect(rows(standardOptions({ ...base, suggestion: { prefix: "git commit" } }))[1]).toEqual([
      "allow_always",
      "Allow `git commit` commands for this session",
      "allow",
      false,
      true,
    ]);
  });

  test("workload_shell: the lasting allow is scoped to the workload, and needs a prefix", () => {
    const req = { ...base, tool: "workload_shell" };
    expect(rows(standardOptions(req))).toEqual([ONCE, DENY, REPLY]);
    expect(rows(standardOptions({ ...req, suggestion: { prefix: "npm run" } }))).toEqual([
      ONCE,
      ["allow_always", "Allow `npm run` commands on this workload", "allow", false, true],
      DENY,
      REPLY,
    ]);
  });

  test("once-only asks: once · deny · reply", () => {
    // browser_action left the list (docs/feat/browser-asks-simplify.md D2: its tools supply
    // their own options).
    for (const kind of ["workflow_approve", "agent_add", "container_preview"] as const) {
      expect(rows(standardOptions({ ...base, kind }))).toEqual([ONCE, DENY, REPLY]);
    }
    expect(rows(standardOptions({ ...base, kind: "app_publish" }))).toEqual([ONCE, DENY, REPLY]);
  });

  test("container_share: secret link (quick) · public · deny · reply", () => {
    const set = standardOptions({ ...base, kind: "container_share" });
    expect(rows(set)).toEqual([
      ["share_link", "Share with a secret link", "allow", true, false],
      ["share_public", "Share PUBLICLY: anyone with the address", "allow", false, false],
      DENY,
      REPLY,
    ]);
    expect(set[1]?.response).toEqual({ allowed: true, scope: "once", choice: "public" });
  });

  test("desktop_action: once · the lease with its field · deny", () => {
    expect(rows(standardOptions({ ...base, kind: "desktop_action" }))).toEqual([ONCE, DENY, REPLY]);
    const grant = standardOptions({ ...base, kind: "desktop_action", desktopLease: true });
    expect(rows(grant)).toEqual([
      ONCE,
      ["desktop_lease", "Allow 10 min", "allow", false, false],
      DENY,
      REPLY,
    ]);
    expect(grant[1]?.field).toEqual(LEASE_MINUTES_FIELD);
    expect(grant[1]?.response).toEqual({ allowed: true, scope: "once", choice: "lease" });
  });

  // fix/desktop-ask-buttons D1: once means once; the session grant is its own
  // LASTING option, so a quick answer can never send it.
  test("desktop_action remembering: once (quick) · for this session (lasting) · deny", () => {
    const req = { ...base, kind: "desktop_action" as const, desktopSession: true as const };
    // Preselected (auto-accept's one question, feat/desktop-whole-pc P4 a) is a mark on the
    // same row: never quick.
    const first = standardOptions({ ...req, desktopSessionFirst: true });
    expect(first.map((o) => [o.id, o.primary, o.quick])).toEqual([
      ["allow_once", undefined, true],
      ["desktop_session", true, undefined],
      ["reject_once", undefined, true],
      ["reply", undefined, undefined],
    ]);
    expect(validateAskChoices(first)).toBeNull();
    // With auto-accept off the window's minutes stand between them (P4 b).
    const both = standardOptions({ ...req, desktopLease: true });
    expect(both.map((o) => o.id)).toEqual([
      "allow_once",
      "desktop_lease",
      "desktop_session",
      "reject_once",
      "reply",
    ]);
    expect(validateAskChoices(both)).toBeNull();
    for (const set of [standardOptions(req), first]) {
      expect(rows(set)).toEqual([
        ONCE,
        ["desktop_session", DESKTOP_SESSION_ALLOW_NAME, "allow", false, true],
        DENY,
        REPLY,
      ]);
      expect(set[0]?.response).toEqual({ allowed: true, scope: "once" });
      expect(set[1]?.response).toEqual({ allowed: true, scope: "session" });
      expect(validateAskChoices(set)).toBeNull();
      expect(quickOf(set.map(wireOption), "allow")?.optionId).toBe("allow_once");
    }
  });

  test("first publish with keep-updated: once · app_sync (lasting) · deny · reply", () => {
    const set = standardOptions({ ...base, kind: "app_publish", appSync: true });
    expect(rows(set)).toEqual([
      ONCE,
      ["app_sync", "Allow & keep updated", "allow", false, true],
      DENY,
      REPLY,
    ]);
    expect(set[1]?.response).toEqual({ allowed: true, scope: "once", choice: "sync" });
  });

  test("responses are the old outcomeToResponse table; no reply when the asker takes none", () => {
    const set = standardOptions(base);
    expect(set.map((c) => c.response)).toEqual([
      { allowed: true, scope: "once" },
      { allowed: true, scope: "session" },
      { allowed: false },
      { allowed: false },
    ]);
    expect(standardOptions(base, false).map((c) => c.id)).toEqual([
      "allow_once",
      "allow_always",
      "reject_once",
    ]);
  });

  test("every standard set passes the raise-time rules", () => {
    for (const req of [
      base,
      { ...base, kind: "container_share" as const },
      { ...base, kind: "desktop_action" as const, desktopLease: true as const },
      { ...base, kind: "app_publish" as const, appSync: true as const },
      { ...base, kind: "browser_action" as const },
    ]) {
      expect(validateAskChoices(standardOptions(req))).toBeNull();
    }
  });

  test("askOptions: a declared set wins over the standard one", () => {
    const declared: AskChoice[] = [
      { id: "no", label: "No", role: "deny", response: { allowed: false } },
    ];
    expect(askOptions({ ...base, options: declared })).toBe(declared);
    expect(askOptions(base).map((c) => c.id)[0]).toBe("allow_once");
  });
});

describe("validateAskChoices: each rule rejects its counter-example", () => {
  const deny: AskChoice = {
    id: "deny",
    role: "deny",
    label: "Don't share",
    quick: true,
    response: { allowed: false },
  };
  const D9: AskChoice[] = [
    deny,
    { id: "talk", role: "reply", label: "No, let's talk", response: { allowed: false } },
    {
      id: "link-risky",
      role: "allow",
      label: "Share anyway…",
      danger: { risk: "privileged", confirm: "Hold" },
      response: { allowed: true, scope: "once" },
    },
  ];
  const allow = (extra: Partial<AskChoice>): AskChoice => ({
    id: "a",
    role: "allow",
    label: "A",
    response: { allowed: true, scope: "once" },
    ...extra,
  });

  test("the parent's D9 set is valid", () => {
    expect(validateAskChoices(D9)).toBeNull();
  });

  const bad: Array<[string, AskChoice[]]> = [
    ["empty id", [deny, allow({ id: "" })]],
    ["duplicate id", [deny, allow({ id: "deny" })]],
    ["unknown role", [deny, allow({ role: "escalate" as AskChoice["role"] })]],
    ["no deny", [allow({})]],
    ["danger + quick", [deny, allow({ quick: true, danger: { risk: "r" } })]],
    ["danger + primary", [deny, allow({ primary: true, danger: { risk: "r" } })]],
    [
      "danger + lasting",
      [
        deny,
        allow({
          lasting: true,
          danger: { risk: "r" },
          response: { allowed: true, scope: "session" },
        }),
      ],
    ],
    ["two quick allows", [deny, allow({ quick: true }), allow({ id: "b", quick: true })]],
    ["two quick denies", [deny, { ...deny, id: "deny2" }]],
    [
      "quick reply",
      [deny, { id: "t", role: "reply", label: "T", quick: true, response: { allowed: false } }],
    ],
    ["quick with a field", [deny, allow({ quick: true, field: LEASE_MINUTES_FIELD })]],
    [
      "quick + lasting (generic-ask-quick OD5)",
      [deny, allow({ quick: true, lasting: true, response: { allowed: true, scope: "session" } })],
    ],
    ["field on a deny", [{ ...deny, field: LEASE_MINUTES_FIELD }]],
    ["lasting without a lasting response", [deny, allow({ lasting: true })]],
    [
      "a session response not marked lasting",
      [deny, allow({ response: { allowed: true, scope: "session" } })],
    ],
    [
      "a sync response not marked lasting",
      [deny, allow({ response: { allowed: true, choice: "sync" } })],
    ],
    [
      "a reply that allows",
      [deny, { id: "t", role: "reply", label: "T", response: { allowed: true } }],
    ],
    ["a deny that allows", [{ ...deny, response: { allowed: true } }]],
    ["an allow that refuses", [deny, allow({ response: { allowed: false } })]],
  ];
  for (const [name, set] of bad) {
    test(`rejects: ${name}`, () => {
      expect(validateAskChoices(set)).not.toBeNull();
    });
  }
});

describe("autoApproves: `human` (generic-ask-quick Design 4)", () => {
  test("an ordinary tool request marked `human` is never auto-accepted", () => {
    expect(autoApproves(base)).toBe(true);
    expect(autoApproves({ ...base, human: true })).toBe(false);
  });
});
