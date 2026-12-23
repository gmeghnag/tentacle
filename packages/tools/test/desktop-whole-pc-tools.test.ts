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
import { until } from "../../client/test/support/fakes.ts";
import { DesktopLeases } from "../src/desktop-leases.ts";
import {
  DESKTOP_TIMEOUT_MESSAGE,
  DesktopHelperError,
  type DesktopHelperOp,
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

interface Over {
  readonly windows?: readonly { readonly id: string; readonly app: string }[];
  /** What the helper says a `launch` argument would start. */
  readonly apps?: Readonly<Record<string, { readonly name: string; readonly identity: unknown }>>;
  readonly neverCapture?: readonly string[];
}

function harness(over: Over = {}) {
  const windows = over.windows ?? WINDOWS;
  /** The page gate's own clock: it waits for a page to stand still. */
  let page = 0;
  const state = {
    now: 1_000_000,
    local: true,
    epoch: 0,
    facts: { onConsole: true, screenLocked: false, hidIdleMs: 5_000 } as unknown,
    presenceFails: false,
    /** The next presence reads resolve with no reply at all. */
    presenceNoAnswer: false,
    /** The next presence reads time out (the link gives up). */
    presenceTimesOut: false,
    /** The next presence reads wait for their signal to abort (an Esc mid-read). */
    presenceHangs: false,
    /** A read whose turn was aborted still answers, with `facts`. */
    presenceAnswersAfterAbort: false,
    auto: true,
    /** Off: no dialog is up. On: an input that names no button is refused. */
    dialog: false,
    /** Runs while the helper refuses an input (between the two sends). */
    onRefusal: () => {},
    /** Runs when the helper takes an input (between a batch's steps). */
    onInput: () => {},
    answer: (_req: PermissionRequest): PermissionResponse => ({ allowed: true, scope: "once" }),
  };
  const asks: PermissionRequest[] = [];
  const presenceCalls: number[] = [];
  const inputs: string[] = [];
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>, signal?: AbortSignal) => {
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
        state.onInput();
        return {};
      }
      if (op === "windows") return { windows, displays: [] };
      if (op === "page") {
        page += 20;
        const app = windows.find((w) => w.id === args.window)?.app;
        return { window: args.window, app, title: "A page", pages: ["https://example.test/"] };
      }
      if (op === "resolve") return { app: over.apps?.[String(args.app)] };
      if (op === "presence") {
        presenceCalls.push(state.now);
        if (state.presenceHangs) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = (): void => {
              if (state.presenceAnswersAfterAbort) resolve();
              else reject(new Error("aborted"));
            };
            if (signal?.aborted === true) onAbort();
            else signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
        if (state.presenceNoAnswer) return undefined;
        if (state.presenceTimesOut) throw new Error(DESKTOP_TIMEOUT_MESSAGE);
        if (state.presenceFails) throw new Error("bad_request");
        return state.facts;
      }
      return {};
    },
  };
  const timers: (() => void)[] = [];
  const pending = new Set<{ readonly run: () => void; readonly at: number }>();
  const leases = new DesktopLeases({
    now: () => state.now,
    arm: async () => ({}),
    disarm: () => {},
    schedule: (run, ms) => {
      timers.push(run);
      const row = { run, at: state.now + ms };
      pending.add(row);
      return row;
    },
    unschedule: (row) => void pending.delete(row as never),
  });
  const set = createDesktopToolset({
    backend,
    neverCapture: over.neverCapture ?? ["1Password"],
    leases,
    actions: true,
    now: () => state.now,
    elapsed: () => page,
    sleep: async (ms) => {
      page += ms;
    },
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
  /** Time passes and nobody uses the desktop tools: the due timers run. */
  const wait = async (ms: number) => {
    const end = state.now + ms;
    for (;;) {
      const next = [...pending].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      pending.delete(next);
      state.now = Math.max(state.now, next.at);
      next.run();
      await settle();
    }
    state.now = end;
  };
  return {
    ...{ state, asks, inputs, presenceCalls, timers, pending, leases, set },
    ...{ by, ctx, focus, keys, consent, wait },
  };
}
/** Every pending read of the fake helper (they all answer at once). */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// D7: what the bar and the phone show is true with no desktop action to say it.
describe("the consent as it is shown, between two actions", () => {
  const PRESENCE = { event: "presence", token: "*" } as const;
  const shown = (h: ReturnType<typeof harness>) => h.set.leaseView("s1").wholePc;
  /** A person whose last key was at `at`: the idle time grows by itself. */
  const lastKey = (h: ReturnType<typeof harness>, at: number) => {
    h.state.facts = {
      onConsole: true,
      screenLocked: false,
      get hidIdleMs() {
        return h.state.now - at;
      },
    };
  };

  // Mutations: no timer for the limit → never paused; a short fixed one → the count.
  test("it pauses when the 15 minutes are over, with one read and no polling", async () => {
    const h = harness();
    lastKey(h, h.state.now);
    await h.consent(120);
    const start = h.state.now;
    lastKey(h, start);
    await h.wait(14 * MIN);
    expect(shown(h)?.suspended).toBeUndefined();
    // Touched a minute ago: the read at the old limit finds the person, and waits on.
    lastKey(h, h.state.now - MIN);
    const reads = h.presenceCalls.length;
    await h.wait(13 * MIN);
    expect(shown(h)?.suspended).toBeUndefined();
    await h.wait(2 * MIN);
    expect(shown(h)?.suspended).toBe("idle");
    expect(h.presenceCalls.length - reads).toBe(2);
    // Paused: nothing is asked of the helper until it speaks.
    await h.wait(30 * MIN);
    expect(h.presenceCalls.length - reads).toBe(2);
    lastKey(h, h.state.now);
    h.set.onHelperEvent(PRESENCE);
    await settle();
    expect(shown(h)).toMatchObject({ consentId: expect.any(String) });
    expect(shown(h)?.suspended).toBeUndefined();
    expect(h.asks.length).toBe(1);
  });

  test("news with no consent standing asks the helper nothing", async () => {
    const h = harness();
    h.set.onHelperEvent(PRESENCE);
    await settle();
    expect(h.presenceCalls).toEqual([]);
  });

  test("news during a read is one more read, and the last facts win", async () => {
    const h = harness();
    await h.consent();
    h.state.facts = { onConsole: false, screenLocked: false, hidIdleMs: 0 };
    h.set.onHelperEvent(PRESENCE);
    h.set.onHelperEvent(PRESENCE);
    h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 0 };
    await settle();
    expect(shown(h)?.suspended).toBeUndefined();
  });

  test("a read that gives no facts keeps the facts known before, and is tried again a minute later", async () => {
    const h = harness();
    await h.consent();
    h.state.presenceFails = true;
    h.set.onHelperEvent(PRESENCE);
    await settle();
    // Not «nobody here»: the helper's silence is not a fact about the person.
    expect(shown(h)?.suspended).toBeUndefined();
    const reads = h.presenceCalls.length;
    h.state.presenceFails = false;
    await h.wait(MIN);
    expect(h.presenceCalls.length).toBe(reads + 1);
    expect(shown(h)?.suspended).toBeUndefined();
  });

  test("a read that gives no facts does not make the facts before it fresh", async () => {
    const h = harness();
    await h.consent();
    h.state.now += 2_000;
    h.state.presenceFails = true;
    h.set.onHelperEvent(PRESENCE);
    await settle();
    h.state.presenceFails = false;
    const reads = h.presenceCalls.length;
    // The failed read is not a fresh read: the next action asks the helper.
    await h.by("desktop_focus").execute({ window: "w-mail" } as never, h.ctx());
    expect(h.presenceCalls.length).toBe(reads + 1);
  });

  test("an Esc during a presence read keeps the facts known before, not «Nobody at the PC»", async () => {
    const h = harness();
    await h.consent();
    h.state.now += 2_000;
    h.state.presenceHangs = true;
    const abort = new AbortController();
    const before = h.presenceCalls.length;
    const running = h.by("desktop_focus").execute({ window: "w-mail" } as never, {
      ...h.ctx(),
      signal: abort.signal,
    });
    await until(() => h.presenceCalls.length > before);
    abort.abort();
    await running;
    // The aborted action does not re-judge the consent: no flash of «idle».
    expect(h.set.leaseView("s1").wholePc?.suspended).toBeUndefined();
    h.state.presenceHangs = false;
    // The turn's end reports its origin, as `HostedSession.tellTurnOrigin` does.
    h.set.turnOrigin("s1", false);
    expect(h.set.leaseView("s1").wholePc?.suspended).toBeUndefined();
  });

  test("an Esc during a read that still answers keeps the facts from before the read", async () => {
    const h = harness();
    await h.consent();
    h.state.now += 2_000;
    // The late answer would say nobody is there.
    h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 20 * MIN };
    h.state.presenceHangs = true;
    h.state.presenceAnswersAfterAbort = true;
    const abort = new AbortController();
    const before = h.presenceCalls.length;
    const running = h.by("desktop_focus").execute({ window: "w-mail" } as never, {
      ...h.ctx(),
      signal: abort.signal,
    });
    await until(() => h.presenceCalls.length > before);
    abort.abort();
    await running;
    h.state.presenceHangs = false;
    // The turn's end reports its origin, as `HostedSession.tellTurnOrigin` does.
    h.set.turnOrigin("s1", false);
    expect(h.set.leaseView("s1").wholePc?.suspended).toBeUndefined();
  });

  test("a turn started elsewhere pauses it while it runs; a locked screen and the expiry end it", async () => {
    const h = harness();
    await h.consent(15);
    h.set.turnOrigin("s1", true);
    expect(shown(h)?.suspended).toBe("remote");
    h.set.turnOrigin("s1", false);
    expect(shown(h)).toBeDefined();
    expect(shown(h)?.suspended).toBeUndefined();
    h.state.facts = { onConsole: true, screenLocked: true, hidIdleMs: 0 };
    h.set.onHelperEvent(PRESENCE);
    await settle();
    expect(shown(h)).toBeUndefined();

    h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 0 };
    await h.consent(15);
    await h.wait(15 * MIN);
    expect(shown(h)).toBeUndefined();
  });

  // Mutation: no look at the grant → `▣` for someone who has left → red.
  test("answered long after the offer, by someone who is not there: paused from the start", async () => {
    const h = harness();
    h.state.answer = () => {
      h.state.now += 20 * MIN;
      h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 20 * MIN };
      return { allowed: true, scope: "once", choice: "whole_pc" };
    };
    await h.focus("w-notes");
    await settle();
    expect(shown(h)?.suspended).toBe("idle");
  });
});

// Review round 11, finding 1: the facts a failed read keeps are for the bar.
// They are no evidence for THIS action, so it asks and nothing is lent.
describe("a presence read that fails never lends the whole computer", () => {
  const modes: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    [
      "answers nothing",
      (h) => {
        h.state.presenceNoAnswer = true;
      },
    ],
    [
      "throws",
      (h) => {
        h.state.presenceFails = true;
      },
    ],
    [
      "times out",
      (h) => {
        h.state.presenceTimesOut = true;
      },
    ],
    [
      "answers without facts",
      (h) => {
        h.state.facts = {};
      },
    ],
  ];
  for (const [name, fail] of modes) {
    test(`known good facts are kept, the next read ${name}, and the person is asked`, async () => {
      const h = harness();
      await h.consent();
      expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
      fail(h);
      h.state.answer = () => ({ allowed: false });
      const denied = await h.focus("w-mail");
      expect(denied).toEqual({ asked: 1, error: true });
      expect(h.inputs).toEqual([]);
      // Nothing was lent: the lease the consent opened is gone, and the bar
      // keeps the good facts.
      expect(h.leases.tokenOf("s1")).toBeNull();
      expect(h.set.leaseView("s1").wholePc).toBeDefined();
      expect(h.set.leaseView("s1").wholePc?.suspended).toBeUndefined();
    });
  }

  test("a good read afterwards works as before", async () => {
    const h = harness();
    await h.consent();
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
    h.state.presenceFails = true;
    h.state.answer = () => ({ allowed: false });
    expect(await h.focus("w-mail")).toEqual({ asked: 1, error: true });
    h.state.presenceFails = false;
    h.state.answer = () => ({ allowed: true, scope: "once" });
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
  });
});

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

  // browser-asks-simplify D7: a browser is an ordinary app for the desktop.
  test("a browser's first contact offers it, like any app's", async () => {
    const h = harness();
    await h.focus("w-chrome");
    expect(h.asks.length).toBe(1);
    expect(h.asks[0]?.desktopWholePc).toBe(true);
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

  // browser-asks-simplify D7. Mutation: put back `window.browser` in `ordinaryApp` → red.
  test("a terminal still asks; a browser is lent like any app", async () => {
    const h = harness();
    await h.consent();
    expect((await h.focus("w-chrome")).asked).toBe(0);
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

  // Review round 4, medium 2 and 3: judged by what would START, not by what was typed.
  // Mutations, each red: judge the typed name alone; drop `neverCaptureApp`. A
  // browser is lent like any app (browser-asks-simplify D7).
  const APPS = {
    TextEdit: { name: "TextEdit", identity: { id: "com.apple.TextEdit", file: "TextEdit" } },
    "org.mozilla.thunderbird": {
      name: "Thunderbird",
      identity: { id: "org.mozilla.thunderbird", file: "Thunderbird" },
    },
    "com.duckduckgo.macos.browser": {
      name: "DuckDuckGo",
      identity: { id: "com.duckduckgo.macos.browser", file: "DuckDuckGo" },
    },
    "/Applications/Nuovo.app": {
      name: "Nuovo",
      identity: { id: "org.example.nuovo", file: "Nuovo", web: true },
    },
    Terminale: { name: "Terminale", identity: { id: "com.apple.Terminal", file: "Terminal" } },
    "me.proton.pass.electron": {
      name: "Proton Pass",
      identity: { id: "me.proton.pass.electron", file: "Proton Pass" },
    },
    "in.sinew.Enpass-Desktop": {
      name: "Enpass",
      identity: { id: "in.sinew.Enpass-Desktop", file: "Enpass" },
    },
    Password: { name: "Password", identity: { id: "com.apple.Passwords", file: "Passwords" } },
  };
  const neverCapture = ["me.proton.pass.electron", "Enpass", "com.apple.Passwords"];

  test("a plain app or a browser is lent; a terminal and a password manager ask, in any spelling", async () => {
    const h = harness({ apps: APPS, neverCapture });
    await h.consent();
    for (const app of Object.keys(APPS).slice(0, 4)) {
      expect([app, await launch(h, app)]).toEqual([app, 0]);
    }
    for (const app of Object.keys(APPS).slice(4)) {
      expect([app, await launch(h, app)]).toEqual([app, 1]);
      // «Allow once»: the next time asks again.
      expect([app, await launch(h, app)]).toEqual([app, 1]);
      expect(h.asks.at(-1)?.desktopWholePc).toBeUndefined();
    }
  });

  test("the typed name counts too, when the helper finds no such app", async () => {
    const h = harness();
    await h.consent();
    for (const app of ["Terminal", "1Password"]) {
      expect([app, await launch(h, app)]).toEqual([app, 1]);
    }
  });
});

// Review round 4, high 1: a Mac that is not in English. Mutation: leave the identity out
// of `windowNames` → «Terminale» is typed into and «Password» is read, unasked → red.
describe("the consent knows an app by its identity, not by its name on screen", () => {
  const named = (id: string, app: string, identity: unknown, host?: unknown) => ({
    ...win(id, app),
    identity,
    ...(host === undefined ? {} : { host }),
  });
  const windows = [
    named("w-notes", "Note", { id: "com.apple.Notes", file: "Notes" }),
    named("w-mail", "Posta", { id: "com.apple.mail", file: "Mail" }),
    named("w-term", "Terminale", { id: "com.apple.Terminal", file: "Terminal" }),
    named("w-ja", "ターミナル", { id: "com.apple.Terminal", file: "Terminal" }),
    named("w-pass", "Password", { id: "com.apple.Passwords", file: "Passwords" }),
    named("w-web", "Nuovo", { id: "org.example.nuovo", file: "Nuovo", web: true }),
    named("w-none", "Cosa", {}),
    named(
      "w-panel",
      "Pannello",
      { id: "com.apple.appkit.xpc.openAndSavePanelService", file: "Panel" },
      { app: "Password", identity: { id: "com.apple.Passwords", file: "Passwords" } },
    ),
  ];
  const on = async () => {
    const h = harness({ windows, neverCapture: ["com.apple.Passwords"] });
    expect((await h.consent()).asked).toBe(1);
    // The consent stands: an ordinary app is lent under its Italian name.
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
    return h;
  };

  test("«Terminale» and «ターミナル» ask, every time; a browser on no list is lent", async () => {
    const h = await on();
    expect(await h.focus("w-web")).toEqual({ asked: 0, error: false });
    for (const id of ["w-term", "w-ja", "w-term"]) {
      expect([id, await h.focus(id)]).toEqual([id, { asked: 1, error: false }]);
      expect((await h.keys(id, "y")).asked).toBe(1);
      expect(h.asks.at(-1)?.desktopWholePc).toBeUndefined();
    }
  });

  test("«Password», its panel and an app nobody can identify: refused, nobody asked", async () => {
    const h = await on();
    for (const id of ["w-pass", "w-panel", "w-none"]) {
      expect([id, await h.focus(id)]).toEqual([id, { asked: 0, error: true }]);
      expect(await h.keys(id, "y")).toEqual({ asked: 0, error: true });
    }
    expect(h.inputs).toEqual([]);
  });
});

// Review round 4, low 7. The consent is judged by the wall clock, so with the clock set
// back only the timer ends it on time. Mutation: no timer → still lent → red.
test("the clock set back during a consent does not make it longer", () => {
  let now = 10 * 60 * MIN;
  const timers: { readonly run: () => void; readonly ms: number }[] = [];
  const leases = new DesktopLeases({
    now: () => now,
    arm: async () => ({}),
    disarm: () => {},
    schedule: (run, ms) => timers.push({ run, ms }),
    unschedule: () => {},
  });
  leases.grantWholePc("s1", 15);
  expect(timers.map((t) => t.ms)).toEqual([15 * MIN]);
  // 15 real minutes later, on a clock that says only one has passed.
  now += MIN;
  expect(leases.useWholePc("s1", { present: true })).toBe(true);
  for (const timer of timers) timer.run();
  expect(leases.useWholePc("s1", { present: true })).toBe(false);
  expect(leases.wholePcView("s1")).toBeNull();
});

// Review round 5, finding 2. A helper that dies hears nothing more: a lock or ⌃⌥⎋
// reaches nobody, so no consent may outlive it, armed or not.
test("a helper that exits with nothing armed ends every consent", () => {
  const leases = new DesktopLeases({
    now: () => 1_000_000,
    arm: async () => ({}),
    disarm: () => {},
    schedule: () => ({}),
    unschedule: () => {},
  });
  leases.grantWholePc("s1", 15);
  leases.grantWholePc("s2", 15);
  leases.helperExited();
  expect(leases.wholePcView("s1")).toBeNull();
  expect(leases.wholePcView("s2")).toBeNull();
  expect(leases.hasWholePc("s1")).toBe(false);
});

// Round 10, finding 3: a session's end takes its consent, its timers and its
// turn origin, and leaves every other session of the daemon alone.
test("a session that ends loses its consent, its timers and its origin; another session keeps its own", async () => {
  const h = harness();
  await h.consent();
  h.leases.grantWholePc("s2", 60);
  h.set.turnOrigin("s1", true);
  h.set.turnOrigin("s2", true);
  h.set.sessionEnded("s1");
  expect(h.leases.wholePcView("s1")).toBeNull();
  expect(h.leases.wholePcSessions()).toEqual(["s2"]);
  expect(h.set.leaseView("s1").wholePc).toBeUndefined();
  expect(h.set.leaseView("s2").wholePc).toBeDefined();
  // The same id again: no memory of «started elsewhere». A helper event
  // re-judges the new consent from the facts, without reporting an origin.
  h.leases.grantWholePc("s1", 15);
  h.set.onHelperEvent({ event: "presence", token: "*" });
  await settle();
  expect(h.set.leaseView("s1").wholePc?.suspended).toBeUndefined();
  h.set.sessionEnded("s1");
  h.set.sessionEnded("s2");
  // The consent timers and the one shared lapse timer are all gone.
  expect(h.pending.size).toBe(0);
});

// Review round 5, finding 6: the lease the consent opened ends with it, whatever ended it.
describe("the lease the consent opened ends with the consent", () => {
  const ends: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    ["an explicit end", (h) => h.leases.endWholePc("s1")],
    [
      "the duration running out",
      (h) => {
        h.state.now += 31 * MIN;
        expect(h.leases.useWholePc("s1", { present: true })).toBe(false);
      },
    ],
  ];
  for (const [name, end] of ends) {
    test(name, async () => {
      const h = harness();
      await h.consent();
      expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
      expect(h.leases.tokenOf("s1")).not.toBeNull();
      end(h);
      expect(h.leases.tokenOf("s1")).toBeNull();
    });
  }
});

// Review round 5, finding 3: what the person allowed by itself is judged by the app's
// identity, as the decision judges it, never by its name.
describe("a suspension drops only the lease the consent lent", () => {
  const named = (id: string, app: string, identity?: unknown) => ({
    ...win(id, app),
    ...(identity === undefined ? {} : { identity }),
  });
  const windows = [
    named("w-notes", "Notes", { id: "com.apple.Notes", file: "Notes" }),
    named("w-mail", "Mail", { id: "com.apple.mail", file: "Mail" }),
    named("w-plain", "Mail"),
    named("w-other", "Mail", { id: "org.example.mail", file: "Mail" }),
  ];
  const remote = { present: false, why: "remote" } as const;

  test("an app the person allowed by itself keeps its lease", async () => {
    const h = harness({ windows });
    // The person allows Mail alone, for the session; then gives the consent on Notes.
    h.state.answer = () => ({ allowed: true, scope: "session" });
    await h.focus("w-mail");
    await h.consent();
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
    expect(h.leases.tokenOf("s1")).not.toBeNull();
    expect(h.leases.useWholePc("s1", remote)).toBe(false);
    expect(h.leases.tokenOf("s1")).not.toBeNull();
  });

  test("a grant held by name does not spare another app of that name", async () => {
    const h = harness({ windows });
    h.state.answer = () => ({ allowed: true, scope: "session" });
    await h.focus("w-plain");
    await h.consent();
    expect(await h.focus("w-other")).toEqual({ asked: 0, error: false });
    expect(h.leases.tokenOf("s1")).not.toBeNull();
    expect(h.leases.useWholePc("s1", remote)).toBe(false);
    expect(h.leases.tokenOf("s1")).toBeNull();
  });
});

// Review round 5, finding 4. A batch is ONE decision, so a pause of the consent has to
// stop it before its next step, in words that name the pause.
describe("a pause stops a desktop_do that is running", () => {
  const batch = {
    window: "w-mail",
    steps: [
      { do: "keys", keys: "a" },
      { do: "keys", keys: "b" },
      { do: "keys", keys: "c" },
    ],
    look: "none",
  };
  const pauses: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    [
      "words from the phone",
      (h) => {
        h.state.local = false;
      },
    ],
    [
      "15 minutes of no input",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 15 * MIN + 1 };
      },
    ],
  ];
  for (const [name, pause] of pauses) {
    test(name, async () => {
      const h = harness();
      await h.consent();
      h.state.onInput = () => {
        h.state.onInput = () => {};
        h.state.now += 2_000;
        pause(h);
      };
      const result = await h.by("desktop_do").execute(batch as never, h.ctx());
      expect(h.inputs.length).toBe(1);
      expect(result.content).toContain("did 1 of 3");
      expect(result.content).toContain("paused");
      expect(result.content).not.toContain("stopped by the user");
    });
  }

  test("a batch the person's own grant covers goes on", async () => {
    const h = harness();
    h.state.answer = () => ({ allowed: true, scope: "session" });
    await h.focus("w-mail");
    await h.consent();
    h.state.onInput = () => {
      h.state.onInput = () => {};
      h.state.now += 2_000;
      h.state.local = false;
    };
    const result = await h.by("desktop_do").execute(batch as never, h.ctx());
    expect(h.inputs.length).toBe(3);
    expect(result.content).toContain("did 3 of 3");
  });
});

// Round 6, finding 1: what the person approved stays approved while the consent is
// paused. Only a batch the consent lent (no ask) is judged again between its steps.
describe("a batch the person approved runs whole under a paused consent", () => {
  const batch = {
    window: "w-mail",
    steps: [
      { do: "keys", keys: "a" },
      { do: "keys", keys: "b" },
      { do: "keys", keys: "c" },
    ],
    look: "none",
  };
  const pauses: readonly (readonly [string, (h: ReturnType<typeof harness>) => void])[] = [
    [
      "a turn from the phone",
      (h) => {
        h.state.local = false;
      },
    ],
    [
      "15 minutes idle",
      (h) => {
        h.state.facts = { onConsole: true, screenLocked: false, hidIdleMs: 15 * MIN + 1 };
      },
    ],
  ];
  const approvals: readonly (readonly [string, PermissionResponse])[] = [
    ["Allow once", { allowed: true, scope: "once" }],
    ["Allow for this window", { allowed: true, scope: "once", choice: "lease" }],
    ["Allow for the app", { allowed: true, scope: "session" }],
  ];
  for (const [pauseName, pause] of pauses) {
    for (const [approvalName, approval] of approvals) {
      test(`${pauseName}, ${approvalName}`, async () => {
        const h = harness();
        await h.consent();
        pause(h);
        h.state.now += 2_000;
        h.state.answer = () => approval;
        const result = await h.by("desktop_do").execute(batch as never, h.ctx());
        expect(h.asks.length).toBe(2);
        expect(h.inputs.length).toBe(3);
        expect(result.content).toContain("did 3 of 3");
      });
    }
  }
});

// Round 6, finding 2: the words for a batch cut short are the true reason.
describe("a batch cut short says why", () => {
  const batch = {
    window: "w-mail",
    steps: [
      { do: "keys", keys: "a" },
      { do: "keys", keys: "b" },
    ],
    look: "none",
  };
  const cases: readonly (readonly [string, (h: ReturnType<typeof harness>) => void, string])[] = [
    [
      "the lease's time ran out",
      (h) => {
        const expire = h.timers.at(-1);
        expire?.();
      },
      "time ran out",
    ],
    [
      "auto-accept turned off",
      (h) => {
        h.state.epoch += 1;
      },
      "auto-accept was turned off",
    ],
  ];
  for (const [name, cut, words] of cases) {
    test(name, async () => {
      const h = harness();
      await h.consent();
      h.state.onInput = () => {
        h.state.onInput = () => {};
        h.state.now += 2_000;
        cut(h);
      };
      const result = await h.by("desktop_do").execute(batch as never, h.ctx());
      expect(h.inputs.length).toBe(1);
      expect(result.content).toContain(words);
      expect(result.content).not.toContain("stopped by the user");
    });
  }
});

// Owner, 2026-12-19: a site installed as an app asks at its first contact under the
// consent, without «Whole computer»; after the person's answer it is an ordinary app.
describe("a site installed as an app (read from its bundle, never from a name)", () => {
  const named = (id: string, app: string, identity: unknown) => ({
    ...win(id, app),
    identity,
  });
  const SITE = { id: "x.app.abcdef", file: "Whatever", site: true };
  const windows = [
    named("w-notes", "Note", { id: "com.apple.Notes", file: "Notes" }),
    named("w-mail", "Posta", { id: "com.apple.mail", file: "Mail" }),
    named("w-site", "Qualsiasi", SITE),
    named("w-vault", "Cassaforte", { id: "x.app.vault", file: "Vault", site: true }),
    // Windows: the window's process is the browser's own, so it IS a browser there.
    named("w-win", "Docs", { file: "chrome" }),
  ];
  const on = async () => {
    const h = harness({
      windows,
      neverCapture: ["x.app.vault"],
      apps: { Sito: { name: "Qualsiasi", identity: SITE }, Mail: { name: "Posta", identity: {} } },
    });
    expect((await h.consent()).asked).toBe(1);
    expect(await h.focus("w-mail")).toEqual({ asked: 0, error: false });
    return h;
  };

  test("its first contact asks, with no «Whole computer» in it", async () => {
    const h = await on();
    expect(await h.focus("w-site")).toEqual({ asked: 1, error: false });
    expect(h.asks.at(-1)?.desktopWholePc).toBeUndefined();
  });

  test("Allow once covers that act only", async () => {
    const h = await on();
    h.state.answer = () => ({ allowed: true, scope: "once" });
    expect((await h.keys("w-site", "y")).asked).toBe(1);
    expect((await h.keys("w-site", "y")).asked).toBe(1);
  });

  test("allowed for the app, it goes on without asking, like any app", async () => {
    const h = await on();
    h.state.answer = () => ({ allowed: true, scope: "session" });
    expect((await h.focus("w-site")).asked).toBe(1);
    h.state.answer = () => ({ allowed: true, scope: "once" });
    expect((await h.keys("w-site", "y")).asked).toBe(0);
    expect((await h.focus("w-site")).asked).toBe(0);
  });

  // A look (here the tree; the shot takes the same window decision) asks too.
  test("a look asks too", async () => {
    const h = await on();
    const before = h.asks.length;
    await h.by("desktop_tree").execute({ window: "w-site" } as never, h.ctx());
    expect(h.asks.length - before).toBe(1);
    expect(h.asks.at(-1)?.desktopWholePc).toBeUndefined();
  });

  test("launch asks, and an ordinary app's launch does not", async () => {
    const h = await on();
    const launch = async (app: string) => {
      state(h).now += 2_000;
      const before = h.asks.length;
      await h.by("desktop_launch").execute({ app } as never, h.ctx());
      return h.asks.length - before;
    };
    expect(await launch("Sito")).toBe(1);
    expect(h.asks.at(-1)?.desktopWholePc).toBeUndefined();
    expect(await launch("Mail")).toBe(0);
  });

  test("a vault in neverCapture stays refused, nobody asked", async () => {
    const h = await on();
    expect(await h.focus("w-vault")).toEqual({ asked: 0, error: true });
  });

  // browser-asks-simplify D7: the browser's own window is an ordinary app's.
  test("on Windows its window is the browser's own: lent like any app", async () => {
    const h = await on();
    expect(await h.focus("w-win")).toEqual({ asked: 0, error: false });
  });

  test("an older helper (no `site`) means an ordinary app: lent, as today", async () => {
    const h = harness({
      windows: [
        named("w-notes", "Note", { id: "com.apple.Notes", file: "Notes" }),
        named("w-old", "Qualsiasi", { id: "x.app.abcdef", file: "Whatever" }),
      ],
    });
    await h.consent();
    expect(await h.focus("w-old")).toEqual({ asked: 0, error: false });
  });
});
const state = (h: { readonly state: { now: number } }) => h.state;
