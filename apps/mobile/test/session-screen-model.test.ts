/**
 * The session screen's Model sheet (docs/feat/model-providers-s2.md D6):
 * Commands → Model opens it on the daemon's answer, a tap sends that row's pick,
 * a landed switch closes it and the header follows; a refusal stays inline; a
 * tap while refused or in flight sends nothing.
 */
import { describe, expect, test } from "bun:test";
import type { ModelPick, SessionActivity, SessionEvent } from "@tentacle/client";
import { PermissionBroker } from "@tentacle/core";
import type { ModelsResult, SessionListResult, SetModelResult } from "@tentacle/protocol";
import { createSessionController } from "../src/session-controller.ts";
import type { InfoPort, InfoSession } from "../src/session-info-controller.ts";
import { type SendableHandle, createSessionScreen } from "../src/session-screen-controller.ts";

const ANSWER: ModelsResult = {
  start: { model: "claude-sonnet-4-5", contextWindow: 200_000, entry: "main" },
  entries: [
    { name: "main", model: "claude-sonnet-4-5", contextWindow: 200_000 },
    { name: "fast", model: "claude-haiku-4-5", contextWindow: 100_000 },
  ],
  active: null,
  groups: [
    {
      provider: "anthropic",
      local: false,
      state: "ok",
      models: [
        { alias: "main", id: "claude-sonnet-4-5", contextWindow: 200_000 },
        { alias: "fast", id: "claude-haiku-4-5", contextWindow: 100_000 },
      ],
    },
    { provider: "home", local: true, state: "ok", models: [{ id: "qwen3:8b" }] },
  ],
};

interface Options {
  readonly models?: (wait: boolean) => Promise<ModelsResult>;
  readonly setModel?: (name: ModelPick) => Promise<SetModelResult>;
  readonly noModels?: boolean;
  readonly announce?: (text: string) => void;
  readonly toastMs?: number;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

async function harness(options: Options = {}) {
  const picks: ModelPick[] = [];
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
    ...(options.noModels === true
      ? {}
      : {
          models: (opts?: { readonly wait?: boolean }) => {
            const wait = opts?.wait === true;
            reads.push(wait);
            return options.models?.(wait) ?? Promise.resolve(ANSWER);
          },
          setModel: (name: ModelPick) => {
            picks.push(name);
            return (
              options.setModel?.(name) ??
              Promise.resolve({ active: "fast", model: "claude-haiku-4-5", contextWindow: 100_000 })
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
    ...(options.announce === undefined ? {} : { announce: options.announce }),
    ...(options.toastMs === undefined ? {} : { toastMs: options.toastMs }),
  });
  await screen.open();
  await settle();
  return { screen, picks, reads, emit: (activity: SessionActivity) => watcher?.(activity) };
}

const rowIndex = (screen: Awaited<ReturnType<typeof harness>>["screen"], title: string): number => {
  const row = screen
    .state()
    .modelSheet?.items.find((item) => item.kind === "row" && item.title === title);
  return row?.kind === "row" ? row.index : -1;
};

/** The row's KEY — what a tap carries (never its position: a late answer shifts it). */
const rowKey = (screen: Awaited<ReturnType<typeof harness>>["screen"], title: string): string => {
  const row = screen
    .state()
    .modelSheet?.items.find((item) => item.kind === "row" && item.title === title);
  return row?.kind === "row" ? row.key : "";
};

describe("the Model row and sheet", () => {
  test("the row carries the model in use; absent on a handle without `models` (P6)", async () => {
    const { screen } = await harness();
    const row = screen.state().commands.find((r) => r.id === "model");
    expect(row?.explain).toBe("In use: claude-sonnet-4-5");
    const bare = await harness({ noModels: true });
    expect(bare.screen.state().commands.some((r) => r.id === "model")).toBe(false);
  });

  test("open: Asking… first, then the cached answer, then the waited one", async () => {
    const { screen, reads } = await harness();
    const opening = screen.openModels();
    expect(screen.state().modelSheet?.asking).toBe(true);
    await opening;
    expect(reads).toEqual([false, true]);
    const view = screen.state().modelSheet;
    expect(view?.asking).toBe(false);
    expect(view?.items.filter((item) => item.kind === "head")).toHaveLength(2);
  });

  test("a tap sends that row's pick; the switch lands, the sheet closes, the header follows", async () => {
    const { screen, picks } = await harness();
    await screen.openModels();
    await screen.chooseModel(rowKey(screen, "fast"));
    expect(picks).toEqual(["fast"]);
    expect(screen.state().modelSheet).toBeNull();
    expect(screen.state().view.headerModel).toBe("claude-haiku-4-5");
    expect(screen.state().commands.find((r) => r.id === "model")?.explain).toBe(
      "In use: claude-haiku-4-5",
    );
  });

  test("a discovered id sends its {provider, id} pair", async () => {
    const { screen, picks } = await harness();
    await screen.openModels();
    await screen.chooseModel(rowKey(screen, "qwen3:8b"));
    expect(picks).toEqual([{ provider: "home", id: "qwen3:8b" }]);
  });

  test("a tap is resolved by the row's KEY: a waited answer that shifts rows sends the row tapped", async () => {
    const answers: ((value: ModelsResult) => void)[] = [];
    const { screen, picks } = await harness({
      models: () =>
        new Promise<ModelsResult>((resolve) => {
          answers.push(resolve);
        }),
    });
    const opening = screen.openModels();
    // The cached answer: `fast` sits at index 1 (after `main`, the start alias).
    answers[0]?.(ANSWER);
    await settle();
    const key = rowKey(screen, "fast");
    const then = rowIndex(screen, "fast");
    expect(then).toBe(1);
    // The waited answer inserts a group ABOVE it (S2-OD2): every later row moves.
    answers[1]?.({
      ...ANSWER,
      groups: [
        {
          provider: "aaa-cloud",
          local: false,
          state: "ok",
          models: [{ id: "new-model" }],
        },
        ...(ANSWER.groups ?? []),
      ],
    });
    await settle();
    expect(rowIndex(screen, "fast")).toBe(then + 1);
    await screen.chooseModel(key);
    expect(picks).toEqual(["fast"]);
    expect(screen.state().modelSheet).toBeNull();
    await opening;
  });

  test("a daemon refusal stays inline: the sheet stays, the header does not move", async () => {
    const { screen } = await harness({
      setModel: () => Promise.reject(new Error("a turn is running")),
    });
    await screen.openModels();
    await screen.chooseModel(rowKey(screen, "fast"));
    const view = screen.state().modelSheet;
    expect(view?.error).toBe("The switch was refused: a turn is running");
    expect(view?.enabled).toBe(true);
    expect(screen.state().view.headerModel).toBe("claude-sonnet-4-5");
  });

  test("a second tap while a pick is in flight sends nothing (no queue)", async () => {
    let land: (value: SetModelResult) => void = () => {};
    const { screen, picks } = await harness({
      setModel: () =>
        new Promise<SetModelResult>((resolve) => {
          land = resolve;
        }),
    });
    await screen.openModels();
    const first = screen.chooseModel(rowKey(screen, "fast"));
    await screen.chooseModel(rowKey(screen, "qwen3:8b"));
    expect(picks).toEqual(["fast"]);
    land({ active: "fast", model: "claude-haiku-4-5", contextWindow: 100_000 });
    await first;
    expect(screen.state().modelSheet).toBeNull();
  });

  test("a read that answers after the sheet closed is dropped", async () => {
    let answer: (value: ModelsResult) => void = () => {};
    const { screen } = await harness({
      models: () =>
        new Promise<ModelsResult>((resolve) => {
          answer = resolve;
        }),
    });
    const opening = screen.openModels();
    screen.closeModels();
    answer(ANSWER);
    await opening;
    expect(screen.state().modelSheet).toBeNull();
  });

  test("a read for an earlier open never fills a reopened sheet", async () => {
    const answers: ((value: ModelsResult) => void)[] = [];
    const { screen } = await harness({
      models: () =>
        new Promise<ModelsResult>((resolve) => {
          answers.push(resolve);
        }),
    });
    const first = screen.openModels();
    screen.closeModels();
    void screen.openModels();
    // The FIRST open's read answers now, while the reopened sheet still asks.
    answers[0]?.(ANSWER);
    void first;
    await settle();
    expect(screen.state().modelSheet?.asking).toBe(true);
  });

  test("a failed read says so inline", async () => {
    const { screen } = await harness({ models: () => Promise.reject(new Error("offline")) });
    await screen.openModels();
    expect(screen.state().modelSheet?.error).toBe("Could not list the models: offline");
  });
});

describe("the composer's model pill (docs/feat/mobile-model-chip.md)", () => {
  test("switchable: the view says the model in use, unlocked; a tap opens the Model sheet", async () => {
    const { screen } = await harness();
    expect(screen.state().view.modelChip).toMatchObject({
      visible: true,
      locked: false,
      name: "claude-sonnet-4-5",
    });
    await screen.tapModelChip();
    expect(screen.state().modelSheet).not.toBeNull();
    expect(screen.state().view.modelToast).toBeNull();
  });

  test("locked (a handle without `models`): dimmed, a tap raises the toast and NEVER a sheet; it is announced", async () => {
    const said: string[] = [];
    const { screen } = await harness({
      noModels: true,
      announce: (t) => said.push(t),
      toastMs: 20,
    });
    expect(screen.state().view.modelChip.locked).toBe(true);
    await screen.tapModelChip();
    expect(screen.state().modelSheet).toBeNull();
    expect(screen.state().view.modelToast).toBe("Model is set by this session");
    expect(said).toEqual(["Model is set by this session"]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(screen.state().view.modelToast).toBeNull();
  });

  test("a repeat tap restarts the one timer; dispose clears it", async () => {
    const { screen } = await harness({ noModels: true, toastMs: 40 });
    await screen.tapModelChip();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await screen.tapModelChip();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.state().view.modelToast).not.toBeNull();
    screen.dispose();
    expect(screen.state().view.modelToast).toBeNull();
  });

  test("the pill follows a landed switch", async () => {
    const { screen } = await harness();
    await screen.openModels();
    await screen.chooseModel(rowKey(screen, "fast"));
    expect(screen.state().view.modelChip.name).toBe("claude-haiku-4-5");
  });
});
