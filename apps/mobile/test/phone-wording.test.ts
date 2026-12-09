import { describe, expect, test } from "bun:test";
import { OFFLINE, cant, couldnt, joinFacts } from "../src/phone-wording";
import { OFFLINE_REASON } from "../src/project-new-session";
import { EDIT_OFFLINE } from "../src/workflow-edit-controller";
import { LANDING_OFFLINE } from "../src/workflow-landing";
import { SESSION_ENDED } from "../src/workflow-run-controller";

describe("phone-wording", () => {
  test("OFFLINE is the one string", () => {
    expect(OFFLINE).toBe("Offline · reconnecting…");
  });
  test("couldnt / cant", () => {
    expect(couldnt("switch", "no")).toBe("Couldn't switch · no");
    expect(couldnt("switch")).toBe("Couldn't switch");
    expect(couldnt("switch", "  ")).toBe("Couldn't switch");
    expect(couldnt("switch", "no.")).toBe("Couldn't switch · no");
    expect(cant("turn tools off", "update it")).toBe("Can't turn tools off · update it");
  });
  test("joinFacts skips empties", () => {
    expect(joinFacts("a", "", "b.", " ")).toBe("a · b");
  });
});

describe("one voice", () => {
  test("every offline constant is OFFLINE (the draft one adds its fact)", () => {
    expect(LANDING_OFFLINE).toBe(OFFLINE);
    expect(OFFLINE_REASON).toBe(OFFLINE);
    expect(EDIT_OFFLINE).toBe("Offline · your draft stays on this phone");
  });
  test("rule guard: no dash, no trailing stop, no «Could not»", () => {
    for (const s of [OFFLINE, LANDING_OFFLINE, OFFLINE_REASON, EDIT_OFFLINE, SESSION_ENDED]) {
      expect(s).not.toContain("—");
      expect(s.endsWith(".")).toBe(false);
      expect(s).not.toContain("Could not");
    }
  });
});
