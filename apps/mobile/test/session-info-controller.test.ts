import { describe, expect, test } from "bun:test";
/**
 * The Session info controller (docs/feat/mobile-session-info.md): the four pulls
 * started in PARALLEL, each settling its own section, a generation counter that
 * drops a stale answer, and the link's `up` re-running one refresh.
 *
 * The failure modes here are the plan's F1–F5: they are asserted with deferred
 * promises (never a clock), because "the slow pull did not delay the fast one" is
 * a claim about ORDER, not about time.
 */
import type { AutoAcceptMode } from "@tentacle/core";
import { DomainErrorCode, JsonRpcErrorCode } from "@tentacle/protocol";
import type {
  McpServerStatus,
  ScheduleDeleteResult,
  ScheduleRow,
  SessionContextResult,
  SessionSkillsResult,
  SkillListEntry,
} from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import {
  type InfoPort,
  type InfoSchedules,
  type SessionInfoState,
  createSessionInfo,
  guardrailRow,
} from "../src/session-info-controller.ts";
import { mcpSection, skillsSection } from "../src/session-info.ts";
import { toolsSummary } from "../src/tools-view.ts";

const emptySkills: SessionSkillsResult = { slash: [], skills: [], problems: [], moreProblems: 0 };

/** The one clock every test in this file hands the controller (17 Nov 2026, 12:00 local). */
const NOW = new Date(2026, 10, 17, 12, 0, 0).getTime();

/** A promise plus its settlers: the only way to assert an ORDER deterministically. */
function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  // An unhandled rejection would fail the whole file; every test settles what it makes.
  return { promise, resolve, reject };
}

/** Let every already-resolved promise's `then` run. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
};

interface Port extends InfoPort {
  readonly calls: {
    readonly mcp: number;
    readonly skills: number;
    readonly context: number;
    readonly list: number;
  };
}

function port(over: Partial<InfoPort> = {}): {
  readonly port: InfoPort;
  readonly calls: { mcp: number; skills: number; context: number; list: number };
} {
  const calls = { mcp: 0, skills: 0, context: 0, list: 0 };
  const base: InfoPort = {
    daemon: () => ({ version: "1.4.0", model: "claude-sonnet-4-5", contextWindow: 200_000 }),
    now: () => NOW,
    computerName: () => "MacBook Pro",
    title: () => "Fix the flaky test",
    phase: () => "open",
    sessionId: "s-1",
    mcpStatus: () => {
      calls.mcp += 1;
      return Promise.resolve([] satisfies readonly McpServerStatus[]);
    },
    sessionList: () => {
      calls.list += 1;
      return Promise.resolve({
        sessions: [
          {
            sessionId: "s-1",
            title: "Fix the flaky test",
            cwd: "/srv/app",
            createdAt: 0,
            updatedAt: 0,
            running: false,
            attached: 1,
            archived: false,
            jobs: 0,
          },
        ],
      });
    },
    session: () => ({
      skills: () => {
        calls.skills += 1;
        return Promise.resolve(emptySkills);
      },
      context: () => {
        calls.context += 1;
        return Promise.resolve({ used: 84_000, exact: true } satisfies SessionContextResult);
      },
      autoAccept: undefined,
    }),
    ...over,
  };
  return { port: base, calls };
}

const view = (state: SessionInfoState) => state.view;

/** MCP/skills live in the Tools sheet now: read them through its shared section builders. */
const toolSection = (state: SessionInfoState, id: "mcp" | "skills") =>
  id === "mcp" ? mcpSection(state.tools) : skillsSection(state.tools);

describe("the four pulls run in PARALLEL (F3: a slow MCP never delays Skills)", () => {
  test("a deferred MCP leaves the other three sections ready", async () => {
    const mcp = deferred<readonly McpServerStatus[]>();
    const { port: p } = port({ mcpStatus: () => mcp.promise });
    const info = createSessionInfo(p);
    const opened = info.open();
    await settle();
    // Nothing awaited the MCP pull: the others have already landed.
    const sections = view(info.state()).sections;
    expect(toolSection(info.state(), "mcp").phase).toBe("loading");
    expect(sections.find((s) => s.id === "model")?.phase).toBe("ready");
    expect(sections.find((s) => s.id === "session")?.phase).toBe("ready");
    expect(toolSection(info.state(), "skills").phase).toBe("empty");
    mcp.resolve([]);
    await opened;
    expect(toolSection(info.state(), "mcp")?.phase).toBe("empty");
  });
});

describe("errors are classified per section (F2)", () => {
  test("MethodNotFound on one pull is `unsupported` there and nowhere else", async () => {
    const { port: p } = port({
      mcpStatus: () =>
        Promise.reject(new RpcError(JsonRpcErrorCode.MethodNotFound, "no such method")),
    });
    const info = createSessionInfo(p);
    await info.open();
    const sections = view(info.state()).sections;
    expect(toolSection(info.state(), "mcp").phase).toBe("unsupported");
    expect(sections.find((s) => s.id === "model")?.phase).toBe("ready");
    expect(sections.find((s) => s.id === "session")?.phase).toBe("ready");
  });

  test("anything else is `error`, which offers a retry", async () => {
    const { port: p } = port({ mcpStatus: () => Promise.reject(new Error("boom")) });
    const info = createSessionInfo(p);
    await info.open();
    const mcp = toolSection(info.state(), "mcp");
    expect(mcp?.phase).toBe("error");
    expect(mcp?.retry).toBe(true);
  });
});

describe("the link (F1)", () => {
  test("a pull refused because the link is down is `offline`, and `up` refreshes once", async () => {
    let down = true;
    const listeners: ((status: "up" | "down") => void)[] = [];
    let mcpCalls = 0;
    const { port: p } = port({
      mcpStatus: () => {
        mcpCalls += 1;
        return down
          ? Promise.reject(new Error("not connected to the daemon"))
          : Promise.resolve([] satisfies readonly McpServerStatus[]);
      },
      onLink: (listener) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
    });
    const info = createSessionInfo(p);
    await info.open();
    expect(info.state().link).toBe("down");
    expect(view(info.state()).banner?.kind).toBe("offline");
    expect(toolSection(info.state(), "mcp")?.phase).toBe("offline");
    down = false;
    const before = mcpCalls;
    for (const listener of listeners) {
      listener("up");
    }
    await settle();
    // ONE refresh, not one per section and not none.
    expect(mcpCalls).toBe(before + 1);
    expect(info.state().link).toBe("up");
    expect(toolSection(info.state(), "mcp")?.phase).toBe("empty");
  });

  test("a link that is down when the sheet opens still shows the cached facts, dimmed", async () => {
    let down = false;
    const listeners: ((status: "up" | "down") => void)[] = [];
    const { port: p } = port({
      mcpStatus: () =>
        down
          ? Promise.reject(new Error("not connected to the daemon"))
          : Promise.resolve([{ name: "ghost", state: "connected", tools: ["a"], moreTools: 0 }]),
      onLink: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
    });
    const info = createSessionInfo(p);
    await info.open();
    down = true;
    for (const listener of listeners) {
      listener("down");
    }
    const mcp = toolSection(info.state(), "mcp");
    expect(mcp?.phase).toBe("ready");
    expect(mcp?.dim).toBe(true);
    expect(view(info.state()).banner?.kind).toBe("offline");
  });
});

describe("a not-attached session is never asked (F4)", () => {
  test("`skills`/`context` are not called at all, and their sections say why", async () => {
    const { port: p, calls } = port({ phase: () => "failed" });
    const info = createSessionInfo(p);
    await info.open();
    expect(calls.skills).toBe(0);
    expect(calls.context).toBe(0);
    const sections = view(info.state()).sections;
    expect(toolSection(info.state(), "skills").phase).toBe("not-open");
    // The model/MCP/session facts still arrive: only the session's own are skipped.
    expect(calls.mcp).toBe(1);
    expect(sections.find((s) => s.id === "session")?.phase).toBe("ready");
  });

  test("a `phase` that turns `open` later is followed by the next refresh", async () => {
    let phase: "opening" | "open" | "failed" = "opening";
    const { port: p, calls } = port({ phase: () => phase });
    const info = createSessionInfo(p);
    await info.open();
    expect(calls.skills).toBe(0);
    phase = "open";
    await info.refresh();
    expect(calls.skills).toBe(1);
    expect(toolSection(info.state(), "skills")?.phase).toBe("empty");
  });
});

describe("a stale answer never paints over a newer one (F5)", () => {
  test("the first open's MCP result, resolving after a second open, is dropped", async () => {
    const first = deferred<readonly McpServerStatus[]>();
    const second = deferred<readonly McpServerStatus[]>();
    const queue = [first, second];
    let index = 0;
    const { port: p } = port({
      mcpStatus: () => {
        const next = queue[index] ?? second;
        index += 1;
        return next.promise;
      },
    });
    const info = createSessionInfo(p);
    const opened = info.open();
    await settle();
    info.close();
    const reopened = info.open();
    await settle();
    // The NEWER answer lands first...
    second.resolve([{ name: "new", state: "connected", tools: [], moreTools: 0 }]);
    await reopened;
    // ...then the old one arrives late and must not replace it.
    first.resolve([{ name: "old", state: "connected", tools: [], moreTools: 0 }]);
    await opened;
    const titles = toolSection(info.state(), "mcp").rows.map((row) => row.title);
    expect(titles).toEqual(["new"]);
  });

  test("a result arriving after close() is dropped (the sheet is gone)", async () => {
    const mcp = deferred<readonly McpServerStatus[]>();
    const { port: p } = port({ mcpStatus: () => mcp.promise });
    const info = createSessionInfo(p);
    const opened = info.open();
    await settle();
    info.close();
    mcp.resolve([]);
    await opened;
    // Nothing was painted after the close: the sheet is not on screen.
    expect(toolSection(info.state(), "mcp")?.phase).toBe("loading");
  });
});

describe("the session list entry (F8)", () => {
  test("the session is found by id, not assumed to be the first row", async () => {
    const { port: p } = port({
      sessionList: () =>
        Promise.resolve({
          sessions: [
            {
              sessionId: "other",
              title: "another",
              cwd: "/srv/other",
              createdAt: 0,
              updatedAt: 0,
              running: true,
              attached: 9,
              archived: false,
            },
            {
              sessionId: "s-1",
              title: "Fix the flaky test",
              cwd: "/srv/app",
              createdAt: 0,
              updatedAt: 0,
              running: false,
              attached: 2,
              archived: false,
              jobs: 1,
            },
          ],
        }),
    });
    const info = createSessionInfo(p);
    await info.open();
    const rows = view(info.state()).sections.find((s) => s.id === "session")?.rows ?? [];
    expect(rows.find((row) => row.title === "Project")?.value).toBe("/srv/app");
    expect(rows.find((row) => row.title === "Devices")?.value).toBe("This phone + 1 other");
    expect(rows.find((row) => row.title === "Background")?.value).toBe("1 job running");
  });

  test("a session not on the page is `empty`, never a fabricated zero (F8)", async () => {
    const { port: p } = port({ sessionList: () => Promise.resolve({ sessions: [] }) });
    const info = createSessionInfo(p);
    await info.open();
    expect(view(info.state()).sections.find((s) => s.id === "session")?.phase).toBe("empty");
  });
});

describe("auto-accept (Owner Q3, F11)", () => {
  test("the switch exists only when the handle offers a link", async () => {
    const absent = createSessionInfo(port().port);
    await absent.open();
    expect(view(absent.state()).autoAccept).toBe(false);

    const link = {
      current: (): AutoAcceptMode => "off",
      onChange: () => () => undefined,
    };
    const { port: p } = port({
      session: () => ({
        skills: () => Promise.resolve(emptySkills),
        context: () => Promise.resolve({ used: 1, exact: true }),
        autoAccept: link,
      }),
    });
    const info = createSessionInfo(p);
    await info.open();
    expect(view(info.state()).autoAccept).toBe(true);
    expect(info.autoAcceptOn()).toBe(false);
  });

  test("a failed set is REPORTED and keeps the person's decision (it is re-sent)", async () => {
    let on: AutoAcceptMode = "off";
    const link = {
      current: () => on,
      set: (next: AutoAcceptMode) => {
        // The real link applies locally at once, then sends (`set`'s contract):
        // an unacknowledged value stays pending, so the shown switch agrees with
        // the daemon that will receive it on the next attach.
        on = next;
        return Promise.reject(new Error("not connected to the daemon"));
      },
      onChange: () => () => undefined,
    };
    const { port: p } = port({
      session: () => ({
        skills: () => Promise.resolve(emptySkills),
        context: () => Promise.resolve({ used: 1, exact: true }),
        autoAccept: link,
      }),
    });
    const info = createSessionInfo(p);
    await info.open();
    await info.setAutoAccept(on === "off");
    expect(info.autoAcceptOn()).toBe(true);
    expect(info.state().autoAcceptError).toContain("not connected");
  });

  test("a flip on another device arrives through the link's own onChange", async () => {
    let on: AutoAcceptMode = "off";
    let notify: (value: AutoAcceptMode) => void = () => undefined;
    const link = {
      current: () => on,
      onChange: (listener: (value: AutoAcceptMode) => void) => {
        notify = listener;
        return () => undefined;
      },
    };
    const { port: p } = port({
      session: () => ({
        skills: () => Promise.resolve(emptySkills),
        context: () => Promise.resolve({ used: 1, exact: true }),
        autoAccept: link,
      }),
    });
    const info = createSessionInfo(p);
    await info.open();
    on = "on";
    notify("on");
    expect(info.autoAcceptOn()).toBe(true);
  });
});

describe("the «Guardrail» row (docs/feat/decision-guard.md D10, S6)", () => {
  test("pure: shown only while on, offered where the host guards, kept on a guarded session", () => {
    // Mutation: drop the `hostGuards` test → offered on a host that cannot guard (red).
    expect(guardrailRow(undefined, true)).toBeNull();
    expect(guardrailRow("off", true)).toBeNull();
    expect(guardrailRow("on", false)).toBeNull();
    expect(guardrailRow("on", true)).toMatchObject({ on: false });
    expect(guardrailRow("guarded", true)).toMatchObject({ on: true });
    expect(guardrailRow("guarded", false)?.subtitle).toContain("unavailable");
  });

  test("the row sets `guarded` and back to plain `on` through the session's link", async () => {
    let mode: AutoAcceptMode = "on";
    const sets: AutoAcceptMode[] = [];
    const link = {
      current: () => mode,
      set: (next: AutoAcceptMode) => {
        sets.push(next);
        mode = next;
        return Promise.resolve({ mode: next });
      },
      onChange: () => () => undefined,
    };
    let guards = false;
    const { port: p } = port({
      session: () => ({
        skills: () => Promise.resolve(emptySkills),
        context: () => Promise.resolve({ used: 1, exact: true }),
        autoAccept: link,
        hostGuards: () => guards,
      }),
    });
    const info = createSessionInfo(p);
    await info.open();
    expect(info.guardrail()).toBeNull();
    guards = true;
    expect(info.guardrail()).toMatchObject({ on: false });
    await info.setGuardrail(true);
    expect(info.guardrail()).toMatchObject({ on: true });
    expect(info.autoAcceptOn()).toBe(true);
    await info.setGuardrail(false);
    expect(sets).toEqual(["guarded", "on"]);
  });
});

describe("MCP/skill switches (docs/feat/session-capabilities.md S5)", () => {
  type Caps = { disabledMcp: string[]; disabledSkills: string[] };
  type Listener = (state: Caps | undefined, by?: string) => void;
  /**
   * A `RemoteSession`'s switch surface, faithful to its contract: the state is
   * the daemon's, a set's ECHO (with this phone's `by`) arrives BEFORE its
   * answer, and `MethodNotFound` clears the state (an older daemon, F7).
   */
  function fakeCaps() {
    let state: Caps | undefined = { disabledMcp: [], disabledSkills: [] };
    const listeners = new Set<Listener>();
    const sets: { kind: string; name: string; enabled: boolean }[] = [];
    let answer: (op: { kind: "mcp" | "skill"; name: string; enabled: boolean }) => Promise<void> =
      async (op) => {
        caps.push(applied(op), "iPhone");
      };
    const applied = (op: { kind: "mcp" | "skill"; name: string; enabled: boolean }): Caps => {
      const base = state ?? { disabledMcp: [], disabledSkills: [] };
      const key = op.kind === "mcp" ? "disabledMcp" : "disabledSkills";
      const list = base[key].filter((name) => name !== op.name);
      return { ...base, [key]: op.enabled ? list : [...list, op.name].sort() };
    };
    const caps = {
      current: () => state,
      onChange(listener: Listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async set(kind: "mcp" | "skill", name: string, enabled: boolean) {
        sets.push({ kind, name, enabled });
        await answer({ kind, name, enabled });
        return state;
      },
      /** The daemon reports a state (a change from anyone, or a snapshot without `by`). */
      push(next: Caps | undefined, by?: string) {
        state = next;
        for (const listener of [...listeners]) {
          listener(next, by);
        }
      },
      applied,
      sets,
      listeners,
      answerWith(fn: typeof answer) {
        answer = fn;
      },
    };
    return caps;
  }
  const servers: McpServerStatus[] = [
    { name: "k8s", state: "connected", tools: ["get"], moreTools: 0 },
  ];
  function withCaps(caps: ReturnType<typeof fakeCaps>, over: Partial<InfoPort> = {}) {
    return port({
      mcpStatus: () => Promise.resolve(servers),
      session: () => ({
        skills: () => Promise.resolve(emptySkills),
        context: () => Promise.resolve({ used: 1, exact: true }),
        capabilities: caps,
      }),
      ...over,
    }).port;
  }
  const k8s = (state: SessionInfoState) =>
    toolSection(state, "mcp").rows.find((row) => row.title === "k8s");

  // docs/fix/mobile-builtin-bg-reload.md, Amendment 1.
  test("`reattached` moves an open sheet to the new handle: its switches repaint", async () => {
    const before = fakeCaps();
    const after = fakeCaps();
    let live = before;
    let asked = 0;
    const info = createSessionInfo(
      withCaps(before, {
        session: () => ({
          skills: () => {
            asked += 1;
            return Promise.resolve(emptySkills);
          },
          context: () => Promise.resolve({ used: 1, exact: true }),
          capabilities: live,
        }),
      }),
    );
    await info.open();
    live = after;
    await info.reattached();
    expect(asked).toBe(2);
    expect(before.listeners.size).toBe(0);
    after.push(after.applied({ kind: "mcp", name: "k8s", enabled: false }), "laptop");
    expect(k8s(info.state())?.switch?.on).toBe(false);
  });

  test("`reattached` does nothing while the sheet is closed (never opened, or closed)", async () => {
    const caps = fakeCaps();
    let asked = 0;
    const info = createSessionInfo(
      withCaps(caps, {
        session: () => ({
          skills: () => {
            asked += 1;
            return Promise.resolve(emptySkills);
          },
          context: () => Promise.resolve({ used: 1, exact: true }),
          capabilities: caps,
        }),
      }),
    );
    await info.reattached();
    expect(asked).toBe(0);
    expect(caps.listeners.size).toBe(0);
    await info.open();
    info.close();
    await info.reattached();
    expect(asked).toBe(1);
    expect(caps.listeners.size).toBe(0);
  });

  test("a tap sends ONE set; the row flips only on the daemon's echo (not optimistic)", async () => {
    const caps = fakeCaps();
    const gate = deferred<void>();
    caps.answerWith(async () => {
      await gate.promise;
    });
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    expect(k8s(info.state())?.switch).toMatchObject({ on: true, interactive: true });
    const sent = info.setCapability("mcp", "k8s", false);
    await settle();
    expect(caps.sets).toEqual([{ kind: "mcp", name: "k8s", enabled: false }]);
    // Sent, not echoed: still on.
    expect(k8s(info.state())?.switch?.on).toBe(true);
    caps.push(caps.applied({ kind: "mcp", name: "k8s", enabled: false }), "iPhone");
    gate.resolve();
    await sent;
    expect(k8s(info.state())?.switch?.on).toBe(false);
    // My own echo is not "changed on" anything.
    expect(k8s(info.state())?.subtitle).toBe("Off · hidden from the model");
  });

  test("another device's change repaints the sheet with 'changed on <device>' (Q4)", async () => {
    const caps = fakeCaps();
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    let painted = 0;
    info.subscribe(() => {
      painted += 1;
    });
    caps.push({ disabledMcp: ["k8s"], disabledSkills: [] }, "MacBook");
    expect(painted).toBeGreaterThan(0);
    expect(k8s(info.state())?.subtitle).toBe("Off · hidden from the model · changed on MacBook");
  });

  test("a snapshot (re-attach, no by) is never 'changed on' (F5)", async () => {
    const caps = fakeCaps();
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    caps.push({ disabledMcp: ["k8s"], disabledSkills: [] });
    expect(k8s(info.state())?.switch?.on).toBe(false);
    expect(k8s(info.state())?.subtitle).toBe("Off · hidden from the model");
  });

  test("my own later change clears another device's note on that row", async () => {
    const caps = fakeCaps();
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    caps.push({ disabledMcp: ["k8s"], disabledSkills: [] }, "MacBook");
    await info.setCapability("mcp", "k8s", true);
    expect(k8s(info.state())?.switch?.on).toBe(true);
    expect(k8s(info.state())?.subtitle).toBeUndefined();
  });

  test("close() stops following the switches and forgets the notes (only while open)", async () => {
    const caps = fakeCaps();
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    expect(caps.listeners.size).toBe(1);
    caps.push({ disabledMcp: ["k8s"], disabledSkills: [] }, "MacBook");
    info.close();
    expect(caps.listeners.size).toBe(0);
    await info.open();
    expect(caps.listeners.size).toBe(1);
    expect(k8s(info.state())?.subtitle).toBe("Off · hidden from the model");
  });

  test("a refused set is shown under its section, and cleared by the next attempt", async () => {
    const caps = fakeCaps();
    caps.answerWith(async () => {
      throw new RpcError(JsonRpcErrorCode.InvalidParams, "too many names");
    });
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    await info.setCapability("mcp", "k8s", false);
    const mcp = () => toolSection(info.state(), "mcp");
    expect(mcp()?.switchNote).toBe("Couldn't switch · too many names");
    expect(k8s(info.state())?.switch?.on).toBe(true);
    caps.answerWith(async (op) => {
      caps.push(caps.applied(op), "iPhone");
    });
    await info.setCapability("mcp", "k8s", false);
    expect(mcp()?.switchNote).toBe(
      "Off hides it from the model in this session, from the next reply.",
    );
  });

  test("a refused set leaves nothing pending: the same change from another device is news", async () => {
    const caps = fakeCaps();
    caps.answerWith(async () => {
      throw new RpcError(JsonRpcErrorCode.InternalError, "boom");
    });
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    await info.setCapability("mcp", "k8s", false);
    caps.push({ disabledMcp: ["k8s"], disabledSkills: [] }, "MacBook");
    expect(k8s(info.state())?.subtitle).toBe("Off · hidden from the model · changed on MacBook");
  });

  test("an older daemon (MethodNotFound) turns the switches into ghosts, with no error text (F7)", async () => {
    const caps = fakeCaps();
    caps.answerWith(async () => {
      caps.push(undefined);
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, "Method not found");
    });
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    await info.setCapability("mcp", "k8s", false);
    const mcp = toolSection(info.state(), "mcp");
    expect(k8s(info.state())?.switch?.interactive).toBe(false);
    expect(mcp?.switchNote).toBe("Can't turn servers off · update the tentacle on MacBook Pro");
  });

  test("an open that reported no switches is `unsupported` from the start", async () => {
    const caps = fakeCaps();
    // The open's snapshot carried no `capabilities` (an older daemon).
    caps.push(undefined);
    const info = createSessionInfo(withCaps(caps));
    await info.open();
    expect(k8s(info.state())?.switch?.interactive).toBe(false);
  });

  test("not attached: the switches are ghosts and a tap sends nothing (F4)", async () => {
    const caps = fakeCaps();
    const info = createSessionInfo(withCaps(caps, { phase: () => "failed" }));
    await info.open();
    expect(k8s(info.state())?.switch?.interactive).toBe(false);
    await info.setCapability("mcp", "k8s", false);
    expect(caps.sets).toEqual([]);
  });

  test("offline: a tap sends nothing (F1)", async () => {
    const caps = fakeCaps();
    let notify: (status: "up" | "down") => void = () => undefined;
    const info = createSessionInfo(
      withCaps(caps, {
        onLink: (listener) => {
          notify = listener;
          return () => undefined;
        },
      }),
    );
    await info.open();
    notify("down");
    expect(k8s(info.state())?.switch?.interactive).toBe(false);
    await info.setCapability("mcp", "k8s", false);
    expect(caps.sets).toEqual([]);
  });

  test("a handle with no switch surface reads as an older daemon", async () => {
    const info = createSessionInfo(port({ mcpStatus: () => Promise.resolve(servers) }).port);
    await info.open();
    expect(k8s(info.state())?.switch?.interactive).toBe(false);
  });
});

describe("the sheet's facts", () => {
  test("the title, the computer and the daemon come from the port, not the wire", async () => {
    const info = createSessionInfo(port().port);
    await info.open();
    const state = info.state();
    expect(state.view.subtitle).toBe("Fix the flaky test");
    expect(state.view.footer).toBe("tentacle 1.4.0 · MacBook Pro");
  });

  test("an older daemon's daemonInfo is absent, never undefined-shaped", async () => {
    const { port: p } = port({ daemon: () => undefined });
    const info = createSessionInfo(p);
    await info.open();
    const model = view(info.state()).sections.find((s) => s.id === "model");
    expect(model?.rows[0]?.value).toBe("Not reported");
  });

  test("close() unsubscribes from the link", async () => {
    let subscribed = 0;
    let unsubscribed = 0;
    const { port: p } = port({
      onLink: () => {
        subscribed += 1;
        return () => {
          unsubscribed += 1;
        };
      },
    });
    const info = createSessionInfo(p);
    await info.open();
    info.close();
    expect(subscribed).toBe(1);
    expect(unsubscribed).toBe(1);
  });
});

describe("a failed pull is REPORTED as its class, never its text (docs/fix/mobile-chat-glitches.md, item 9a)", () => {
  const CANARY = "secret /Users/x/project prompt";
  /** The port with a `context()` that rejects with `error`, and what it reported. */
  function failing(error: unknown) {
    const reports: { section: string; failure: unknown }[] = [];
    const base = port().port;
    const p: InfoPort = {
      ...base,
      session: () => ({
        skills: () => Promise.resolve(emptySkills),
        context: () => Promise.reject(error),
        autoAccept: undefined,
      }),
      onPullError: (section, failure) => reports.push({ section, failure }),
    };
    return { port: p, reports };
  }
  const contextRow = (state: SessionInfoState) =>
    JSON.stringify(state.view).includes('"title":"Context","value":"Couldn\'t load"');

  test("an RpcError: its class and numeric code, and NOT the message (a canary)", async () => {
    const { port: p, reports } = failing(new RpcError(-32050, CANARY));
    const info = createSessionInfo(p);
    await info.open();
    expect(reports).toEqual([{ section: "context", failure: { error: "RpcError", code: -32050 } }]);
    expect(JSON.stringify(reports)).not.toContain("secret");
    expect(JSON.stringify(reports)).not.toContain("/Users/x");
    // The view is unchanged (Owner Q4: keep the wording until 9b).
    expect(contextRow(info.state())).toBe(true);
  });

  test("a timeout: its class", async () => {
    const timeout = Object.assign(new Error(CANARY), { name: "TimeoutError" });
    const { port: p, reports } = failing(timeout);
    const info = createSessionInfo(p);
    await info.open();
    expect(reports).toEqual([{ section: "context", failure: { error: "TimeoutError" } }]);
    expect(contextRow(info.state())).toBe(true);
  });

  test("offline and MethodNotFound are not failures to report (they have their own words)", async () => {
    for (const error of [
      new Error("not connected to the daemon"),
      new RpcError(JsonRpcErrorCode.MethodNotFound, "no such method"),
    ]) {
      const { port: p, reports } = failing(error);
      const info = createSessionInfo(p);
      await info.open();
      expect(reports).toEqual([]);
    }
  });
});

describe("the scheduled wakes feed (cron-tool S6, M7)", () => {
  const wake = (i: number): ScheduleRow => ({
    id: `sc-${i}`,
    kind: "every",
    spec: `every ${i}m`,
    prompt: `check ${i}`,
    nextAt: NOW + i * 60_000,
    fires: i,
    createdAt: NOW,
  });

  /** A fake `InfoSchedules`: the listener is what a real `onSchedules` calls at install. */
  function feed(initial: readonly ScheduleRow[] | undefined): {
    readonly port: InfoSchedules;
    readonly report: (rows: readonly ScheduleRow[] | undefined) => void;
    readonly removed: string[];
    readonly unsubscribed: () => number;
    refuse: ScheduleDeleteResult | undefined;
  } {
    let listener: ((rows: readonly ScheduleRow[] | undefined) => void) | null = null;
    let unsubscribes = 0;
    const removed: string[] = [];
    const handle = {
      refuse: undefined as ScheduleDeleteResult | undefined,
    };
    const port: InfoSchedules = {
      current: () => initial,
      onChange: (next) => {
        listener = next;
        // A real `RemoteSession.onSchedules` reports the current table at once.
        if (initial !== undefined) {
          next(initial);
        }
        return () => {
          unsubscribes += 1;
          // The real client's unsubscribe stops delivering: a frame after it is
          // no listener's business (otherwise this fake would prove nothing).
          if (listener === next) {
            listener = null;
          }
        };
      },
      remove: (scheduleId) => {
        removed.push(scheduleId);
        return Promise.resolve(handle.refuse ?? { deleted: true });
      },
    };
    return {
      port,
      report: (rows) => listener?.(rows),
      removed,
      unsubscribed: () => unsubscribes,
      get refuse() {
        return handle.refuse;
      },
      set refuse(value) {
        handle.refuse = value;
      },
    };
  }

  const withFeed = (f: ReturnType<typeof feed>) =>
    port({ session: () => ({ ...sessionBase, schedules: f.port }) });

  const sessionBase = {
    skills: () => Promise.resolve(emptySkills),
    context: () => Promise.resolve({ used: 84_000, exact: true } as SessionContextResult),
    autoAccept: undefined,
  };

  const sectionOf = (state: SessionInfoState) =>
    state.view.sections.find((s) => s.id === "schedules");

  test("the install's table paints at once; no section without a feed", async () => {
    const without = createSessionInfo(port().port);
    await without.open();
    expect(sectionOf(without.state())).toBeUndefined();

    const f = feed([wake(1), wake(2)]);
    const info = createSessionInfo(withFeed(f).port);
    await info.open();
    expect(sectionOf(info.state())?.phase).toBe("ready");
    expect(sectionOf(info.state())?.rows.map((r) => r.title)).toEqual(["check 1", "check 2"]);
  });

  test("a later frame repaints; `undefined` reads as an older daemon, never an empty list", async () => {
    const f = feed([]);
    const info = createSessionInfo(withFeed(f).port);
    await info.open();
    expect(sectionOf(info.state())?.phase).toBe("empty");

    f.report([wake(3)]);
    expect(sectionOf(info.state())?.phase).toBe("ready");
    expect(sectionOf(info.state())?.rows).toHaveLength(1);

    f.report(undefined);
    expect(sectionOf(info.state())?.phase).toBe("unsupported");
    expect(sectionOf(info.state())?.rows).toEqual([]);
  });

  test("a delete sends the RAW id; the row leaves only on the daemon's next table", async () => {
    const f = feed([wake(1), wake(2)]);
    const info = createSessionInfo(withFeed(f).port);
    await info.open();
    await info.deleteSchedule("sc-1");
    expect(f.removed).toEqual(["sc-1"]);
    // The local list is NOT touched: the next frame is what removes a row.
    expect(sectionOf(info.state())?.rows).toHaveLength(2);
    f.report([wake(2)]);
    expect(sectionOf(info.state())?.rows.map((r) => r.title)).toEqual(["check 2"]);
  });

  test("a refused delete keeps the row and shows the daemon's own reason (no invented cause)", async () => {
    const f = feed([wake(1)]);
    f.refuse = { deleted: false, reason: "this daemon cannot delete a scheduled wake" };
    const info = createSessionInfo(withFeed(f).port);
    await info.open();
    await info.deleteSchedule("sc-1");
    const section = sectionOf(info.state());
    expect(section?.rows).toHaveLength(1);
    expect(section?.footer).toBe("this daemon cannot delete a scheduled wake");
    expect(section?.phase).toBe("ready");
  });

  test("a thrown delete is reported, and the next frame retires the reason", async () => {
    const f = feed([wake(1)]);
    const failing: InfoSchedules = {
      ...f.port,
      remove: () => Promise.reject(new Error("not connected to the daemon")),
    };
    const info = createSessionInfo(
      port({ session: () => ({ ...sessionBase, schedules: failing }) }).port,
    );
    await info.open();
    await info.deleteSchedule("sc-1");
    expect(sectionOf(info.state())?.footer).toBe("not connected to the daemon");
    expect(sectionOf(info.state())?.rows).toHaveLength(1);
    f.report([wake(1)]);
    expect(sectionOf(info.state())?.footer).toBeUndefined();
  });

  test("a session switch refollows: the new table replaces the previous session's", async () => {
    let rows: readonly ScheduleRow[] | undefined = [wake(1)];
    const listener: { next: ((rows: readonly ScheduleRow[] | undefined) => void) | null } = {
      next: null,
    };
    const switching: InfoSchedules = {
      current: () => rows,
      onChange: (next) => {
        listener.next = next;
        if (rows !== undefined) {
          next(rows);
        }
        return () => {
          listener.next = null;
        };
      },
      remove: () => Promise.resolve({ deleted: true }),
    };
    const info = createSessionInfo(
      port({ session: () => ({ ...sessionBase, schedules: switching }) }).port,
    );
    await info.open();
    expect(sectionOf(info.state())?.rows).toHaveLength(1);

    // The next session has none of them: the install reports the truth.
    rows = [];
    await info.refresh();
    expect(sectionOf(info.state())?.phase).toBe("empty");
  });

  test("closing the sheet stops following the feed", async () => {
    const f = feed([wake(1)]);
    const info = createSessionInfo(withFeed(f).port);
    await info.open();
    info.close();
    expect(f.unsubscribed()).toBeGreaterThan(0);
    // A frame that lands after the close paints nothing: the sheet is gone.
    const before = info.state();
    f.report([wake(1), wake(2)]);
    expect(sectionOf(info.state())?.rows).toHaveLength(1);
    expect(sectionOf(before)?.rows).toHaveLength(1);
  });

  test("a delete with no feed at all is a no-op (not attached, or no table)", async () => {
    const info = createSessionInfo(port().port);
    await info.open();
    // Resolves, sends nothing, throws nothing: there is no control to press.
    await info.deleteSchedule("sc-1");
    expect(sectionOf(info.state())).toBeUndefined();
  });

  test("a wiring that offers the feed says `not-open` before any attach (never hides)", async () => {
    const info = createSessionInfo(port({ phase: () => "failed", offersSchedules: true }).port);
    await info.open();
    expect(sectionOf(info.state())?.phase).toBe("not-open");
    expect(sectionOf(info.state())?.rows).toEqual([]);
  });

  test("an attached daemon that reports no table reads `unsupported` (an older build)", async () => {
    const info = createSessionInfo(
      port({ offersSchedules: true, session: () => sessionBase }).port,
    );
    await info.open();
    expect(sectionOf(info.state())?.phase).toBe("unsupported");
  });
});

describe("state().tools is the SAME source Session info draws (docs/feat/mobile-hub-tools.md D1)", () => {
  const SERVER: McpServerStatus = {
    name: "fs",
    state: "connected",
    tools: ["read_file"],
    moreTools: 0,
  };

  test("it carries the pulls the view does, never a second read", async () => {
    const { port: p, calls } = port({
      mcpStatus: () => {
        calls.mcp += 1;
        return Promise.resolve([SERVER]);
      },
    });
    const info = createSessionInfo(p);
    await info.open();
    const state = info.state();
    const mcp = toolSection(state, "mcp");
    expect(state.tools.mcp.state).toBe("ready");
    expect(state.tools.mcp.state === "ready" ? state.tools.mcp.value.servers : []).toEqual([
      SERVER,
    ]);
    expect(mcp?.phase).toBe("ready");
    expect(state.tools.skills.state).toBe("ready");
    expect(state.tools.computerName).toBe("MacBook Pro");
    expect(state.tools.link).toBe("up");
    expect(calls.mcp).toBe(1);
  });

  test("it is still there after the close (the hub reads it with no sheet open)", async () => {
    const { port: p } = port();
    const info = createSessionInfo(p);
    await info.open();
    info.close();
    expect(info.state().tools.mcp.state).toBe("ready");
    expect(info.state().tools.skills.state).toBe("ready");
  });
});

describe("pullTools re-runs ONLY the MCP and skill pulls (D4)", () => {
  test("it asks mcp and skills again, and leaves context/entry alone", async () => {
    const { port: p, calls } = port();
    const info = createSessionInfo(p);
    await info.open();
    const after = { ...calls };
    await info.pullTools();
    expect(calls.mcp).toBe(after.mcp + 1);
    expect(calls.skills).toBe(after.skills + 1);
    expect(calls.context).toBe(after.context);
    expect(calls.list).toBe(after.list);
  });

  test("an answer for an older generation is dropped (close then open)", async () => {
    const stale = deferred<readonly McpServerStatus[]>();
    let served = 0;
    const { port: p } = port({
      mcpStatus: () => {
        served += 1;
        // The second ask is the pullTools one; it answers after the reopen.
        return served === 2
          ? stale.promise
          : Promise.resolve([
              { name: `served-${served}`, state: "connected", tools: [], moreTools: 0 },
            ] satisfies readonly McpServerStatus[]);
      },
    });
    const info = createSessionInfo(p);
    await info.open();
    const slow = info.pullTools();
    await settle();
    info.close();
    await info.open();
    stale.resolve([
      { name: "late", state: "connected", tools: [], moreTools: 0 },
    ] satisfies readonly McpServerStatus[]);
    await slow;
    const servers = info.state().tools.mcp;
    const names = servers.state === "ready" ? servers.value.servers.map((s) => s.name) : [];
    // The reopen's own answer (served-3) is painted; the stale one is not.
    expect(names).toEqual(["served-3"]);
  });

  test("a dimmed tap un-sticks the item: a fresh answer replaces the last known list", async () => {
    // The starting state D4 is about: attach answered "nothing to switch", so
    // the hub's Tools item is dimmed (`toolsEmpty`) and a tap on it only
    // re-pulls (`pullTools`) instead of opening the sheet. The pull's answer
    // must reach `state().tools`, or the item can never undim itself.
    let servers: readonly McpServerStatus[] = [];
    const { port: p } = port({ mcpStatus: () => Promise.resolve(servers) });
    const info = createSessionInfo(p);
    await info.open();
    expect(toolsSummary(info.state().tools).known).toBe(true);
    expect(toolsSummary(info.state().tools).total).toBe(0);

    // A server appeared (started in another window, say). The tap's pull lands:
    servers = [{ name: "fs", state: "connected", tools: ["read_file"], moreTools: 0 }];
    await info.pullTools();

    const mcp = info.state().tools.mcp;
    expect(mcp.state === "ready" ? mcp.value.servers.map((s) => s.name) : null).toEqual(["fs"]);
    expect(toolsSummary(info.state().tools).total).toBe(1);
  });

  test("not attached: the skill pull reads `not-open` and nothing is sent", async () => {
    let skillsAsked = 0;
    const { port: p } = port({
      phase: () => "failed",
      session: () => ({
        skills: () => {
          skillsAsked += 1;
          return Promise.resolve(emptySkills);
        },
        context: () => Promise.resolve({ used: 0, exact: true }),
        autoAccept: undefined,
      }),
    });
    const info = createSessionInfo(p);
    await info.pullTools();
    expect(info.state().tools.skills.state).toBe("error");
    expect(skillsAsked).toBe(0);
  });
});

/** A port with EVERY pull behind `gate`, counted, and the link in the test's hand. */
function gatedPort(gate: () => Promise<void>) {
  const listeners: ((status: "up" | "down") => void)[] = [];
  const reported: string[] = [];
  const asked = { mcp: 0, entry: 0, skills: 0, tools: 0, context: 0, artifacts: 0 };
  const ask = <T>(name: keyof typeof asked, value: T): Promise<T> => {
    asked[name] += 1;
    return gate().then(() => value);
  };
  const { port: p } = port({
    mcpStatus: () => ask("mcp", []),
    sessionList: () => ask("entry", { sessions: [] }),
    session: () => ({
      skills: () => ask("skills", emptySkills),
      tools: () => ask("tools", { tools: [] }),
      context: () => ask("context", { used: 1, exact: true }),
      autoAccept: undefined,
    }),
    artifacts: () => ask("artifacts", { artifacts: [] }),
    onLink: (listener) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    onPullError: (section) => reported.push(section),
  });
  const send = (status: "up" | "down") => {
    for (const listener of [...listeners]) {
      listener(status);
    }
  };
  return { port: p, asked, reported, send };
}

/** Every pull's outcome as the sheet shows it. */
function outcomes(state: SessionInfoState) {
  const kind = (p: { readonly state: string; readonly kind?: string } | undefined) =>
    p?.state === "error" ? `error:${p.kind}` : p?.state;
  return {
    mcp: kind(state.tools.mcp),
    skills: kind(state.tools.skills),
    builtins: kind(state.tools.builtins),
    artifacts: view(state).sections.find((s) => s.id === "artifacts")?.phase,
    context: state.openContext === null ? "none" : "ready",
  };
}

describe("a pull cut by a link drop is the LINK (fix/mobile-builtin-bg-reload)", () => {
  // The two exact rejections of `transport/peer.ts`.
  for (const message of ["connection closed", "peer is closed"]) {
    test(`"${message}" reads offline, keeps the banner, and \`up\` reloads`, async () => {
      const cut = deferred<void>();
      let down = true;
      const g = gatedPort(() => (down ? cut.promise : Promise.resolve()));
      const info = createSessionInfo(g.port);
      const opened = info.open();
      g.send("down");
      cut.reject(new RpcError(JsonRpcErrorCode.InternalError, message));
      await opened;
      expect(outcomes(info.state())).toEqual({
        mcp: "error:offline",
        skills: "error:offline",
        builtins: "error:offline",
        artifacts: "offline",
        context: "none",
      });
      expect(info.state().link).toBe("down");
      expect(view(info.state()).banner?.kind).toBe("offline");
      expect(g.reported).toEqual([]);

      down = false;
      g.send("up");
      await settle();
      expect(outcomes(info.state())).toEqual({
        mcp: "ready",
        skills: "ready",
        builtins: "ready",
        artifacts: "empty",
        context: "ready",
      });
      expect(info.state().link).toBe("up");
      // One re-ask each.
      expect(g.asked).toEqual({
        mcp: 2,
        entry: 2,
        skills: 2,
        tools: 2,
        context: 2,
        artifacts: 2,
      });
    });
  }

  const real: readonly (readonly [string, Error])[] = [
    ["another InternalError", new RpcError(JsonRpcErrorCode.InternalError, "boom")],
    ["a longer message", new RpcError(JsonRpcErrorCode.InternalError, "MCP connection closed")],
    ["UnknownSession", new RpcError(DomainErrorCode.UnknownSession, "unknown session: s-1")],
    ["a plain Error", new Error("connection closed")],
  ];
  for (const [name, error] of real) {
    test(`${name} stays a real error: retry, and reported`, async () => {
      const g = gatedPort(() => Promise.reject(error));
      const info = createSessionInfo(g.port);
      await info.open();
      const got = outcomes(info.state());
      expect([got.mcp, got.skills, got.builtins, got.artifacts]).toEqual([
        "error:error",
        "error:error",
        "error:error",
        "error",
      ]);
      expect(toolSection(info.state(), "mcp")?.retry).toBe(true);
      expect(info.state().link).toBe("up");
      expect([...g.reported].sort()).toEqual([
        "artifacts",
        "context",
        "entry",
        "mcp",
        "skills",
        "tools",
      ]);
    });
  }
});
