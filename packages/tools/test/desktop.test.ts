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
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import {
  DESKTOP_AUTO_ON,
  DESKTOP_BULK_FILES,
  DESKTOP_GUI_ONLY,
  DESKTOP_TOOL_NAMES,
  createDesktopToolset,
} from "../src/desktop.ts";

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
  /** feat/never-capture-origins OD6: the `page` op's reply (a function: the page can change). */
  page?: (args: Record<string, unknown>) => unknown;
  /** The next `focus` fails with it. */
  failFocus?: () => Error;
  /** The `close` op's reply; the windows on the list are read again after it. */
  close?: unknown;
  /** Every `windows` from now on fails. */
  noList?: boolean;
}) {
  const calls: Call[] = [];
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "windows" && over.noList === true) throw new DesktopHelperError("internal", "");
      if (op === "windows") return { windows: over.windows ?? [], displays: [] };
      if (op === "close") return over.close ?? {};
      if (op === "focus" && over.failFocus !== undefined) throw over.failFocus();
      if (op === "shot") return typeof over.shot === "function" ? over.shot(args) : over.shot;
      if (op === "tree") return typeof over.tree === "function" ? over.tree(args) : over.tree;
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
  page?: (args: Record<string, unknown>) => unknown;
  neverCapture?: readonly string[];
  ask?: PermissionRequester;
  leases?: DesktopLeases;
  images?: ToolImageStore;
  actions?: boolean;
  auto?: (turnId: string) => boolean;
  sleep?: (ms: number) => Promise<void>;
}) {
  const fake = fakeBackend(over);
  /** Every wait the tools took (run at once). */
  const slept: number[] = [];
  const set = createDesktopToolset({
    backend: fake.backend,
    sleep: async (ms) => {
      slept.push(ms);
      await over.sleep?.(ms);
    },
    neverCapture: over.neverCapture ?? [],
    ...(over.leases ? { leases: over.leases } : {}),
    ...(over.actions ? { actions: true as const } : {}),
    now: () => 0,
    textNet: (t) => t.replace("PLANTED", "[redacted]"),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ...(over.ask ? { ask: over.ask } : {}),
    ...(over.auto === undefined ? {} : { auto: over.auto }),
  });
  const by = (name: string): Tool<never> => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool as Tool<never>;
  };
  return { ...fake, by, tools, set, slept };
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
    expect(DESKTOP_TOOL_NAMES.length).toBe(11);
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
    expect(r?.content).toContain("w-notes · Notes · «Notes — scratch» · 800×600 · focused");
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

  // browser-asks-simplify D7: for the desktop a browser window is an ordinary
  // app's. Mutation: put core's rule 5 back → a hard «use the browser tools» ask
  // → red.
  test("a browser window's shot is asked like any app's", async () => {
    const titles: string[] = [];
    for (const app of ["Notes", "Google Chrome"]) {
      const { ask, asked } = asker();
      const { store } = fakeStore();
      const { by, calls } = build({
        windows: [windowOf({ id: "w-b", app, title: "example.com" })],
        shot: shotOf({ window: "w-b", app }),
        ask,
        images: store,
      });
      const r = await by("desktop_shot").execute({ window: "w-b" } as never, ctx(store));
      const req = asked[0] as PermissionRequest;
      expect(r?.isError).toBeUndefined();
      expect(req.title).not.toContain("browser tools");
      // The window's title is the page gate's to show (a browser's comes from its page).
      titles.push(
        req.title
          .split(app)
          .join("<app>")
          .replace(/“[^”]*”/, "“…”"),
      );
      // The ask's preview (D4 O6, ≤ 320 px), then the tool's own shot after the OK.
      expect(calls.filter((c) => c.op === "shot").map((c) => c.args.maxEdge)[0]).toBe(320);
    }
    expect(titles[1]).toBe(titles[0] ?? "");
  });

  // browser-asks-simplify D7: an act on Chrome, Safari, Firefox or Edge is asked
  // like any app's, never refused, and the lease the person gave covers the next
  // act. Mutation: put core's rule 1b back → asked twice («a page in …») → red.
  test("an act on any browser window is asked once and then lent, like any app", async () => {
    for (const app of ["Google Chrome", "Safari", "Firefox", "Microsoft Edge"]) {
      const asked: PermissionRequest[] = [];
      const ask: PermissionRequester = async (req) => {
        asked.push(req);
        return { allowed: true, choice: "lease" } as never;
      };
      const { store } = fakeStore();
      const { by } = build({
        windows: [windowOf({ id: "w-b", app, title: "example.com" })],
        ask,
        images: store,
        actions: true,
        leases: leaseFake().leases,
      });
      for (const text of ["one", "two"]) {
        const r = await by("desktop_type").execute(
          { window: "w-b", text } as never,
          ctx(store, { turnId: "t1" }),
        );
        expect([app, r?.isError]).toEqual([app, undefined]);
      }
      expect([app, asked.length]).toEqual([app, 1]);
      expect(asked[0]?.desktopLease).toBe(true);
      expect(asked[0]?.title).not.toContain("browser tools");
    }
  });

  // The descriptions name no browser rule (D7). Mutation: restore the old clause → red.
  test("the descriptions say nothing of browser windows", () => {
    const { by } = build({ actions: true });
    expect(by("desktop_type").description).not.toContain("browser");
    expect(DESKTOP_AUTO_ON).not.toContain("browser");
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
    pid: 77,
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

// ---- docs/fix/desktop-windows-usability.md ----------------------------------

const PANEL = "Open and Save Panel Service (TextEdit)";

/** An acting toolset over a window list the test may change between calls. */
function acting(
  windows: unknown[],
  ask: PermissionRequester,
  neverCapture?: string[],
  sleep: (ms: number) => Promise<void> = async () => {},
) {
  const over = {
    windows,
    ask,
    leases: leaseFake().leases,
    actions: true as const,
    sleep,
    ...(neverCapture ? { neverCapture } : {}),
  };
  const built = build(over);
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const r = await built.by(name).execute(input as never, ctx(undefined, { turnId: "t1" }));
    if (r === undefined) throw new Error("no result");
    return r;
  };
  /** The window ids one helper op was sent. */
  const sent = (op: string) => built.calls.filter((c) => c.op === op).map((c) => c.args.window);
  const show = (next: unknown[]): void => {
    over.windows = next;
  };
  const failFocus = (error: () => Error): void => {
    Object.assign(over, { failFocus: error });
  };
  const replies = (next: { close?: unknown; noList?: boolean }): void => {
    Object.assign(over, next);
  };
  return { ...built, call, sent, show, failFocus, replies };
}

const textEdit = (id: string, over: Record<string, unknown> = {}) =>
  windowOf({ id, app: "TextEdit", title: `PLANTED-TITLE ${id}`, focused: false, ...over });
const panelOf = (id: string, over: Record<string, unknown> = {}) =>
  textEdit(id, { app: PANEL, host: { app: "TextEdit" }, ...over });
const lastAsk = (asked: PermissionRequest[]) => asked[asked.length - 1] as PermissionRequest;

describe("desktop_windows: a short list (OD5)", () => {
  /** The repro's shape: 165 windows, 6 on screen, 3 of those a sensible size. */
  const repro = [
    ...Array.from({ length: 159 }, (_, i) => textEdit(`off-${i}`, { minimized: true })),
    ...["a", "b", "c"].map((id) => windowOf({ id, focused: false })),
    ...["x", "y", "z"].map((id) => windowOf({ id, bounds: { x: 0, y: 0, w: 1920, h: 30 } })),
  ];

  // Mutation: list every window (`all` always) → 165 lines → red.
  test("at most the on-screen windows, and a footer for the rest", async () => {
    const { ask } = asker();
    const { call } = acting(repro, ask);
    const lines = (await call("desktop_windows")).content.split("\n").slice(1);
    expect(lines.length).toBe(4);
    expect(lines[3]).toBe(
      "162 more hidden (minimized, other Spaces or tiny) — all: true lists them",
    );
    const all = (await call("desktop_windows", { all: true })).content.split("\n").slice(1);
    expect(all.length).toBe(165);
  });

  // Mutation: no payload on the ask → the person cannot tell what is listed → red.
  test("the ask names the filter", async () => {
    const { ask, asked } = asker();
    const { call } = acting(repro, ask);
    await call("desktop_windows");
    expect(lastAsk(asked).detail).toBeUndefined();
    await call("desktop_windows", { app: "TextEdit", all: true });
    expect(lastAsk(asked).detail).toBe('app "TextEdit" · all windows');
  });

  // Mutation: an empty success → «no windows at all» → red.
  test("a filter matching nothing says so, with the hidden count", async () => {
    const { ask } = asker();
    const { call } = acting([textEdit("off", { minimized: true })], ask);
    expect((await call("desktop_windows", { app: "Mail" })).content).toContain(
      'no windows of "Mail" on screen',
    );
    const hidden = (await call("desktop_windows", { app: "TextEdit" })).content;
    expect(hidden).toContain('no windows of "TextEdit" on screen');
    expect(hidden).toContain("1 more hidden");
  });

  // Red before the fix: the panel of a never-capture app was listed and asked.
  test("a never-capture app's panel is neither listed nor shot", async () => {
    const { ask, asked } = asker();
    const panel = windowOf({ id: "p", app: "Open and Save Panel Service (1Password)" });
    const { call, calls } = acting([panel], ask, ["1Password"]);
    const listed = await call("desktop_windows");
    expect(listed.content).not.toContain("Open and Save");
    expect(listed.content).toContain("1 window not listed (desktop.neverCapture)");
    const before = asked.length;
    const r = await call("desktop_focus", { window: "p" });
    expect(r.content).toContain("never captured");
    expect(asked.length).toBe(before);
    expect(calls.some((c) => c.op === "shot" || c.op === "focus")).toBe(false);
  });
});

describe("panels are classified by every name (OD2)", () => {
  // Red before the fix: the ask offered a lease on a terminal's panel.
  // A browser host's panel is an ordinary app's since browser-asks-simplify D7.
  test("a terminal host's panel is hard and grants nothing", async () => {
    for (const panel of [
      windowOf({ id: "p", app: "Open and Save Panel Service (Terminal)" }),
      windowOf({ id: "p", app: "Panel Service", host: { app: "Terminal" } }),
    ]) {
      const { ask, asked } = asker();
      const { call } = acting([panel], ask);
      await call("desktop_focus", { window: "p" });
      expect(lastAsk(asked).title).toContain("asked every time");
      expect(lastAsk(asked).desktopLease).toBeUndefined();
    }
  });

  test("an ordinary app's panel can still be leased, and the ask names both", async () => {
    const { ask, asked } = asker();
    const { call } = acting([panelOf("p")], ask);
    await call("desktop_focus", { window: "p" });
    expect(lastAsk(asked).desktopLease).toBe(true);
    expect(lastAsk(asked).detail).toBe(`TextEdit (panel: ${PANEL}) · p`);
  });
});

describe("a vanished window id (OD6, OD7)", () => {
  // Mutation: keep the plain message → red.
  test("the error names the app's current windows, never their titles", async () => {
    const { ask, asked } = asker();
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_windows");
    t.show([textEdit("17790"), panelOf("17791")]);
    const before = asked.length;
    // Only `focus` may retarget: every other op reports.
    for (const [name, input] of [
      ["desktop_type", { text: "ciao" }],
      ["desktop_keys", { keys: "enter" }],
      ["desktop_close", {}],
      ["desktop_focus", {}],
    ] as const) {
      const r = await t.call(name, { window: "17750", ...input });
      expect(r.isError).toBe(true);
      expect(r.content).toContain("window 17750 (TextEdit) is gone");
      expect(r.content).toContain("17790 · window · 800×600; 17791 · panel · 800×600");
      expect(r.content).not.toContain("PLANTED");
    }
    expect(asked.length).toBe(before);
    expect(t.calls.some((c) => c.op !== "windows")).toBe(false);
  });

  // OD7. Mutation: let every scoped op retarget → text goes into a window the
  // model never named → red.
  test("with ONE candidate every other op still only reports", async () => {
    const { ask, asked } = asker();
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_windows");
    t.show([textEdit("17790")]);
    const before = asked.length;
    for (const [name, input] of [
      ["desktop_type", { text: "ciao" }],
      ["desktop_keys", { keys: "enter" }],
      ["desktop_close", {}],
      ["desktop_tree", {}],
    ] as const) {
      const r = await t.call(name, { window: "17750", ...input });
      expect(r.content).toContain("17790 · window");
    }
    expect(asked.length).toBe(before);
    expect(t.calls.some((c) => c.op !== "windows")).toBe(false);
  });

  // Mutation: do not retarget, or act on the old id → red.
  test("focus with ONE candidate asks for that window and focuses it", async () => {
    const { ask, asked } = asker();
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_windows");
    t.show([textEdit("17790"), textEdit("off", { minimized: true })]);
    const r = await t.call("desktop_focus", { window: "17750" });
    expect(r.content).toBe("window 17750 is gone; focused TextEdit's window 17790 instead");
    expect(lastAsk(asked).detail).toBe("TextEdit · 17790");
    expect((lastAsk(asked).input as { window: { id: string } }).window.id).toBe("17790");
    expect(t.sent("focus")).toEqual(["17790"]);
  });

  // A lease on the window that vanished never covers its replacement.
  test("a lease on the old window does not cover the replacement", async () => {
    const asked: PermissionRequest[] = [];
    const ask: PermissionRequester = async (req) => {
      asked.push(req);
      return { allowed: true, choice: "lease" } as never;
    };
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_focus", { window: "17750" });
    await t.call("desktop_windows");
    t.show([textEdit("17790")]);
    const before = asked.length;
    await t.call("desktop_focus", { window: "17750" });
    expect(asked.length).toBe(before + 1);
    expect(lastAsk(asked).title).toContain("another window");
    expect(lastAsk(asked).desktopLease).toBeUndefined();
  });

  // The id was learnt without the list ask, so a refusal must not name the title.
  test("a declined retarget tells the model no title", async () => {
    let allow = true;
    const { ask } = asker(() => ({ allowed: allow }));
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_windows");
    t.show([textEdit("17790")]);
    allow = false;
    const r = await t.call("desktop_focus", { window: "17750" });
    expect(r.content).toContain("the user declined: Focus “window 17790 (TextEdit)”");
    expect(r.content).not.toContain("PLANTED");
    expect(t.sent("focus")).toEqual([]);
  });

  test("an id from a launch is refused without its title; a listed one with it", async () => {
    const { ask } = asker((req) => ({ allowed: !req.title.startsWith("Focus") }));
    const t = acting([textEdit("1")], ask);
    await t.call("desktop_launch", { app: "TextEdit" });
    const unlisted = await t.call("desktop_focus", { window: "1" });
    expect(unlisted.content).toContain("the user declined: Focus “window 1 (TextEdit)”");
    expect(unlisted.content).not.toContain("PLANTED");
    await t.call("desktop_windows");
    const listed = await t.call("desktop_focus", { window: "1" });
    expect(listed.content).toContain("“PLANTED-TITLE 1”");
  });

  // Mutation: retarget to the first of several → red.
  test("two candidates: no retarget, the model chooses", async () => {
    const { ask } = asker();
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_windows");
    t.show([textEdit("17790"), textEdit("17791")]);
    const r = await t.call("desktop_focus", { window: "17750" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("17790 · window");
    expect(r.content).toContain("17791 · window");
    expect(t.sent("focus")).toEqual([]);
  });

  test("no candidate: says none is on screen", async () => {
    const { ask } = asker();
    const t = acting([textEdit("17750")], ask);
    await t.call("desktop_windows");
    t.show([windowOf()]);
    const r = await t.call("desktop_focus", { window: "17750" });
    expect(r.content).toContain("TextEdit has no window on screen");
    expect(r.content).toContain("desktop_windows");
  });

  test("an id never listed keeps the plain message", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1")], ask);
    const r = await t.call("desktop_focus", { window: "999" });
    expect(r.content).toBe(
      "no such window — list them with desktop_windows (a window id changes when it is reopened)",
    );
    expect(t.sent("focus")).toEqual([]);
  });

  // Mutation: merge listings instead of replacing → red.
  test("the memory is the LAST listing's", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1")], ask);
    await t.call("desktop_windows");
    t.show([windowOf()]);
    await t.call("desktop_windows");
    expect((await t.call("desktop_focus", { window: "1" })).content).not.toContain("TextEdit");
  });

  // Mutation: keep the memory across a helper exit → red.
  test("the memory dies with the helper", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1")], ask);
    await t.call("desktop_windows");
    t.set.helperExited();
    t.show([textEdit("2")]);
    const r = await t.call("desktop_focus", { window: "1" });
    expect(r.content).not.toContain("TextEdit");
    expect(t.sent("focus")).toEqual([]);
  });

  test("the memory holds 500 ids at most", async () => {
    const { ask } = asker();
    const t = acting(
      Array.from({ length: 501 }, (_, i) => textEdit(`w${i}`)),
      ask,
    );
    await t.call("desktop_windows");
    t.show([windowOf()]);
    expect((await t.call("desktop_focus", { window: "w499" })).content).toContain("TextEdit");
    expect((await t.call("desktop_focus", { window: "w500" })).content).not.toContain("TextEdit");
  });

  test("another session remembers nothing of it", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1")], ask);
    await t.call("desktop_windows");
    t.show([textEdit("2")]);
    const r = await t
      .by("desktop_focus")
      .execute({ window: "1" } as never, ctx(undefined, { sessionId: "session-2", turnId: "t1" }));
    expect(r?.content).not.toContain("TextEdit");
    expect(t.sent("focus")).toEqual([]);
  });
});

describe("desktop_launch names the app's windows (OD6)", () => {
  // Mutation: return «launched X» only → red.
  test("ids and sizes on screen, no titles, and no list ask", async () => {
    const { ask, asked } = asker();
    const t = acting([panelOf("17790"), textEdit("off", { minimized: true }), windowOf()], ask);
    const r = await t.call("desktop_launch", { app: "TextEdit" });
    expect(r.content).toBe("launched TextEdit — on screen: 17790 · panel · 800×600");
    expect(asked.length).toBe(1);
    // Its id is remembered: gone, the error still knows the app.
    t.show([textEdit("17800"), textEdit("17801")]);
    const gone = await t.call("desktop_close", { window: "17790" });
    expect(gone.content).toContain("window 17790 (TextEdit) is gone");
  });

  test("a `.app` name matches; nothing on screen or never-capture names nothing", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1"), windowOf({ id: "v", app: "Vault" })], ask, ["Vault"]);
    expect((await t.call("desktop_launch", { app: "TextEdit.app" })).content).toContain(
      "1 · window",
    );
    expect((await t.call("desktop_launch", { app: "Mail" })).content).toBe(
      "launched Mail — no window of it on screen yet",
    );
    expect((await t.call("desktop_launch", { app: "Vault" })).content).toBe("launched Vault");
  });

  // The app IS running: a list that fails must not read as a failed launch.
  test("a failed list after the launch still reports the launch", async () => {
    const { ask } = asker();
    const t = acting([], ask);
    t.show([{ id: "" }]);
    const r = await t.call("desktop_launch", { app: "TextEdit" });
    expect(r.isError).toBeUndefined();
    expect(r.content).toBe("launched TextEdit");
  });
});

describe("a window that no screen shows (feat/desktop-whole-pc P3)", () => {
  const away = (id: string, offScreen: string, over: Record<string, unknown> = {}) =>
    textEdit(id, { minimized: true, offScreen, ...over });

  // The owner's run A: every window was on another Space, the model was told «minimized» or
  // «no such window», and restarted the app. Mutation: say «minimized» for all → red.
  test("the list says where each one is, and counts by reason", async () => {
    const { ask } = asker();
    const rows = [away("1", "space"), away("2", "space"), away("3", "minimized")];
    const { call } = acting([...rows, away("4", "hidden"), away("5", "unknown")], ask);
    const short = (await call("desktop_windows")).content;
    expect(short).toContain("no windows on screen");
    expect(short).toContain(
      "5 more hidden (2 on another Space, 1 minimized, 1 in a hidden app, 1 not on screen)",
    );
    const all = (await call("desktop_windows", { all: true })).content.split("\n").slice(1);
    expect(all.map((line) => line.split(" · ").at(-1))).toEqual([
      "on another Space",
      "on another Space",
      "minimized",
      "in a hidden app",
      "not on screen",
    ]);
  });

  // Mutation: let the helper answer → «no such window» → red.
  test("an act on it says where it is and what brings it back; nobody is asked", async () => {
    const { ask, asked } = asker();
    const t = acting([away("1", "space")], ask);
    for (const [name, input] of [
      ["desktop_type", { window: "1", text: "x" }],
      ["desktop_keys", { window: "1", keys: "return" }],
      ["desktop_close", { window: "1" }],
    ] as const) {
      const r = await t.call(name, input);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("window 1 (TextEdit) is open, on another Space");
      expect(r.content).toContain("desktop_focus");
      expect(r.content).toContain("do not restart the app");
      expect(r.content).not.toContain("no such window");
      expect(r.content).not.toContain("PLANTED");
    }
    expect(asked).toEqual([]);
    expect(t.calls.filter((c) => c.op === "arm")).toEqual([]);
  });

  // Only `focus` takes the person to another Space; a picture needs no window in front.
  test("focus is sent to the helper, a look is taken where the window is", async () => {
    const { ask } = asker();
    const t = acting([away("1", "space")], ask);
    expect((await t.call("desktop_focus", { window: "1" })).content).toBe(
      "focused TextEdit (window 1)",
    );
    expect(t.sent("focus")).toEqual(["1"]);
    await t.call("desktop_shot", { window: "1" });
    expect(t.sent("shot")).toEqual(["1"]);
    expect(t.sent("focus")).toEqual(["1"]);
  });

  // The hand test of 2026-12-20: the app's other window came instead, twice, and the words
  // said «desktop_focus brings the window back». Mutation: the general words → red.
  test("a focus that did not bring it says what is there instead, and does not say «again»", async () => {
    const { ask } = asker();
    const full = { w: 1728, h: 1084, x: 0, y: 33 };
    const t = acting([away("1", "space")], ask);
    t.failFocus(() => {
      t.show([away("1", "space"), textEdit("2", { focused: true, bounds: full })]);
      return new DesktopHelperError("not_focused", "window 1 is not on the screen");
    });
    const r = await t.call("desktop_focus", { window: "1" });
    expect(r.isError).toBe(true);
    expect(r.content).toBe(
      "not done: window 1 of TextEdit is open, but macOS did not bring it back: it is on another Space; the screen shows window 2 of TextEdit (1728×1084) instead. desktop_focus will not do it: do not repeat it, and do not restart the app. Ask the user to open that window (its name is in the Window menu of TextEdit), then go on",
    );
  });

  // Mutation: let the list's own failure out → «internal» instead of where the window is → red.
  test("a focus that failed, and then no list: the words go by the list before it", async () => {
    const { ask } = asker();
    const t = acting([away("1", "space")], ask);
    t.failFocus(() => {
      t.replies({ noList: true });
      return new DesktopHelperError("not_focused", "window 1 is not on the screen");
    });
    const r = await t.call("desktop_focus", { window: "1" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("macOS did not bring it back: it is on another Space");
  });

  // The live find of 2026-12-20: «closed» for a window in full screen that stayed open.
  // Mutation: say «closed» whatever the reply → red.
  test("a close says «closed» only for a window that is gone", async () => {
    const tools = [
      ["desktop_close", { window: "1" }],
      ["desktop_keys", { window: "1", keys: "cmd+w" }],
    ] as const;
    for (const [name, input] of tools) {
      const { ask } = asker();
      const t = acting([textEdit("1")], ask);
      // Windows does not look, and says nothing about it: its words are what they were.
      for (const close of [{ closed: true }, {}]) {
        t.replies({ close });
        const r = await t.call(name, input);
        expect(r.isError).toBeUndefined();
        expect(r.content).toBe("closed TextEdit (window 1)");
      }
      t.replies({ close: { closed: false } });
      const r = await t.call(name, input);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("not closed: TextEdit (window 1) is still open");
      expect(r.content).toContain("whether to save");
      expect(r.content).toContain("do not close it again");
      // Nothing was pressed. Mutation: the words for a press → the model never closes it → red.
      t.replies({ close: { closed: false, pressed: false } });
      const none = await t.call(name, input);
      expect(none.isError).toBe(true);
      expect(none.content).toContain("its close button was not pressed");
      expect(none.content).toContain("close it again");
      expect(none.content).not.toContain("do not close it again");
    }
  });

  test("a never-capture app in front is not named, and another failure keeps its words", async () => {
    const { ask } = asker();
    const t = acting([away("1", "space")], ask, ["Vault"]);
    t.failFocus(() => {
      t.show([away("1", "space"), windowOf({ id: "9", app: "Vault", focused: true })]);
      return new DesktopHelperError("not_focused", "window 1 is not on the screen");
    });
    const vault = (await t.call("desktop_focus", { window: "1" })).content;
    expect(vault).toContain("the screen shows another app instead");
    expect(vault).not.toContain("Vault");
    t.failFocus(() => new DesktopHelperError("moved", ""));
    expect((await t.call("desktop_focus", { window: "1" })).content).toContain("moved or resized");
    // Another window kept the keyboard: this one is on the screen, so nobody must open it.
    t.failFocus(() => new DesktopHelperError("not_focused", "window 1 did not take the keyboard"));
    const kept = await t.call("desktop_focus", { window: "1" });
    expect(kept.isError).toBe(true);
    expect(kept.content).not.toContain("macOS did not bring it back");
  });

  // Mutation: refuse for the place before the rules → the place of a vault is told → red.
  test("a never-capture window is refused as ever, its place is not told", async () => {
    const { ask, asked } = asker();
    const rows = [away("v", "space", { app: "Vault", host: undefined })];
    const t = acting(rows, ask, ["Vault"]);
    for (const name of ["desktop_focus", "desktop_close", "desktop_shot"]) {
      const r = await t.call(name, { window: "v" });
      expect(r.isError).toBe(true);
      expect(r.content).not.toContain("Space");
    }
    expect((await t.call("desktop_windows", { all: true })).content).not.toContain("Vault");
    expect((await t.call("desktop_launch", { app: "Vault" })).content).toBe("launched Vault");
    expect(t.sent("focus")).toEqual([]);
    expect(asked.length).toBe(2); // the list and the launch, as before
  });

  // Mutation: look once → red.
  test("a launch waits for the first window", async () => {
    const { ask } = asker();
    let looks = 0;
    const slept: number[] = [];
    const t = acting([], ask, undefined, async (ms) => {
      slept.push(ms);
      looks += 1;
      if (looks === 3) t.show([textEdit("9")]);
    });
    expect((await t.call("desktop_launch", { app: "TextEdit" })).content).toBe(
      "launched TextEdit — on screen: 9 · window · 800×600",
    );
    expect(slept.length).toBe(3);
  });

  // Mutation: name only what is on screen → red.
  test("a launch whose window is elsewhere says so, after two seconds at most", async () => {
    const { ask } = asker();
    let waited = 0;
    const t = acting([away("7", "space"), away("8", "unknown")], ask, undefined, async (ms) => {
      waited += ms;
    });
    const r = await t.call("desktop_launch", { app: "TextEdit" });
    expect(r.content).toBe(
      "launched TextEdit — no window of it on screen, but open: 7 · 800×600 · on another Space. desktop_focus brings one back; do not restart the app",
    );
    expect(waited).toBe(2_000);
    // The id is known from here on.
    t.show([]);
    expect((await t.call("desktop_close", { window: "7" })).content).toContain(
      "window 7 (TextEdit) is gone",
    );
  });

  test("a gone id names the app's windows that are elsewhere", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1")], ask);
    await t.call("desktop_windows");
    t.show([away("2", "minimized")]);
    const gone = (await t.call("desktop_close", { window: "1" })).content;
    expect(gone).toContain("window 1 (TextEdit) is gone");
    expect(gone).toContain("2 · 800×600 · minimized");
    expect(gone).not.toContain("PLANTED");
  });

  // Windows sends no reason: its texts are what they were. Mutation: guess one → red.
  test("a helper that gives no reason keeps its words, and its acts reach it", async () => {
    const { ask } = asker();
    const t = acting([textEdit("1", { minimized: true })], ask);
    const all = (await t.call("desktop_windows", { all: true })).content;
    expect(all).toContain("· minimized");
    expect((await t.call("desktop_windows")).content).toContain(
      "1 more hidden (minimized, other Spaces or tiny) — all: true lists them",
    );
    await t.call("desktop_close", { window: "1" });
    expect(t.sent("close")).toEqual(["1"]);
  });
});

describe("the GUI-only line (OD8)", () => {
  // Mutation: drop it from either description → red.
  test("is on desktop_launch and desktop_type, and nowhere else", () => {
    const { tools } = build({ actions: true });
    const carrying = tools.filter((t) => t.description.includes(DESKTOP_GUI_ONLY));
    expect(carrying.map((t) => t.name).sort()).toEqual(["desktop_launch", "desktop_type"]);
    expect(DESKTOP_GUI_ONLY).toContain("osascript");
  });
});

describe("the bulk-files line (desktop-auto-accept D8)", () => {
  // The owner's sentence, verbatim, and in front of the model exactly when the
  // desktop group is on. Mutation: drop it from either tool → red.
  test("is on desktop_launch and desktop_type, and nowhere else", () => {
    const { tools } = build({ actions: true });
    const carrying = tools.filter((t) => t.description.includes(DESKTOP_BULK_FILES));
    expect(carrying.map((t) => t.name).sort()).toEqual(["desktop_launch", "desktop_type"]);
    expect(DESKTOP_BULK_FILES).toContain("generate the file with code");
    // The kill switch takes the whole group with it.
    const off = build({ actions: false });
    expect(off.tools.every((t) => !t.description.includes(DESKTOP_BULK_FILES))).toBe(true);
  });
});
