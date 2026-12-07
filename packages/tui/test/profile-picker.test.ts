/** The Profile tab of the «Model | Profile» picker (docs/feat/model-providers-s4.md D6). Pure. */
import { describe, expect, test } from "bun:test";
import type { ProfilesResult } from "@tentacle/protocol";
import type { KeySnapshot } from "../src/keys/snapshot.ts";
import { modelPanel } from "../src/panel.ts";
import { modelKind, withLoaded, withPickerTab } from "../src/panels/model.ts";
import {
  PROFILES_POD,
  PROFILE_TAB_START,
  profileBusy,
  profileByWord,
  profileFailedNotice,
  profilePickerChoice,
  profilePickerView,
  profileRestartNotice,
  profileSwitchedNotice,
  profileTabLoaded,
} from "../src/profile-picker.ts";

const RESULT: ProfilesResult = {
  start: null,
  active: null,
  profiles: [
    { name: null, label: "default", model: "sonnet", restart: [] },
    { name: "local", label: "local", model: "qwen", restart: ["hooks", "mcpServers"] },
    { name: "cheap", label: "cheap", model: "haiku", restart: [] },
  ],
};

const AT = { width: 100, maxBody: 10, current: null };
const snap = (char: string, key: object, running = false) =>
  ({ char, key, running: () => running, compacting: () => false }) as unknown as KeySnapshot;

describe("profile rows (frame PB)", () => {
  test("✓ and the word `current` on the active row; restart named in its row", () => {
    const view = profilePickerView(profileTabLoaded(RESULT), AT.width, AT.maxBody);
    const text = view.rows.map((row) => row.text);
    expect(text[0]).toMatch(/^. ✓ default\s+model sonnet\s+current$/);
    expect(text[1]).toMatch(/^ {4}local\s+model qwen\s+restart to apply: hooks, mcpServers$/);
    expect(text[2]).toMatch(/^ {4}cheap\s+model haiku$/);
    expect(view.rows[0]?.selected).toBe(true);
  });

  test("a provider-name model is `asking…` until known; no profiles → the docs line", () => {
    const asking: ProfilesResult = {
      ...RESULT,
      profiles: [{ name: null, label: "default", modelState: "asking", restart: [] }],
    };
    const view = profilePickerView(profileTabLoaded(asking), AT.width, AT.maxBody);
    expect(view.rows[0]?.text).toContain("model asking…");
    expect(view.rows[1]?.text).toContain("no profiles in config.jsonc — tentacle config docs");
  });

  test("old shape: the migrate line, nothing to choose", () => {
    const state = profileTabLoaded({ start: null, active: null, migrate: true, profiles: [] });
    expect(profilePickerView(state, AT.width, AT.maxBody).rows[0]?.text).toContain(
      "tentacle config migrate",
    );
    expect(profilePickerChoice(state)).toBeUndefined();
  });

  test("the cursor opens on the session's profile", () => {
    expect(profileTabLoaded({ ...RESULT, active: "cheap" }).cursor).toBe(2);
  });
});

describe("/profile <word> (S4-OD1)", () => {
  test("a name, `default` = the base, unknown lists the names", () => {
    expect(profileByWord(RESULT, "local")).toMatchObject({
      kind: "found",
      choice: { name: "local" },
    });
    expect(profileByWord(RESULT, "default")).toMatchObject({
      kind: "found",
      choice: { name: null },
    });
    const unknown = profileByWord(RESULT, "nope");
    expect(unknown.kind).toBe("unknown");
    expect(JSON.stringify(unknown)).toContain("default, local, cheap");
  });

  test("a profile literally named `default` wins over the base row", () => {
    const named: ProfilesResult = {
      ...RESULT,
      profiles: [
        { name: null, label: "no profile", restart: [] },
        { name: "default", label: "default", restart: [] },
      ],
    };
    expect(profileByWord(named, "default")).toMatchObject({ choice: { name: "default" } });
  });
});

describe("notices", () => {
  test("switched, restart, busy, pod, migrate", () => {
    const next = { active: "local", model: "qwen3:8b", contextWindow: 1, restart: ["hooks"] };
    expect(profileSwitchedNotice("local", next).text).toBe("Profile local · model qwen3:8b");
    expect(profileRestartNotice("local", [])).toBeUndefined();
    expect(profileRestartNotice("local", ["mcpServers", "hooks"])?.text).toBe(
      "Restart to apply: mcpServers, hooks",
    );
    expect(JSON.stringify(profileBusy(true, false))).toContain("a turn is running");
    expect(JSON.stringify(profileBusy(false, true))).toContain("a compaction is running");
    expect(profileBusy(false, false)).toBeUndefined();
    expect(profileFailedNotice(new Error(PROFILES_POD)).text).toBe(PROFILES_POD);
    expect(JSON.stringify(profileFailedNotice(new Error(PROFILES_POD)))).toContain(
      "tentacle run --profile <name>",
    );
    expect(
      profileFailedNotice(
        new Error("/profile needs the new config format — run `tentacle config migrate`"),
      ).text,
    ).toBe("/profile needs the new config format");
    expect(JSON.stringify(profileFailedNotice({ code: -32004, message: "x" }))).toContain(
      "a turn is running",
    );
  });
});

describe("the panel: two tabs (S4-OD10)", () => {
  const panel = modelPanel(null, "model", profileTabLoaded(RESULT));

  test("Tab both ways; each tab keeps its own state", () => {
    expect(modelKind.key(panel, snap("\t", { tab: true })).effects).toEqual([
      { kind: "setPickerTab", tab: "profile" },
    ]);
    const onProfile = withPickerTab(panel, "profile");
    expect(onProfile?.kind === "model" ? onProfile.tab : undefined).toBe("profile");
    if (onProfile?.kind !== "model") {
      throw new Error("not the picker");
    }
    const moved = modelKind.apply(onProfile, "down", 80);
    expect(moved.profiles?.cursor).toBe(1);
    expect(moved.state).toBe(panel.state);
    expect(modelKind.key(moved, snap("\t", { tab: true })).effects).toEqual([
      { kind: "setPickerTab", tab: "model" },
    ]);
    const back = withPickerTab(moved, "model");
    expect(back?.kind === "model" ? back.profiles?.cursor : undefined).toBe(1);
  });

  test("the title draws the tabs; a session without profiles has none", () => {
    const view = modelKind.view(withPickerTab(panel, "profile") as typeof panel, AT);
    expect(view.tabs).toEqual({ labels: ["Model", "Profile"], active: 1 });
    expect(view.title).toBe("for this session");
    expect(modelKind.view(modelPanel(null), AT).tabs).toBeUndefined();
    // Without profiles, Tab stays a consumed no-op (S2's reservation).
    expect(modelKind.key(modelPanel(null), snap("\t", { tab: true })).effects).toEqual([]);
  });

  test("on Profile: letters consumed (never the composer's); Enter picks; current closes; busy warns", () => {
    const onProfile = { ...panel, tab: "profile" as const };
    const letter = modelKind.key(onProfile, snap("q", {}));
    expect(letter.verdict).toBe("consumed");
    expect(letter.effects).toEqual([]);
    expect(modelKind.key(onProfile, snap("\r", { return: true })).effects).toEqual([
      { kind: "closePanel" },
    ]);
    const onLocal = { ...onProfile, profiles: { ...profileTabLoaded(RESULT), cursor: 1 } };
    expect(modelKind.key(onLocal, snap("\r", { return: true })).effects).toEqual([
      { kind: "setProfile", name: "local", label: "local" },
    ]);
    const busy = modelKind.key(onLocal, snap("\r", { return: true }, true));
    expect(busy.effects.map((effect) => effect.kind)).toEqual(["pushNotice"]);
  });

  test("a second answer keeps the tab and a moved cursor", () => {
    const open = {
      ...panel,
      tab: "profile" as const,
      profiles: { ...profileTabLoaded(RESULT), cursor: 2 },
    };
    const merged = withLoaded(open, modelPanel(null, "model", profileTabLoaded(RESULT)));
    expect(merged.kind === "model" ? [merged.tab, merged.profiles?.cursor] : []).toEqual([
      "profile",
      2,
    ]);
    const first = withLoaded(
      { ...panel, profiles: PROFILE_TAB_START },
      modelPanel(null, "model", profileTabLoaded({ ...RESULT, active: "cheap" })),
    );
    expect(first.kind === "model" ? first.profiles?.cursor : undefined).toBe(2);
  });
});
