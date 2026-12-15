import { describe, expect, test } from "bun:test";
import { RELEASE_REFUSED_REASONS, type ReleaseRefusedReason } from "@tentacle/protocol";
import { type ReleaseFacts, releaseRefusal, releaseRefusedText } from "../src/session-release.ts";

// `session/release` eligibility (docs/feat/remote-access-u0c.md design 5, D7):
// pure, one case per reason, and the message each one shows.
// Mutation: drop any branch of `releaseRefusal` → its case goes red.

const idle: ReleaseFacts = {
  running: false,
  queued: false,
  others: 0,
  children: 0,
  jobs: 0,
  schedules: 0,
};

describe("releaseRefusal (D7)", () => {
  test("nothing to lose: a release is allowed", () => {
    expect(releaseRefusal(idle)).toBeNull();
  });

  const cases: Array<[ReleaseRefusedReason, Partial<ReleaseFacts>]> = [
    ["turn", { running: true }],
    ["queued", { queued: true }],
    ["attached", { others: 1 }],
    ["children", { children: 1 }],
    ["jobs", { jobs: 1 }],
  ];
  for (const [reason, patch] of cases) {
    test(`"${reason}" alone refuses with its own reason`, () => {
      expect(releaseRefusal({ ...idle, ...patch })).toBe(reason);
    });
  }

  // docs/feat/hop-carry-schedules.md D5: the wakes MOVE with the session now
  // (they ride the marker), so an armed schedule is no reason to refuse.
  test("an armed schedule no longer refuses — the wakes move with the session", () => {
    expect(releaseRefusal({ ...idle, schedules: 3 })).toBeNull();
  });

  test("every reason has a message, and the order is the list's (a turn wins)", () => {
    for (const reason of RELEASE_REFUSED_REASONS) {
      expect(releaseRefusedText(reason).length).toBeGreaterThan(0);
    }
    // A running turn with queued prompts behind it: the turn is what a person can act on.
    expect(releaseRefusal({ ...idle, running: true, queued: true })).toBe("turn");
    expect(releaseRefusal({ ...idle, others: 1, jobs: 2 })).toBe("attached");
  });
});
