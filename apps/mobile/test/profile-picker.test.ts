/**
 * The Model sheet's Profile segment (docs/feat/model-providers-s4.md D7): the
 * rows (`model … · restart to apply: …`, `✓ in use`), the refusals (turn,
 * offline, ended — nothing sent, no queue), and the controller: the sheet
 * opens on Model, Profile asks the daemon, a tap switches, the sheet closes and
 * the header follows; a refusal stays inline.
 */
import { describe, expect, test } from "bun:test";
import type { SessionActivity, SessionEvent } from "@tentacle/client";
import { PermissionBroker } from "@tentacle/core";
import type {
  ModelsResult,
  ProfilesResult,
  SessionListResult,
  SetProfileResult,
} from "@tentacle/protocol";
import {
  PROFILES_MIGRATE_LINE,
  PROFILES_NONE_LINE,
  PROFILE_SHEET_START,
  profileForKey,
  profileSheetView,
} from "../src/profile-picker.ts";
import { createSessionController } from "../src/session-controller.ts";
import type { InfoPort, InfoSession } from "../src/session-info-controller.ts";
import { type SendableHandle, createSessionScreen } from "../src/session-screen-controller.ts";

const PROFILES: ProfilesResult = {
  start: null,
  active: null,
  profiles: [
    { name: null, label: "default", model: "sonnet", restart: [] },
    { name: "local", label: "local", model: "qwen3:8b", restart: ["hooks", "mcpServers"] },
  ],
};

const MODELS: ModelsResult = {
  start: { model: "claude-sonnet-4-5", contextWindow: 200_000 },
  entries: [],
  active: null,
};

const UP = { link: "up" as const, turnRunning: false, ended: false };

describe("profileSheetView", () => {
  test("rows: name, `model … · restart to apply: …`, ✓ in use on the active one", () => {
    const view = profileSheetView({ state: { ...PROFILE_SHEET_START, result: PROFILES }, ...UP });
    expect(view.rows).toEqual([
      { key: "base", title: "default", subtitle: "model sonnet", inUse: true },
      {
        key: "p:local",
        title: "local",
        subtitle: "model qwen3:8b · restart to apply: hooks, mcpServers",
        inUse: false,
      },
    ]);
    expect(view.enabled).toBe(true);
    expect(view.empty).toBeNull();
  });

  test("a turn, offline, ended: every row refused with the reason; a tap sends nothing", () => {
    for (const facts of [
      { ...UP, turnRunning: true },
      { ...UP, link: "down" as const },
      { ...UP, ended: true },
    ]) {
      const view = profileSheetView({
        state: { ...PROFILE_SHEET_START, result: PROFILES },
        ...facts,
      });
      expect(view.enabled).toBe(false);
      expect(view.refusal).not.toBeNull();
      expect(profileForKey(view, PROFILES, "p:local")).toBeUndefined();
    }
  });

  test("the row in use sends nothing (S4-OD11); another sends its name, null for the base", () => {
    const view = profileSheetView({ state: { ...PROFILE_SHEET_START, result: PROFILES }, ...UP });
    expect(profileForKey(view, PROFILES, "base")).toBeUndefined();
    expect(profileForKey(view, PROFILES, "p:local")).toEqual({ name: "local" });
    const onLocal = { ...PROFILES, active: "local" };
    const view2 = profileSheetView({ state: { ...PROFILE_SHEET_START, result: onLocal }, ...UP });
    expect(profileForKey(view2, onLocal, "base")).toEqual({ name: null });
  });

  test("old config and no profiles: an inline line, nothing to choose", () => {
    const migrate = profileSheetView({
      state: {
        ...PROFILE_SHEET_START,
        result: { start: null, active: null, migrate: true, profiles: [] },
      },
      ...UP,
    });
    expect(migrate.empty).toBe(PROFILES_MIGRATE_LINE);
    expect(migrate.rows).toEqual([]);
    const none = profileSheetView({
      state: {
        ...PROFILE_SHEET_START,
        result: { ...PROFILES, profiles: PROFILES.profiles.slice(0, 1) },
      },
      ...UP,
    });
    expect(none.empty).toBe(PROFILES_NONE_LINE);
  });
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

async function harness(options: {
  readonly setProfile?: (name: string | null) => Promise<SetProfileResult>;
  readonly noProfiles?: boolean;
}) {
  const switches: (string | null)[] = [];
  const reads: boolean[] = [];
  let watcher: ((activity: SessionActivity) => void) | null = null;
  const handle: SendableHandle = {
    open: () => Promise.resolve(),
    detach: () => Promise.resolve(),
    watch: (fn) => {
      watcher = fn;
      return () => {
        watcher = null;
      };
    },
    async *send() {
      yield { type: "turn_end", reason: "end_turn" } as SessionEvent;
    },
    models: () => Promise.resolve(MODELS),
    setModel: () => Promise.resolve({ active: null, model: "m", contextWindow: 1 }),
    ...(options.noProfiles === true
      ? {}
      : {
          profiles: (opts?: { readonly wait?: boolean }) => {
            reads.push(opts?.wait === true);
            return Promise.resolve(PROFILES);
          },
          setProfile: (name: string | null) => {
            switches.push(name);
            return (
              options.setProfile?.(name) ??
              Promise.resolve({
                active: name,
                model: "qwen3:8b",
                contextWindow: 32_000,
                restart: ["hooks"],
              })
            );
          },
        }),
  };
  const session: InfoSession = {
    skills: () => Promise.resolve({ slash: [], skills: [], problems: [], moreProblems: 0 }),
    context: () => Promise.resolve({ used: 0, exact: true }),
  };
  const port: InfoPort = {
    daemon: () => ({ version: "1.4.0", model: "claude-sonnet-4-5", contextWindow: 200_000 }),
    now: () => Date.now(),
    computerName: () => "the-computer",
    title: () => "Alpha",
    phase: () => "open",
    sessionId: "s1",
    mcpStatus: () => Promise.resolve([]),
    sessionList: () => Promise.resolve({ sessions: [] } as SessionListResult),
    session: () => session,
    onLink: () => () => {},
  };
  const screen = createSessionScreen({
    sessionId: "s1",
    archived: false,
    title: "Alpha",
    project: "p",
    controller: createSessionController<SendableHandle>({ newSession: () => handle }),
    broker: new PermissionBroker(undefined, { holdUntilSet: true }),
    now: () => 1,
    info: () => port,
  });
  await screen.open();
  await settle();
  return { screen, switches, reads, emit: (activity: SessionActivity) => watcher?.(activity) };
}

describe("the Profile segment (controller)", () => {
  test("opens on Model; Profile asks the daemon (cached, then waited); a tap switches", async () => {
    const { screen, switches, reads } = await harness({});
    await screen.openModels();
    expect(screen.state().modelSheet?.tab).toBe("model");
    expect(reads).toEqual([]);
    await screen.modelTab("profile");
    expect(reads).toEqual([false, true]);
    const view = screen.state().modelSheet;
    expect(view?.tab).toBe("profile");
    expect(view?.profiles?.rows.map((row) => row.title)).toEqual(["default", "local"]);
    await screen.chooseProfile("p:local");
    expect(switches).toEqual(["local"]);
    expect(screen.state().modelSheet).toBeNull();
    expect(screen.state().view.headerModel).toBe("qwen3:8b");
    // Reopened: on Model again (S4-OD8, the control remembers nothing).
    await screen.openModels();
    expect(screen.state().modelSheet?.tab).toBe("model");
  });

  test("a tap on the profile in use sends nothing", async () => {
    const { screen, switches } = await harness({});
    await screen.openModels();
    await screen.modelTab("profile");
    await screen.chooseProfile("base");
    expect(switches).toEqual([]);
    expect(screen.state().modelSheet).not.toBeNull();
  });

  test("a daemon refusal stays inline; the sheet stays, the header does not move", async () => {
    const { screen } = await harness({
      setProfile: () => Promise.reject(new Error("a turn is in progress")),
    });
    await screen.openModels();
    await screen.modelTab("profile");
    await screen.chooseProfile("p:local");
    expect(screen.state().modelSheet?.profiles?.error).toContain("The switch was refused");
    expect(screen.state().view.headerModel).not.toBe("qwen3:8b");
  });

  test("a handle without profiles: no Profile segment", async () => {
    const { screen } = await harness({ noProfiles: true });
    await screen.openModels();
    expect(screen.state().modelSheet?.profiles).toBeUndefined();
  });
});
