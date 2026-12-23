import { describe, expect, test } from "bun:test";
import { hopMovedNotice, hopPlaceText, hopShownCwd } from "../src/hop-status.ts";
import { words } from "./support/notice-plain.ts";

// docs/fix/session-hop-live.md D2: the hop's lines are markdown (`_…_`), and
// their text may be an engine's — it must render literally.

describe("hopPlaceText (RA1)", () => {
  test("the daemon prints the user-facing word, and the others are unchanged", () => {
    // docs/feat/remote-access.md RA1: `HopPlaceView` gained `daemon`, which has
    // no engine and no workload name to print.
    expect(hopPlaceText({ kind: "daemon" })).toBe("daemon");
    expect(hopPlaceText({ kind: "local" })).toBe("local");
    expect(hopPlaceText({ kind: "workload", engine: "docker", name: "box" })).toBe("docker:box");
  });
});

describe("hopShownCwd (D4)", () => {
  const local = { place: { kind: "local" as const }, daemonInPod: false };
  test("the target's own cwd when it reports one, else the laptop's", () => {
    // Mutation: return `laptop` always → the first row fails.
    expect(hopShownCwd({ ...local, daemonInPod: true, cwd: "/" }, "/home/me/proj")).toBe("/");
    expect(hopShownCwd(local, "/home/me/proj")).toBe("/home/me/proj");
    expect(hopShownCwd(null, "/home/me/proj")).toBe("/home/me/proj");
  });
});

describe("hopMovedNotice", () => {
  test("no note: the moved line, and the mode it is in (OD5: it survives)", () => {
    // docs/feat/session-hop-ux OD5/OD6: the notice states the mode (it is NOT
    // turned off any more) and whether the session continues by itself.
    expect(words(hopMovedNotice("docker:box", false))).toBe(
      "Moved to docker:box · send a message to continue (auto-accept off)",
    );
    expect(words(hopMovedNotice("docker:box", true))).toBe(
      "Moved to docker:box · send a message to continue (auto-accept on)",
    );
    // decision-guard D10: the third state is named, never read as plain on.
    expect(words(hopMovedNotice("docker:box", "guarded"))).toBe(
      "Moved to docker:box · send a message to continue (auto-accept guarded)",
    );
    expect(words(hopMovedNotice("docker:box", "on"))).toContain("(auto-accept on)");
    expect(words(hopMovedNotice("docker:box", "off"))).toContain("(auto-accept off)");
  });

  test("a note rides the same line, escaped", () => {
    expect(words(hopMovedNotice("docker:box", true, "the old session did not close"))).toBe(
      "Moved to docker:box · the old session did not close · send a message to continue (auto-accept on)",
    );
    expect(words(hopMovedNotice("local", false, "kept: tentacle rm my_box"))).toContain("my_box");
  });

  test("a wake says `continuing`, and an auto-accepted move says so (OD4/OD6)", () => {
    expect(words(hopMovedNotice("docker:box", true, undefined, true))).toBe(
      "Moved to docker:box · continuing (auto-accept on)",
    );
    expect(words(hopMovedNotice("docker:box", false, undefined, false, true))).toBe(
      "Moved to docker:box (auto-accepted) · send a message to continue (auto-accept off)",
    );
  });
});
