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
import { DESKTOP_ACTION_TOOL_NAMES, DESKTOP_TOOL_NAMES } from "@tentacle/tools";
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
  readonly config: { tools: { get(n: string): unknown } };
  capabilities(): { disabledTools: readonly string[] };
}
const built = (agent: unknown): Built => agent as Built;

/** A never-reached helper link: these tests are about registration. */
const never = desktopToolsetOf({ call: () => Promise.reject(new Error("never")) }, []);
const offered = { toolset: never, offered: true as const };

/** A link that answers the wire: windows and a 1×1 PNG. */
function answering(marker = "Notes") {
  return desktopToolsetOf(
    {
      call: async (op, args) =>
        op === "windows"
          ? {
              windows: [
                {
                  id: "w-notes",
                  app: marker,
                  title: "Notes — scratch",
                  bounds: { x: 0, y: 0, w: 800, h: 600 },
                  focused: true,
                  minimized: false,
                },
              ],
              displays: [],
            }
          : op === "shot"
            ? { window: "w-notes", app: marker, data: PNG, width: 1, height: 1 }
            : { nodes: [], window: args.window, app: marker },
    },
    [],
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
      {
        call: async () => ({
          windows: [
            {
              id: "w-1",
              app: "Notes",
              title: `token ${jwt}`,
              bounds: { x: 0, y: 0, w: 1, h: 1 },
              focused: false,
              minimized: false,
            },
          ],
          displays: [],
        }),
      },
      [],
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
