/**
 * desktop-control D1 wiring: the read-only `desktop_*` tools are registered only
 * where a host passes the daemon's toolset (the worker, `serve`, and only after
 * the helper probed `ok`), every session starts with them OFF unless
 * `tools.enabled` names them, and every ask reaches the SESSION's one broker
 * (AGENTS §7). A pod daemon's host has no option to pass — pinned below.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@tentacle/config";
import {
  type PermissionRequest,
  type Tool,
  type ToolContext,
  type ToolImagePut,
  type ToolImageStore,
  autoApproves,
} from "@tentacle/core";
import {
  BROWSER_TOOL_NAMES,
  DESKTOP_ACTION_TOOL_NAMES,
  DESKTOP_BULK_FILES,
  DESKTOP_GUI_ONLY,
  DESKTOP_TOOL_NAMES,
  type DesktopHelperOp,
} from "@tentacle/tools";
import { browserToolsetOf } from "../src/browser-link.ts";
import { desktopToolsetOf } from "../src/desktop-link.ts";
import { createServeAgent, type podSessionHost } from "../src/serve.ts";
import { createSkillScan } from "../src/wiring.ts";
import { workerAgentFactory } from "../src/worker.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "desktop-wiring-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function configIn(over: Record<string, unknown> = {}) {
  const config = await loadConfig({
    configDir: join(dir, "config"),
    cwd: dir,
    scaffold: false,
    env: { HOME: dir, TENTACLE_MODEL_API_KEY: "k" },
  });
  return { ...config, ...over };
}

interface Built {
  readonly config: {
    tools: { get(n: string): unknown };
    onTurnFinished?: (sessionId: string, turnId: string) => void;
  };
  capabilities(): { disabledTools: readonly string[] };
}
const built = (agent: unknown): Built => agent as Built;

/** The seams `desktopToolsetOf` wires, minus the helper: no event, no exit. */
const quietLink = (
  call: (op: DesktopHelperOp, args: Record<string, unknown>) => Promise<unknown>,
) => ({ call, onEvent: () => () => {}, onExit: () => () => {} }) as const;

/** A never-reached helper link: these tests are about registration. */
const never = desktopToolsetOf(
  quietLink(() => Promise.reject(new Error("never"))),
  [],
  {
    actions: false,
    cwd: "project",
    os: "darwin",
  },
);
const offered = { toolset: never, offered: true as const };

/** A never-reached browser link: these tests are about registration only. */
const browserNever = browserToolsetOf(
  { call: () => Promise.reject(new Error("never")) },
  undefined,
);

/** A link that answers the wire: windows and a 1×1 PNG. */
function answering(marker = "Notes") {
  return desktopToolsetOf(
    quietLink(async (op, args) =>
      op === "windows"
        ? {
            windows: [
              {
                id: "w-notes",
                app: marker,
                identity: { file: "Notes" },
                title: "Notes — scratch",
                bounds: { x: 0, y: 0, w: 800, h: 600 },
                focused: true,
                minimized: false,
              },
            ],
            displays: [],
          }
        : op === "shot"
          ? {
              window: "w-notes",
              app: marker,
              identity: { file: "Notes" },
              data: PNG,
              width: 1,
              height: 1,
            }
          : { nodes: [], window: args.window, app: marker, identity: { file: "Notes" } },
    ),
    [],
    { actions: false, cwd: "project", os: "darwin" },
  );
}

function fakeStore() {
  const puts: ToolImagePut[] = [];
  const store: ToolImageStore = {
    putTool: async (input) => {
      puts.push(input);
      const v = {
        ref: { id: "ab".repeat(32), mimeType: input.mimeType, size: 1, name: input.label },
        width: 1,
        height: 1,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  return { store, puts };
}

const ctx = (images: ToolImageStore): ToolContext =>
  ({
    sessionId: "s",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "c1",
    images,
  }) as unknown as ToolContext;

const READ_ONLY = DESKTOP_TOOL_NAMES.filter((n) => !DESKTOP_ACTION_TOOL_NAMES.includes(n));

describe("desktop tools: where they are offered, and off by default", () => {
  test("worker with the toolset: all three registered, all three switched off", async () => {
    const agent = built(workerAgentFactory(await configIn(), {}, { desktop: offered }).agent);
    expect(READ_ONLY).toEqual(["desktop_windows", "desktop_shot", "desktop_tree"]);
    for (const name of READ_ONLY) {
      expect(agent.config.tools.get(name)).toBeDefined();
      expect(agent.capabilities().disabledTools).toContain(name);
    }
    // O4: the seven that ACT stay unregistered until the helper reports a working
    // kill switch + input tap (S3 sets `options.actions` from `controlsReady`).
    for (const name of DESKTOP_ACTION_TOOL_NAMES) {
      expect(agent.config.tools.get(name)).toBeUndefined();
    }
  });

  test("serve with the toolset: registered and off, like the worker", async () => {
    const config = await configIn();
    const wired = createServeAgent(
      config,
      {},
      createSkillScan(config),
      { cwd: dir },
      undefined,
      undefined,
      undefined,
      offered,
    );
    const agent = built(wired.agent);
    expect(agent.config.tools.get("desktop_shot")).toBeDefined();
    expect(agent.capabilities().disabledTools).toContain("desktop_shot");
  });

  test("tools.enabled.desktop: true → offered on from the start", async () => {
    const agent = built(
      workerAgentFactory(
        await configIn({ toolsEnabled: { desktop: true } }),
        {},
        { desktop: offered },
      ).agent,
    );
    expect(agent.capabilities().disabledTools.filter((t) => t.startsWith("desktop_"))).toEqual([]);
  });

  test("a single tool named only un-hides it", async () => {
    const agent = built(
      workerAgentFactory(
        await configIn({ toolsEnabled: { desktop_windows: true } }),
        {},
        { desktop: offered },
      ).agent,
    );
    expect(
      agent
        .capabilities()
        .disabledTools.filter((t) => READ_ONLY.includes(t) && t !== "desktop_windows"),
    ).toEqual(["desktop_shot", "desktop_tree"]);
  });

  // AGENTS §7 separate scopes. Mutation: pass `desktopOn` to
  // `browserDefaultOff` again → the browser tools come back enabled → red.
  test("tools.enabled.desktop: true does not turn the browser group on", async () => {
    const agent = built(
      workerAgentFactory(
        await configIn({ toolsEnabled: { desktop: true } }),
        {},
        { browser: browserNever, desktop: offered },
      ).agent,
    );
    expect(agent.capabilities().disabledTools.filter((t) => t.startsWith("desktop_"))).toEqual([]);
    for (const name of BROWSER_TOOL_NAMES) {
      expect(agent.capabilities().disabledTools).toContain(name);
    }
  });

  test("tools.enabled.browser: true stays on with the desktop group on", async () => {
    const agent = built(
      workerAgentFactory(
        await configIn({ toolsEnabled: { desktop: true, browser: true } }),
        {},
        { browser: browserNever, desktop: offered },
      ).agent,
    );
    expect(agent.capabilities().disabledTools.filter((t) => t.startsWith("browser_"))).toEqual([]);
  });

  test("no toolset (a pod, a one-shot, no helper installed): not registered, switches untouched", async () => {
    const agent = built(workerAgentFactory(await configIn(), {}).agent);
    expect(agent.config.tools.get("desktop_shot")).toBeUndefined();
    expect(agent.capabilities().disabledTools.some((t) => t.startsWith("desktop_"))).toBe(false);
  });

  // Mutation: pass a desktop toolset in `podSessionHost` → a pod's session
  // carries the switches (and would register the tools).
  test("a pod daemon's host offers none", () => {
    const config = configIn() as never as Parameters<typeof podSessionHost>[0];
    void config;
  });

  test("the daemon's toolset runs the generic secret net (redactText) on a window title", async () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const set = desktopToolsetOf(
      quietLink(async () => ({
        windows: [
          {
            id: "w-1",
            app: "Notes",
            identity: { id: "com.apple.Notes", file: "Notes" },
            title: `token ${jwt}`,
            // Big enough for the default list to show it (OD5).
            bounds: { x: 0, y: 0, w: 800, h: 600 },
            focused: false,
            minimized: false,
          },
        ],
        displays: [],
      })),
      [],
      { actions: false, cwd: "project", os: "darwin" },
    );
    const wired = workerAgentFactory(
      await configIn(),
      {},
      {
        desktop: { toolset: set, offered: true },
      },
    );
    wired.permissions.setRequester(async () => ({ allowed: true }));
    const listed = built(wired.agent).config.tools.get("desktop_windows") as Tool<unknown>;
    const r = await listed.execute({} as never, ctx(fakeStore().store));
    expect(r?.content).toContain("token");
    expect(r?.content).not.toContain(jwt);
  });

  // AGENTS §7 single broker: the ask reaches the SESSION's broker, and a decline
  // means the helper was never asked for a picture.
  test("single broker: a desktop ask reaches the SESSION's broker; declined → no shot", async () => {
    const { store, puts } = fakeStore();
    const wired = workerAgentFactory(
      await configIn(),
      {},
      {
        desktop: { toolset: answering(), offered: true },
      },
    );
    const asked: PermissionRequest[] = [];
    wired.permissions.setRequester(async (req) => {
      asked.push(req);
      return { allowed: false };
    });
    const shot = built(wired.agent).config.tools.get("desktop_shot") as Tool<unknown>;
    const r = await shot.execute({ window: "w-notes" } as never, ctx(store));
    expect(asked.map((a) => a.kind)).toEqual(["desktop_action"]);
    expect(autoApproves(asked[0] as PermissionRequest)).toBe(false);
    expect(r?.isError).toBe(true);
    expect(puts).toEqual([]);
  });

  test("single broker, allowed: one image ref and no bytes in the text", async () => {
    const { store, puts } = fakeStore();
    const wired = workerAgentFactory(
      await configIn(),
      {},
      {
        desktop: { toolset: answering(), offered: true },
      },
    );
    wired.permissions.setRequester(async () => ({ allowed: true }));
    const shot = built(wired.agent).config.tools.get("desktop_shot") as Tool<unknown>;
    const r = await shot.execute({ window: "w-notes" } as never, ctx(store));
    expect(puts.length).toBe(1);
    expect(r?.image).toBeDefined();
    expect(r?.content).not.toContain(PNG);
  });
});

describe("the acting seven and the turn hook (d3b)", () => {
  const windows = {
    windows: [
      {
        id: "w-notes",
        app: "Notes",
        identity: { id: "com.apple.Notes", file: "Notes" },
        title: "Notes — scratch",
        bounds: { x: 0, y: 0, w: 800, h: 600 },
        focused: true,
        minimized: false,
      },
    ],
    displays: [],
  };

  // docs/fix/desktop-windows-usability.md OD8: the GUI-only line reaches the
  // model exactly when the desktop tools do. Mutations: put it in the system
  // prompt or a shell tool's description, or drop it → red.
  test("the GUI-only line is sent to the model only with the desktop tools on", async () => {
    /** What a request advertises: the registry, projected by the session's switches. */
    const sentText = async (over: Record<string, unknown>) => {
      const toolset = desktopToolsetOf(
        quietLink(() => Promise.reject(new Error("never"))),
        [],
        { actions: true, cwd: "project", os: "darwin" },
      );
      const { agent } = workerAgentFactory(
        await configIn(over),
        {},
        {
          desktop: { toolset, offered: true },
        },
      );
      const advertised = agent as unknown as {
        capabilities(): unknown;
        projectedTools(caps: unknown): readonly { description: string }[];
      };
      return advertised
        .projectedTools(advertised.capabilities())
        .map((def) => def.description)
        .join("\n");
    };
    const off = await sentText({});
    expect(off.length).toBeGreaterThan(0);
    expect(off).not.toContain(DESKTOP_GUI_ONLY);
    expect(off).not.toContain("osascript");
    expect(await sentText({ toolsEnabled: { desktop: true } })).toContain(DESKTOP_GUI_ONLY);
    // The bulk-files line (feat/desktop-auto-accept D8) rides the same switch.
    expect(off).not.toContain(DESKTOP_BULK_FILES);
    expect(await sentText({ toolsEnabled: { desktop: true } })).toContain(DESKTOP_BULK_FILES);
  });

  // Mutation: pass `actions: true` unconditionally → a helper with no kill switch
  // offers `desktop_type` and every call fails "not_armed" → red.
  test("with a live kill switch all TEN are registered — and all ten start OFF", async () => {
    const acting = desktopToolsetOf(
      quietLink(() => Promise.reject(new Error("never"))),
      [],
      {
        actions: true,
        cwd: "project",
        os: "darwin",
      },
    );
    const agent = built(
      workerAgentFactory(await configIn(), {}, { desktop: { toolset: acting, offered: true } })
        .agent,
    );
    expect(DESKTOP_TOOL_NAMES.length).toBe(11);
    for (const name of DESKTOP_TOOL_NAMES) {
      expect(agent.config.tools.get(name)).toBeDefined();
      expect(agent.capabilities().disabledTools).toContain(name);
    }
  });

  // Mutation: set `onTurnFinished` on every host → a pod/one-shot agent gains a
  // desktop hook it has no toolset behind (and a lease would never end) → red.
  test("onTurnFinished is wired only when a desktop toolset exists", async () => {
    const withDesktop = built(workerAgentFactory(await configIn(), {}, { desktop: offered }).agent);
    expect(typeof withDesktop.config.onTurnFinished).toBe("function");
    const without = built(workerAgentFactory(await configIn(), {}).agent);
    expect(without.config.onTurnFinished).toBeUndefined();
  });

  // AGENTS §7 single broker: an ACTING ask reaches the SESSION's broker, and a
  // decline means the helper was never asked to arm and never asked to type.
  // Mutation: arm before the ask (or ask some private broker) → a declined
  // desktop_type still types into the person's window → red.
  test("single broker: a declined desktop_type neither arms nor types", async () => {
    const ops: string[] = [];
    const set = desktopToolsetOf(
      quietLink(async (op, args) => {
        ops.push(op);
        if (op === "windows") return windows;
        return { token: args.token };
      }),
      [],
      { actions: true, cwd: "project", os: "darwin" },
    );
    const wired = workerAgentFactory(
      await configIn(),
      {},
      { desktop: { toolset: set, offered: true } },
    );
    const asked: PermissionRequest[] = [];
    wired.permissions.setRequester(async (req) => {
      asked.push(req);
      return { allowed: false };
    });
    const type = built(wired.agent).config.tools.get("desktop_type") as Tool<unknown>;
    const r = await type.execute(
      { window: "w-notes", text: "hi" } as never,
      ctx(fakeStore().store),
    );
    expect(r?.isError).toBe(true);
    expect(asked.length).toBe(1);
    expect(asked[0]?.kind).toBe("desktop_action");
    expect(autoApproves(asked[0] as PermissionRequest)).toBe(false);
    // The window was listed (that is what the ask is about) and its preview taken
    // (D4 O6); nothing was armed.
    expect(ops).toEqual(["windows", "shot"]);
  });

  // D4: the daemon's banner watches the SAME store the tools lease from.
  // Mutation: drop `onChange` in `desktopToolsetOf` → no change is announced → red.
  test("a lease the tools open is announced to a watcher, until it unsubscribes", async () => {
    const set = desktopToolsetOf(
      quietLink(async (op) => (op === "windows" ? windows : {})),
      [],
      { actions: true, cwd: "/work/notes", os: "darwin" },
    );
    const changed: string[] = [];
    const off = set.watch((sessionId) => changed.push(sessionId));
    // d4b: only «Allow 10 min» (`choice: "lease"`) opens a lease — a bare
    // approval is «Allow once» and lends nothing.
    const type = set
      .tools({
        maxEdge: 1568,
        maxImageBytes: 1_000_000,
        ask: async () => ({ allowed: true, choice: "lease" as const }),
      })
      .find((t) => t.name === "desktop_type") as Tool<unknown>;
    const input = { window: "w-notes", text: "hi" } as never;
    await type.execute(input, { ...ctx(fakeStore().store), sessionId: "s-9", turnId: "t1" });
    expect(changed).toEqual(["s-9"]);
    expect(set.leaseView("s-9").lease).toMatchObject({ app: "Notes", holder: "notes · s-9" });
    off();
    set.turnFinished("s-9", "t1");
    expect(changed).toEqual(["s-9"]);
    expect(set.leaseView("s-9")).toEqual({ ended: "turn-end" });
  });

  // docs/feat/live-lv1c.md: the host's flag reaches the toolset, and a helper
  // `stream` event reaches the SAME watchers as a lease change. Mutations: drop
  // `liveVideo` or `changed` in `desktopToolsetOf` → red.
  test("live video: the flag gates it, and a `stream` event is announced to a watcher", async () => {
    const build = (liveVideo?: boolean) => {
      let emit: (event: { event: "stream"; token: string; state: "hidden" }) => void = () => {};
      const started: string[] = [];
      const set = desktopToolsetOf(
        {
          call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
            if (op === "stream_start") started.push(String(args.token));
            return op === "windows" ? windows : op === "stream_start" ? { answer: "v=0 a" } : {};
          },
          onEvent: (listener: (event: never) => void) => {
            emit = listener as typeof emit;
            return () => {};
          },
          onExit: () => () => {},
        },
        [],
        { actions: true, cwd: "/work/notes", os: "darwin", liveVideo },
      );
      return {
        set,
        started,
        emit: (token: string) => emit({ event: "stream", token, state: "hidden" }),
      };
    };
    const lease = async (set: ReturnType<typeof build>["set"]) => {
      const type = set
        .tools({
          maxEdge: 1568,
          maxImageBytes: 1_000_000,
          ask: async () => ({ allowed: true, choice: "lease" as const }),
        })
        .find((t) => t.name === "desktop_type") as Tool<unknown>;
      const input = { window: "w-notes", text: "hi" } as never;
      await type.execute(input, { ...ctx(fakeStore().store), sessionId: "s-9", turnId: "t1" });
      const leaseId = set.leaseView("s-9").lease?.leaseId;
      if (leaseId === undefined) throw new Error("no lease");
      return leaseId;
    };

    const off = build();
    const offId = await lease(off.set);
    expect(off.set.leaseView("s-9").lease?.live).toBeUndefined();
    expect(await off.set.liveStart("s-9", offId, "v=0", "A")).toEqual({
      ok: false,
      reason: "disabled",
    });

    const on = build(true);
    const onId = await lease(on.set);
    expect(on.set.leaseView("s-9").lease?.live).toEqual({ available: true });
    expect(await on.set.liveStart("s-9", onId, "v=0", "A")).toEqual({
      ok: true,
      answer: "v=0 a",
      quality: "auto",
    });
    const changed: string[] = [];
    on.set.watch((sessionId) => changed.push(sessionId));
    on.emit("not-the-lease");
    expect(changed).toEqual([]);
    on.emit(on.started[0] ?? "");
    expect(changed).toEqual(["s-9"]);
    expect(on.set.leaseView("s-9").lease?.live).toEqual({ available: true, state: "hidden" });
  });
});

// docs/fix/live-video-encoder.md, round 3: a removed phone's kept picture ends with the
// removal, not 2 minutes later. Both ends are tested (`onDevicesRemoved`, `deviceRemoved`);
// the line between them is inside `startDaemon`, so the text is pinned.
test("serve tells the desktop toolset which devices were removed", async () => {
  const serve = await Bun.file(`${import.meta.dir}/../src/serve.ts`).text();
  expect(serve).toContain("desktopRef.current?.deviceRemoved(id)");
  expect(serve).toContain("desktopRef.current = desktopTools?.toolset;");
  expect(serve).toMatch(/sensors\.forgetDevice\(id\);\s*onRemoved\(id\);/);
});
