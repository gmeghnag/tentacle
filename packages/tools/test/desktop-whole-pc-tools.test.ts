/**
 * feat/desktop-whole-pc T4/T5 through the TOOLS (Review round 1 finding 1): the
 * offer on an app's first contact, the consent the person's pick records, the
 * actions it lends with no ask, and every way it is suspended or ended.
 */
import { describe, expect, test } from "bun:test";
import type {
  PermissionRequest,
  PermissionRequester,
  PermissionResponse,
  Tool,
  ToolContext,
} from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import {
  DesktopHelperError,
  type DesktopHelperOp,
  isBrowserLaunch,
  isNeverCaptureLaunch,
} from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const win = (id: string, app: string) => ({
  id,
  app,
  title: `${app} window`,
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: false,
  minimized: false,
});
const WINDOWS = [
  win("w-notes", "Notes"),
  win("w-mail", "Mail"),
  win("w-chrome", "Google Chrome"),
  win("w-term", "Terminal"),
  win("w-secret", "1Password"),
];
const MIN = 60_000;

function harness() {
  const state = {
    now: 1_000_000,
    local: true,
    epoch: 0,
    facts: { onConsole: true, screenLocked: false, hidIdleMs: 5_000 } as unknown,
    presenceFails: false,
    auto: true,
    /** Off: no dialog is up. On: an input that names no button is refused. */
    dialog: false,
    /** Runs while the helper refuses an input (between the two sends). */
    onRefusal: () => {},
    answer: (_req: PermissionRequest): PermissionResponse => ({ allowed: true, scope: "once" }),
  };
  const asks: PermissionRequest[] = [];
  const presenceCalls: number[] = [];
  const inputs: string[] = [];
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      if (op === "input") {
        const { choice } = args.input as { choice?: unknown };
        if (state.dialog && choice === undefined) {
          state.onRefusal();
          throw new DesktopHelperError("dialog_choice", "", {
            dialog: "",
            buttons: 2,
            presses: [{ label: "Elimina", id: "", default: false, cancel: false }],
            text: "Eliminare?",
          });
        }
        inputs.push(choice === undefined ? "input" : "pressed Elimina");
        return {};
      }
      if (op === "windows") return { windows: WINDOWS, displays: [] };
      if (op === "presence") {
        presenceCalls.push(state.now);
        if (state.presenceFails) throw new Error("bad_request");
        return state.facts;
      }
      return {};
    },
  };
  const leases = new DesktopLeases({
    now: () => state.now,
    arm: async () => ({}),
    disarm: () => {},
    schedule: () => ({}),
    unschedule: () => {},
  });
  const set = createDesktopToolset({
    backend,
    neverCapture: ["1Password"],
    leases,
    actions: true,
    now: () => state.now,
  });
  const ask: PermissionRequester = async (req) => {
    asks.push(req);
    return state.answer(req);
  };
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask,
    auto: () => state.auto,
    autoEpoch: () => state.epoch,
    local: () => state.local,
  });
  const by = (name: string): Tool<never> => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool as Tool<never>;
  };
  const ctx = (): ToolContext =>
    ({
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      env: {},
      toolCallId: "call-1",
    }) as unknown as ToolContext;
  /** Focus one window; how many asks it took. The clock moves past the presence cache. */
  const focus = async (window: string): Promise<{ asked: number; error: boolean }> => {
    state.now += 2_000;
    const before = asks.length;
    const result = await by("desktop_focus").execute({ window } as never, ctx());
    return { asked: asks.length - before, error: result.isError === true };
  };
  /** The first contact with Notes, answered «the whole computer». */
  const consent = async (minutes?: number) => {
    state.answer = (req) =>
      req.desktopWholePc === true
        ? {
            allowed: true,
            scope: "once",
            choice: "whole_pc",
            ...(minutes === undefined ? {} : { value: minutes }),
          }
        : { allowed: true, scope: "once" };
    const first = await focus("w-notes");
    state.answer = () => ({ allowed: true, scope: "once" });
    return first;
  };
  /** One key chord in a window; how many asks it took. */
  const keys = async (window: string, chord: string) => {
    state.now += 2_000;
    const before = asks.length;
    const result = await by("desktop_keys").execute({ window, keys: chord } as never, ctx());
    return { asked: asks.length - before, error: result.isError === true };
  };
  return { state, asks, inputs, presenceCalls, leases, set, by, ctx, focus, keys, consent };
}

describe("the offer (T5)", () => {
  test("an app's first contact, at this computer, offers it", async () => {
    const h = harness();
    await h.focus("w-notes");
    expect(h.asks[0]?.desktopWholePc).toBe(true);
  });

  const notOffered: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    [
      "a turn started elsewhere",
      (h) => {
        h.state.local = false;
      },
    ],
    [
      "nobody touched the Mac for over 15 min",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 16 * MIN };
      },
    ],
    [
      "no hardware input known",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: false };
      },
    ],
    [
      "a locked screen",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: true, hidIdleMs: 0 };
      },
    ],
    [
      "a helper without the op",
      (h) => {
        h.state.presenceFails = true;
      },
    ],
    [
      "a malformed reply",
      (h) => {
        h.state.facts = { onConsole: "yes" };
      },
    ],
  ];
  for (const [name, setUp] of notOffered) {
    test(`${name}: not offered, and a forged «whole_pc» opens nothing`, async () => {
      const h = harness();
      setUp(h);
      h.state.answer = () => ({ allowed: true, scope: "once", choice: "whole_pc" });
      await h.focus("w-notes");
      expect(h.asks[0]?.desktopWholePc).toBeUndefined();
      expect(h.leases.wholePcView("s1")).toBeNull();
    });
  }

  test("a browser's first contact never offers it", async () => {
    const h = harness();
    await h.focus("w-chrome");
    expect(h.asks.length).toBe(1);
    expect(h.asks[0]?.desktopWholePc).toBeUndefined();
  });
});

describe("the consent lends every app but the exclusions (T4)", () => {
  // Mutation: skip `grantWholePc` in the gate → Mail asks → red.
  test("after «the whole computer», another app runs with no ask", async () => {
    const h = harness();
    expect((await h.consent()).asked).toBe(1);
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
    expect(await h.focus("w-notes")).toEqual({ asked: 0, error: false });
    // The consent is no per-app grant: it gave Notes none of its own.
    expect(h.leases.grantView("s1")?.apps ?? []).toEqual([]);
    expect(h.set.leaseView("s1").wholePc?.expiresInMs).toBeGreaterThan(29 * MIN);
  });

  test("a browser and a terminal still ask", async () => {
    const h = harness();
    await h.consent();
    expect((await h.focus("w-chrome")).asked).toBe(1);
    expect((await h.focus("w-term")).asked).toBe(1);
  });

  test("the minutes are the person's, clamped", async () => {
    const h = harness();
    await h.consent(60);
    expect(h.leases.wholePcView("s1")?.expiresInMs).toBe(60 * MIN);
    const capped = harness();
    await capped.consent(999);
    expect(capped.leases.wholePcView("s1")?.expiresInMs).toBe(240 * MIN);
  });

  test("with no consent, an app already lent runs without asking the helper", async () => {
    const h = harness();
    h.state.answer = () => ({ allowed: true, scope: "session" });
    expect((await h.focus("w-mail")).asked).toBe(1);
    const before = h.presenceCalls.length;
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
    expect(h.presenceCalls.length).toBe(before);
  });
});

describe("suspended: kept, per-app for now (D5)", () => {
  test("a turn driven from elsewhere asks per app, then the consent comes back", async () => {
    const h = harness();
    await h.consent();
    h.state.local = false;
    expect((await h.focus("w-mail")).asked).toBe(1);
    expect(h.set.leaseView("s1").wholePc?.suspended).toBe("remote");
    h.state.local = true;
    expect((await h.focus("w-notes")).asked).toBe(0);
    expect(h.set.leaseView("s1").wholePc?.suspended).toBeUndefined();
  });

  test("idle over 15 min asks per app; input again brings it back", async () => {
    const h = harness();
    await h.consent();
    h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 15 * MIN + 1 };
    expect((await h.focus("w-mail")).asked).toBe(1);
    expect(h.set.leaseView("s1").wholePc?.suspended).toBe("idle");
    h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 15 * MIN };
    expect((await h.focus("w-notes")).asked).toBe(0);
  });

  // Review round 2 finding 2: the lease the consent opened on Mail must not
  // outlive a suspension — rule 7 («the lease's own window») is checked before
  // `lent`. Mutation: `dropWholePcLease` a no-op on suspension → Mail runs unasked → red.
  const suspensions: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    [
      "a turn driven from elsewhere",
      (h) => {
        h.state.local = false;
      },
    ],
    [
      "idle over 15 min",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 15 * MIN + 1 };
      },
    ],
  ];
  for (const [name, suspend] of suspensions) {
    test(`${name}: the window the consent lent asks again`, async () => {
      const h = harness();
      await h.consent();
      expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
      expect(h.leases.tokenOf("s1")).not.toBeNull();
      suspend(h);
      expect((await h.focus("w-mail")).asked).toBe(1);
      expect(h.leases.wholePcView("s1")?.suspended).toBeDefined();
    });
  }
});

describe("ended: the next whole-PC access needs a new consent (D5)", () => {
  const ends: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    [
      "a locked screen",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: true, hidIdleMs: 0 };
      },
    ],
    [
      "the duration ran out",
      (h) => {
        h.state.now += 31 * MIN;
      },
    ],
    [
      "auto-accept switched off and on",
      (h) => {
        h.state.epoch += 1;
      },
    ],
    [
      "the kill switch",
      (h) => h.set.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" }),
    ],
    [
      "a person's Stop on the banner",
      (h) => {
        const id = h.leases.wholePcView("s1")?.consentId ?? "";
        expect(h.set.stop("s1", id)).toBe(true);
      },
    ],
    ["auto-accept off, told by the daemon", (h) => h.set.autoOff("s1")],
    [
      "the helper saw the screen lock",
      (h) => h.set.onHelperEvent({ event: "stopped", token: "*", reason: "locked" }),
    ],
  ];
  for (const [name, end] of ends) {
    test(name, async () => {
      const h = harness();
      await h.consent();
      end(h);
      expect((await h.focus("w-mail")).asked).toBe(1);
      // Back at the Mac and unlocked: still asked, until a new consent.
      h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 0 };
      expect((await h.focus("w-notes")).asked).toBe(1);
      expect(h.leases.wholePcView("s1")).toBeNull();
    });
  }

  test("a person's input stop on a lent window ends it", async () => {
    const h = harness();
    await h.consent();
    await h.focus("w-mail");
    const token = h.leases.tokenOf("s1");
    expect(token).not.toBeNull();
    h.set.onHelperEvent({ event: "stopped", token: token ?? "", reason: "user-input" });
    expect(h.leases.wholePcView("s1")).toBeNull();
  });
});

describe("what the consent never opens", () => {
  test("a never-captured app is refused, and nobody is asked", async () => {
    const h = harness();
    await h.consent();
    expect(await h.focus("w-secret")).toEqual({ asked: 0, error: true });
    expect(await h.keys("w-secret", "enter")).toEqual({ asked: 0, error: true });
    expect(h.inputs).toEqual([]);
  });

  // fix/desktop-sheet-dialog, with the owner's rule of 18/12.
  // `enter` runs on the lease the consent opened, `cmd+d` on a one-shot of its own.
  for (const chord of ["enter", "cmd+d"]) {
    test(`${chord}, a dialog's button, auto-accept on: pressed with no ask`, async () => {
      const h = harness();
      await h.consent();
      h.state.dialog = true;
      expect(await h.keys("w-mail", chord)).toEqual({ asked: 0, error: false });
      expect(h.inputs).toEqual(["pressed Elimina"]);
    });

    test(`${chord}, auto-accept switched off before the press: asked, and only «once»`, async () => {
      const h = harness();
      await h.consent();
      h.state.dialog = true;
      h.state.onRefusal = () => {
        h.state.auto = false;
        h.state.epoch += 1;
      };
      h.state.answer = () => ({ allowed: false });
      expect((await h.keys("w-mail", chord)).asked).toBe(1);
      const ask = h.asks.at(-1);
      expect(ask?.title).toContain("Elimina");
      expect(ask?.desktopWholePc).toBeUndefined();
      expect(ask?.desktopLease).toBeUndefined();
      expect(h.inputs).toEqual([]);
    });

    // Mutation: judge only the button, not what lent the window → pressed → red.
    test(`${chord}, the consent suspended before the press: nothing is pressed`, async () => {
      const h = harness();
      await h.consent();
      h.state.dialog = true;
      h.state.onRefusal = () => {
        h.state.local = false;
      };
      expect(await h.keys("w-mail", chord)).toEqual({ asked: 0, error: true });
      expect(h.inputs).toEqual([]);
    });
  }
});

describe("a launch under the consent (D3)", () => {
  const launch = async (h: ReturnType<typeof harness>, app: string): Promise<number> => {
    h.state.now += 2_000;
    const before = h.asks.length;
    await h.by("desktop_launch").execute({ app } as never, h.ctx());
    return h.asks.length - before;
  };

  // Mutation: drop the `browserApp` flag on `desktop_launch` → Chrome is lent → red.
  test("a plain app is lent; a browser or a password manager by any spelling, and a terminal, ask", async () => {
    const h = harness();
    await h.consent();
    expect(await launch(h, "TextEdit")).toBe(0);
    const asked = [
      ...["Google Chrome", "com.google.Chrome", "/Applications/Safari.app", "Terminal"],
      ...["1Password", "com.1password.1password", "/Applications/1Password.app"],
    ];
    for (const app of asked) {
      expect([app, await launch(h, app)]).toEqual([app, 1]);
    }
  });

  test("isNeverCaptureLaunch reads names, bundle ids and paths; never a plain app", () => {
    const list = ["Bitwarden", "Keychain Access", "Passwords"];
    const ids = ["com.bitwarden.desktop", "com.apple.keychainaccess", "/x/Keychain Access.app"];
    for (const app of ["passwords", ...ids]) {
      expect([app, isNeverCaptureLaunch(app, list)]).toEqual([app, true]);
    }
    for (const app of ["TextEdit", "com.apple.Notes", "", "."]) {
      expect([app, isNeverCaptureLaunch(app, list)]).toEqual([app, false]);
    }
  });

  test("isBrowserLaunch reads names, bundle ids and paths; never a plain app", () => {
    const browsers = ["Safari", "org.mozilla.firefox", "msedge.exe", "company.thebrowser.Browser"];
    for (const app of browsers) expect([app, isBrowserLaunch(app)]).toEqual([app, true]);
    for (const app of ["TextEdit", "com.apple.Notes", "Mail"]) {
      expect([app, isBrowserLaunch(app)]).toEqual([app, false]);
    }
  });
});
