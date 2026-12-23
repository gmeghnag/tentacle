/**
 * docs/feat/decision-guard.md D11 / R3.1: `needsGuard(live, plain)` — the
 * desktop's lend goes to the decision guard iff it exists ONLY because the
 * switch is on. Every self-deciding outcome of the R3.1 table is guarded; a lend
 * that also happens with the switch off (P4 own turn) or an act inside a live
 * lease (rule 7) is not. Pure.
 */
import { describe, expect, test } from "bun:test";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopLease,
  type DesktopWindow,
  decideDesktopAction,
  decideDialogChoice,
  grantLease,
  needsGuard,
  plainContext,
} from "../src/desktop-lease.ts";

const NOTES: DesktopWindow = { app: "Notes", id: "7", title: "List" };
const base: DesktopContext = { sessionId: "s", turnId: "t", now: 1_000, neverCapture: [] };
/** The switch on, the person's turn, the app allowed for the session. */
const lent: DesktopContext = { ...base, auto: true, own: true, grants: { apps: ["Notes"] } };
/** The switch on, a turn somebody else wrote into: lent, never P4. */
const steered: DesktopContext = { ...base, auto: true, grants: { apps: ["Notes"] } };
/** The switch on, `desktop.autoAllowApps`: ordinary apps, screen, clipboard alone. */
const alone: DesktopContext = { ...base, auto: true, own: true, allApps: true, grants: {} };

function guarded(action: DesktopAction, ctx: DesktopContext, lease: DesktopLease | null = null) {
  const live = decideDesktopAction(lease, action, ctx);
  const plain = decideDesktopAction(lease, action, plainContext(ctx));
  return { live: live.verdict, plain: plain.verdict, guard: needsGuard(live, plain) };
}

describe("needsGuard: the R3.1 outcomes that act by themselves only under the switch", () => {
  const ROWS: readonly (readonly [string, DesktopAction, DesktopContext, "run" | "grant"])[] = [
    ["a lent window (implicit lease)", { op: "type", window: NOTES }, steered, "grant"],
    ["a lent one-shot (a hard chord)", { op: "keys", window: NOTES, hard: true }, steered, "run"],
    ["list_windows", { op: "list_windows" }, lent, "run"],
    ["clipboard_write", { op: "clipboard_write" }, lent, "run"],
    ["clipboard_read alone", { op: "clipboard_read" }, alone, "run"],
    ["launch of an app under all-apps", { op: "launch", app: "Notes" }, alone, "run"],
    ["launch of a lent app, steered", { op: "launch", app: "Notes" }, steered, "run"],
    ["display_capture alone", { op: "display_capture" }, alone, "run"],
    ["an ordinary app under all-apps", { op: "mouse", window: NOTES }, alone, "grant"],
  ];
  for (const [label, action, ctx, verdict] of ROWS) {
    test(label, () => {
      // Mutation: `needsGuard` reading only `live` → the P4 rows below go red;
      // reading only `plain` → these go red.
      expect(guarded(action, ctx)).toEqual({ live: verdict, plain: "ask", guard: true });
    });
  }

  test("a destructive dialog button pressed by itself under the switch", () => {
    const choice = {
      dialog: "",
      buttons: 2,
      presses: [{ label: "Delete", id: "", default: false, cancel: false }],
      text: "Delete?",
    };
    const live = decideDialogChoice(choice, lent);
    const plain = decideDialogChoice(choice, plainContext(lent));
    expect([live.verdict, plain.verdict]).toEqual(["run", "ask"]);
    expect(needsGuard(live, plain)).toBe(true);
  });
});

describe("needsGuard: not guarded", () => {
  test("P4: the person's own turn lends an allowed ordinary app with the switch off too", () => {
    expect(guarded({ op: "type", window: NOTES }, lent)).toEqual({
      live: "grant",
      plain: "grant",
      guard: false,
    });
  });

  test("rule 7: an act inside a live lease (the lease was the guarded decision)", () => {
    const action: DesktopAction = { op: "type", window: NOTES };
    const lease = grantLease({ verdict: "grant" }, action, steered);
    expect(lease).not.toBeNull();
    expect(guarded(action, steered, lease)).toEqual({ live: "run", plain: "run", guard: false });
  });

  test("an ask is an ask (the person's), and a refusal stays one", () => {
    expect(needsGuard({ verdict: "ask" }, { verdict: "ask" })).toBe(false);
    expect(needsGuard({ verdict: "refuse" }, { verdict: "refuse" })).toBe(false);
    // The switch off: live and plain are the same decision.
    expect(guarded({ op: "list_windows" }, { ...base, own: true }).guard).toBe(false);
  });

  test("plainContext drops only the switch's own marks", () => {
    expect(plainContext({ ...alone, wholePc: true })).toEqual({
      ...base,
      own: true,
      grants: {},
    });
  });
});
