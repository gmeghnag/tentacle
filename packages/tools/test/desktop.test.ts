/**
 * The read-only desktop tools (docs/feat/desktop-control-d1.md C): every call
 * goes through the session's one broker as `desktop_action`; a `neverCapture`
 * window is refused with no ask and no helper shot; the helper's reply is
 * re-checked before any byte is stored; one `image` ref comes back, never the
 * bytes. Each case names the mutation that makes it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import {
  type DesktopAsk,
  type DesktopLease,
  LEASE_DEFAULT_MS,
  type PermissionRequest,
  type PermissionRequester,
  type Tool,
  type ToolContext,
  type ToolImagePut,
  type ToolImageStore,
  autoApproves,
  isDefaultOffTool,
} from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { DESKTOP_TOOL_NAMES, createDesktopToolset } from "../src/desktop.ts";

const FRAME = "⟪untrusted on-screen content from";
// 1×1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bounds = { x: 0, y: 0, w: 800, h: 600 };

interface Call {
  readonly op: DesktopHelperOp;
  readonly args: Record<string, unknown>;
}

function fakeBackend(over: {
  windows?: readonly unknown[];
  shot?: unknown;
  tree?: unknown;
}) {
  const calls: Call[] = [];
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "windows") return { windows: over.windows ?? [], displays: [] };
      if (op === "shot") return over.shot;
      if (op === "tree") return over.tree;
      return {};
    },
  };
  return { backend, calls };
}

function fakeStore() {
  const puts: ToolImagePut[] = [];
  const store: ToolImageStore = {
    putTool: async (input) => {
      puts.push(input);
      const v = {
        ref: {
          id: "ab".repeat(32),
          mimeType: input.mimeType,
          size: input.variants.high.bytes.length,
          name: input.label,
        },
        width: input.variants.high.width,
        height: input.variants.high.height,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  return { store, puts };
}

const ctx = (images?: ToolImageStore, over: Partial<ToolContext> = {}): ToolContext =>
  ({
    sessionId: "session-1",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
    ...(images ? { images } : {}),
    ...over,
  }) as unknown as ToolContext;

/** A broker recorder: `answer` decides, and every request is kept. */
function asker(
  answer: (req: PermissionRequest) => { allowed: boolean; message?: string } = () => ({
    allowed: true,
  }),
) {
  const asked: PermissionRequest[] = [];
  const ask: PermissionRequester = async (req) => {
    asked.push(req);
    return answer(req) as never;
  };
  return { ask, asked };
}

const windowOf = (over: Record<string, unknown> = {}) => ({
  id: "w-notes",
  app: "Notes",
  title: "Notes — scratch",
  bounds,
  focused: true,
  minimized: false,
  ...over,
});

function build(over: {
  windows?: readonly unknown[];
  shot?: unknown;
  tree?: unknown;
  neverCapture?: readonly string[];
  ask?: PermissionRequester;
  leases?: DesktopLeases;
  images?: ToolImageStore;
}) {
  const fake = fakeBackend(over);
  const set = createDesktopToolset({
    backend: fake.backend,
    neverCapture: over.neverCapture ?? [],
    ...(over.leases ? { leases: over.leases } : {}),
    now: () => 0,
    textNet: (t) => t.replace("PLANTED", "[redacted]"),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ...(over.ask ? { ask: over.ask } : {}),
  });
  const by = (name: string): Tool<never> => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool as Tool<never>;
  };
  return { ...fake, by, tools };
}

const leaseOn = (over: Partial<DesktopLease> = {}): DesktopLease => ({
  sessionId: "session-1",
  turnId: "t1",
  window: { app: "Notes", id: "w-notes", title: "Notes — scratch" },
  grantedAt: 0,
  expiresAt: LEASE_DEFAULT_MS,
  extensions: [],
  ...over,
});

/** A lease store on a fake clock and a fake helper: every arm/disarm is recorded. */
function leaseFake(over: { now?: () => number } = {}) {
  const arms: DesktopArm[] = [];
  const disarms: string[] = [];
  const now = over.now ?? (() => 0);
  const leases = new DesktopLeases({
    now,
    arm: async (arm) => {
      arms.push(arm);
      return {};
    },
    disarm: (token) => {
      disarms.push(token);
    },
    token: () => `tok-${arms.length + 1}`,
    schedule: () => 1,
    unschedule: () => {},
  });
  return { leases, arms, disarms, now };
}

/** A store already holding a live lease on Notes (as an approved grant leaves it). */
async function seededLease(over: { now?: () => number } = {}) {
  const fake = leaseFake(over);
  const decision: DesktopAsk = {
    verdict: "ask",
    hard: false,
    reason: "no control lease on this window",
    grants: true,
  };
  await fake.leases.open(
    decision,
    { op: "observe", window: { app: "Notes", id: "w-notes", title: "Notes — scratch" } },
    { sessionId: "session-1", turnId: "t1", now: fake.now(), neverCapture: [] },
  );
  return fake;
}

describe("the group", () => {
  // Mutation: forget a name in DESKTOP_TOOL_NAMES → the sub-agent filter and the
  // `/tools` group disagree with what is registered → red.
  test("three read-only tools by default, and every name is default-off", () => {
    const { tools } = build({});
    expect(tools.map((t) => t.name)).toEqual(["desktop_windows", "desktop_shot", "desktop_tree"]);
    expect(DESKTOP_TOOL_NAMES.length).toBe(10);
    for (const name of DESKTOP_TOOL_NAMES) expect(isDefaultOffTool(name)).toBe(true);
  });
});

describe("desktop_windows", () => {
  // Mutation: skip the ask for a listing → titles reach the provider unasked → red.
  test("asks `desktop_action` EVERY time, hard, and never grants a lease", async () => {
    const { ask, asked } = asker();
    const { by } = build({ windows: [windowOf()], ask });
    const r = await by("desktop_windows").execute({} as never, ctx());
    expect(asked.length).toBe(1);
    const req = asked[0] as PermissionRequest;
    expect(req.kind).toBe("desktop_action");
    expect(autoApproves(req)).toBe(false);
    expect(req.title).toContain("List the open windows");
    expect(req.title).toContain("asked every time");
    // D1 decision 2: no lease is granted in this slice, so the title never
    // promises one.
    expect(req.title).not.toContain("10 minutes");
    expect(r?.content.startsWith(FRAME)).toBe(true);
    expect(r?.content).toContain("w-notes · Notes · Notes — scratch · 800×600 · focused");
  });

  // Mutation: list every window → a password manager's title is shown → red
  // (D1 decision 3).
  test("hides a neverCapture window and says how many, case-insensitively", async () => {
    const { ask } = asker();
    const { by } = build({
      windows: [windowOf(), windowOf({ id: "w-1p", app: "1password", title: "Vault" })],
      neverCapture: ["1Password"],
      ask,
    });
    const r = await by("desktop_windows").execute({} as never, ctx());
    expect(r?.content).not.toContain("Vault");
    expect(r?.content).not.toContain("w-1p");
    expect(r?.content).toContain("1 window not listed (desktop.neverCapture)");
  });

  // Mutation: act on a declined ask → a listing nobody approved still runs → red.
  test("a declined ask lists nothing at all", async () => {
    const { ask } = asker(() => ({ allowed: false }));
    const { by, calls } = build({ windows: [windowOf()], ask });
    const r = await by("desktop_windows").execute({} as never, ctx());
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("the user declined");
    expect(calls.map((c) => c.op)).toEqual([]);
  });

  test("no broker: refused, never listed", async () => {
    const { by, calls } = build({ windows: [windowOf()] });
    const r = await by("desktop_windows").execute({} as never, ctx());
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("no one can be asked here");
    expect(calls.map((c) => c.op)).toEqual([]);
  });

  test("titles go through the host's text net", async () => {
    const { ask } = asker();
    const { by } = build({ windows: [windowOf({ title: "PLANTED secret" })], ask });
    const r = await by("desktop_windows").execute({} as never, ctx());
    expect(r?.content).toContain("[redacted] secret");
    expect(r?.content).not.toContain("PLANTED");
  });
});

describe("desktop_shot", () => {
  const shotOf = (over: Record<string, unknown> = {}) => ({
    window: "w-notes",
    app: "Notes",
    data: PNG,
    width: 1,
    height: 1,
    ...over,
  });

  // Mutation: return the bytes instead of storing them / store more than one
  // variant → the model gets the picture inline or the store grows → red.
  test("asks, then stores ONE image ref and names no bytes", async () => {
    const { ask, asked } = asker();
    const { store, puts } = fakeStore();
    const { by } = build({ windows: [windowOf()], shot: shotOf(), ask, images: store });
    const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store));
    expect(asked.length).toBe(1);
    expect((asked[0] as PermissionRequest).kind).toBe("desktop_action");
    expect((asked[0] as PermissionRequest).title).toContain("Look at");
    expect((asked[0] as PermissionRequest).title).toContain("asked every time");
    expect((asked[0] as PermissionRequest).title).not.toContain("10 minutes");
    expect(puts.length).toBe(1);
    expect(Object.keys(puts[0]?.variants ?? {})).toEqual(["high"]);
    expect(puts[0]?.label).toBe("desktop window Notes");
    expect(r?.image).toBeDefined();
    expect(r?.content.startsWith(FRAME)).toBe(true);
    expect(r?.content).not.toContain(PNG);
  });

  // Mutation: take the tool's own shot before the ask → a declined shot still
  // captured the screen at full size → red. (The ask's own small preview, D4 O6,
  // is the person's picture: never stored, never the model's.)
  test("a decline keeps nothing: only the ask's own preview was captured", async () => {
    const { ask } = asker(() => ({ allowed: false }));
    const { store, puts } = fakeStore();
    const { by, calls } = build({ windows: [windowOf()], shot: shotOf(), ask, images: store });
    const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store));
    expect(r?.isError).toBe(true);
    expect(calls.filter((c) => c.op === "shot").map((c) => c.args)).toEqual([
      { window: "w-notes", maxEdge: 320 },
    ]);
    expect(r?.image).toBeUndefined();
    expect(puts).toEqual([]);
  });

  // Mutation: ask for a neverCapture window (rule 1 swapped for rule 9) → a
  // password manager could be captured after one careless approval → red.
  test("a neverCapture window is refused with NO ask and NO shot", async () => {
    const { ask, asked } = asker();
    const { store, puts } = fakeStore();
    const { by, calls } = build({
      windows: [windowOf({ id: "w-1p", app: "KeePassXC" })],
      neverCapture: ["keepassxc"],
      shot: shotOf({ window: "w-1p", app: "KeePassXC" }),
      ask,
      images: store,
    });
    const r = await by("desktop_shot").execute({ window: "w-1p" } as never, ctx(store));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("never captured or controlled");
    expect(asked).toEqual([]);
    expect(calls.filter((c) => c.op === "shot")).toEqual([]);
    expect(puts).toEqual([]);
  });

  // Mutation: drop the reply re-check → an id reused by another app stores that
  // app's picture → red.
  test("a reply for another window or app stores NOTHING", async () => {
    const { ask } = asker();
    for (const shot of [
      shotOf({ window: "w-other" }),
      shotOf({ app: "1Password" }),
      shotOf({ app: "Terminal" }),
    ]) {
      const { store, puts } = fakeStore();
      const { by } = build({ windows: [windowOf()], shot, ask, images: store });
      const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store));
      expect(r?.isError).toBe(true);
      expect(r?.content).toContain("the window changed while it was captured");
      expect(puts).toEqual([]);
    }
  });

  // Mutation: swallow a malformed reply → the model gets an empty success → red.
  test("a malformed reply fails loudly", async () => {
    const { ask } = asker();
    const { store } = fakeStore();
    const { by } = build({
      windows: [windowOf()],
      shot: { window: "w-notes" },
      ask,
      images: store,
    });
    const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("malformed reply");
  });

  test("an unknown window id says to list them again", async () => {
    const { ask, asked } = asker();
    const { store } = fakeStore();
    const { by } = build({ windows: [], shot: shotOf(), ask, images: store });
    const r = await by("desktop_shot").execute({ window: "w-gone" } as never, ctx(store));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("no such window");
    expect(asked).toEqual([]);
  });

  // Mutation: store an over-cap picture → the provider refuses the turn later → red.
  test("over the model's byte cap: nothing stored", async () => {
    const { ask } = asker();
    const { store, puts } = fakeStore();
    const set = createDesktopToolset({
      backend: fakeBackend({ windows: [windowOf()], shot: shotOf() }).backend,
      neverCapture: [],
      now: () => 0,
    });
    const shot = set
      .tools({ maxEdge: 1568, maxImageBytes: 10, ask })
      .find((t) => t.name === "desktop_shot") as Tool<never>;
    const r = await shot.execute({ window: "w-notes" } as never, ctx(store));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("over this model's 10-byte image cap");
    expect(puts).toEqual([]);
  });

  test("no image store (no vision, a sub-agent): not available", async () => {
    const { ask } = asker();
    const { by, calls } = build({ windows: [windowOf()], shot: shotOf(), ask });
    const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx());
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("not available in this session");
    expect(calls.map((c) => c.op)).toEqual([]);
  });

  // The D3 contract, pinned now: a LIVE lease on the target window runs
  // unasked; another window inside that lease asks hard ("another window").
  // Mutation: ignore the lease seam → the leased window asks anyway → red.
  test("D3: a live lease on the target window runs with NO ask", async () => {
    const { ask, asked } = asker();
    const { store } = fakeStore();
    const { leases } = await seededLease();
    const { by, calls } = build({
      windows: [windowOf()],
      shot: shotOf(),
      ask,
      images: store,
      leases,
    });
    const r = await by("desktop_shot").execute(
      { window: "w-notes" } as never,
      ctx(store, { turnId: "t1" }),
    );
    expect(r?.isError).toBeUndefined();
    expect(asked).toEqual([]);
    expect(calls.filter((c) => c.op === "shot").length).toBe(1);
  });

  test("D3: another window inside a live lease asks hard and never grants", async () => {
    const { ask, asked } = asker();
    const { store } = fakeStore();
    const { leases } = await seededLease();
    const { by } = build({
      windows: [windowOf({ id: "w-finder", app: "Finder", title: "Finder" })],
      shot: shotOf({ window: "w-finder", app: "Finder" }),
      ask,
      images: store,
      leases,
    });
    await by("desktop_shot").execute({ window: "w-finder" } as never, ctx(store, { turnId: "t1" }));
    expect(asked.length).toBe(1);
    const req = asked[0] as PermissionRequest;
    expect(req.title).toContain("another window");
    expect(req.title).not.toContain("10 minutes");
  });

  // Mutation: classify nothing as a browser → a browser window's shot is an
  // ordinary "look at it" ask instead of D0 rule 5's hard ask → red.
  test("a browser window is a hard ask: use the browser tools", async () => {
    const { ask, asked } = asker();
    const { store } = fakeStore();
    const { by, calls } = build({
      windows: [windowOf({ id: "w-chrome", app: "Google Chrome", title: "example.com" })],
      shot: shotOf({ window: "w-chrome", app: "Google Chrome" }),
      ask,
      images: store,
    });
    const r = await by("desktop_shot").execute({ window: "w-chrome" } as never, ctx(store));
    const req = asked[0] as PermissionRequest;
    expect(req.title).toContain("use the browser tools");
    expect(req.title).not.toContain("10 minutes");
    // The ask's preview (D4 O6, ≤ 320 px), then the tool's own shot after the OK.
    const edges = calls.filter((c) => c.op === "shot").map((c) => c.args.maxEdge);
    expect(edges.length).toBe(2);
    expect(edges[0]).toBe(320);
    expect(r?.isError).toBeUndefined();
  });

  // Mutation: take the tool's own shot before the ask → a DECLINED browser-window
  // shot still grabbed it at full size → red.
  test("a declined browser-window ask keeps nothing", async () => {
    const { ask } = asker(() => ({ allowed: false }));
    const { store, puts } = fakeStore();
    const { by, calls } = build({
      windows: [windowOf({ id: "w-chrome", app: "Google Chrome", title: "example.com" })],
      shot: shotOf({ window: "w-chrome", app: "Google Chrome" }),
      ask,
      images: store,
    });
    const r = await by("desktop_shot").execute({ window: "w-chrome" } as never, ctx(store));
    expect(r?.isError).toBe(true);
    expect(calls.filter((c) => c.op === "shot").map((c) => c.args.maxEdge)).toEqual([320]);
    expect(puts).toEqual([]);
  });
});

describe("desktop_tree", () => {
  const treeOf = (nodes: readonly unknown[], over: Record<string, unknown> = {}) => ({
    window: "w-notes",
    app: "Notes",
    nodes,
    truncated: false,
    ...over,
  });

  // Mutation: render a password node's value → a credential reaches the provider → red.
  test("a password node's value is dropped, even when the helper sent one", async () => {
    const { ask } = asker();
    const { by } = build({
      windows: [windowOf()],
      tree: treeOf([
        { i: 0, depth: 0, role: "window", name: "Unlock" },
        {
          i: 1,
          depth: 1,
          role: "textfield",
          name: "Password",
          value: "hunter2",
          password: true,
          focused: true,
        },
      ]),
      ask,
    });
    const r = await by("desktop_tree").execute({ window: "w-notes" } as never, ctx());
    expect(r?.content.startsWith(FRAME)).toBe(true);
    expect(r?.content).not.toContain("hunter2");
    expect(r?.content).toContain("= ••• (password field)");
    expect(r?.content).toContain('  1 · textfield "Password" = ••• (password field) · focused');
  });

  // Mutation: ignore maxNodes → a huge tree is refused by the helper instead of
  // bounded by us → red.
  test("maxNodes defaults to 800 and is capped at 2000", async () => {
    const { ask } = asker();
    const { by, calls } = build({ windows: [windowOf()], tree: treeOf([]), ask });
    await by("desktop_tree").execute({ window: "w-notes" } as never, ctx());
    expect(calls.find((c) => c.op === "tree")?.args.maxNodes).toBe(800);
    await by("desktop_tree").execute({ window: "w-notes", maxNodes: 2000 } as never, ctx());
    expect(calls.filter((c) => c.op === "tree")[1]?.args.maxNodes).toBe(2000);
  });

  // Mutation: drop the reply re-check → another app's tree is returned → red.
  test("a reply for another window or a neverCapture app returns nothing", async () => {
    const { ask } = asker();
    const { by } = build({
      windows: [windowOf()],
      tree: treeOf([{ i: 0, role: "window", name: "Notes" }], { app: "1Password" }),
      neverCapture: ["1Password"],
      ask,
    });
    const r = await by("desktop_tree").execute({ window: "w-notes" } as never, ctx());
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("the window changed while it was read");
    expect(r?.content).not.toContain("Notes");
  });

  test("asks every time, like a shot", async () => {
    const { ask, asked } = asker();
    const { by } = build({ windows: [windowOf()], tree: treeOf([]), ask });
    await by("desktop_tree").execute({ window: "w-notes" } as never, ctx());
    expect(asked.length).toBe(1);
    expect((asked[0] as PermissionRequest).kind).toBe("desktop_action");
  });

  test("the text is capped like browser text", async () => {
    const { ask } = asker();
    const nodes = Array.from({ length: 2000 }, (_, i) => ({
      i,
      depth: 0,
      role: "button",
      name: "x".repeat(200),
    }));
    const { by } = build({ windows: [windowOf()], tree: treeOf(nodes), ask });
    const r = await by("desktop_tree").execute({ window: "w-notes" } as never, ctx());
    expect(r?.content.length).toBeLessThan(70 * 1024);
    expect(r?.content).toContain("more chars not shown");
  });
});
