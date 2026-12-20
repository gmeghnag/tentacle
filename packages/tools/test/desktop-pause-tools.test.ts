/**
 * feat/desktop-person-pause T3: the tools under a pause. An op cut by the
 * person's input waits for their answer whichever of the op's reply and the
 * helper's `stopped` event comes first; a resume never re-runs the op; a call
 * started while paused waits, and an acting one never acts after the resume.
 */
import { describe, expect, test } from "bun:test";
import type { PermissionRequester, Tool, ToolContext } from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import { DESKTOP_ASKING_MS, type DesktopAsking, createDesktopToolset } from "../src/desktop.ts";

const PHONE = { kind: "device", deviceId: "dev-1" } as const;
const notes = {
  id: "w-notes",
  app: "Notes",
  title: "Notes — scratch",
  bounds: { x: 100, y: 200, w: 800, h: 600 },
  focused: true,
  minimized: false,
};

/** Poll the very condition the next step reads; throw on timeout (AGENTS §9). */
async function until(cond: () => boolean, ms = 2_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("until: timed out");
    await Bun.sleep(1);
  }
}

function harness() {
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const arms: DesktopArm[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const io: { onInput?: (args: Record<string, unknown>) => Promise<unknown> } = {};
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "windows") return { windows: [notes], displays: [] };
      if (op === "input" && io.onInput !== undefined) return io.onInput(args);
      return {};
    },
  };
  const leases = new DesktopLeases({
    now: () => 0,
    arm: (arm) => {
      arms.push(arm);
      return backend.call("arm", { ...arm });
    },
    disarm: (token) => {
      void backend.call("disarm", { token });
    },
    token: () => `tok-${arms.length + 1}`,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    unschedule: (handle) => {
      (handle as { live: boolean }).live = false;
    },
    pause: { show: () => {}, clear: () => {} },
  });
  const set = createDesktopToolset({
    backend,
    neverCapture: [],
    leases,
    actions: true,
    now: () => 0,
  });
  const ask: PermissionRequester = async (req) =>
    ({ allowed: true, ...(req.desktopLease === true ? { choice: "lease" } : {}) }) as never;
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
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
  const inputs = () => calls.filter((c) => c.op === "input");
  const personInput = (token: string) =>
    set.onHelperEvent({ event: "stopped", token, reason: "user-input", input: "pointer" });
  const resume = () => {
    const view = leases.pauseView("s1");
    if (view === null) throw new Error("not paused");
    return set.answerPause("s1", view.pauseId, "resume", PHONE);
  };
  /** One action that opens the lease (asked once). Returns its token. */
  const opened = async (): Promise<string> => {
    await by("desktop_type").execute({ window: "w-notes", text: "one" } as never, ctx());
    const token = leases.tokenOf("s1");
    if (token === null) throw new Error("no lease");
    return token;
  };
  return { calls, timers, io, leases, set, by, ctx, inputs, personInput, resume, opened };
}

const type = (h: ReturnType<typeof harness>, text: string) =>
  h.by("desktop_type").execute({ window: "w-notes", text } as never, h.ctx());

describe("an op cut by the person's input (T3)", () => {
  test("event AFTER the reply: the call waits, a device resume → re-observe, no re-run", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.inputs().length === 2);
    h.personInput(token);
    await until(() => h.leases.pauseView("s1") !== null);
    expect(h.leases.isRevoked("s1", "t1")).toBe(false);
    expect((await h.resume()).ok).toBe(true);
    const result = await pending;
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("interrupted, may be partial");
    expect(result.content).toContain("(pointer)");
    expect(result.content).toContain("desktop_shot");
    expect(h.inputs().length).toBe(2);
    // The lease is re-armed with a NEW token: the next action runs unasked.
    expect(h.leases.tokenOf("s1")).not.toBe(token);
  });

  test("event BEFORE the reply: the same", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      h.personInput(token);
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.leases.pauseView("s1") !== null);
    await h.resume();
    const result = await pending;
    expect(result.content).toContain("interrupted, may be partial");
    expect(h.inputs().length).toBe(2);
  });

  test("no event within the deadline → today's stopped error (lease closed, turn revoked)", async () => {
    const h = harness();
    await h.opened();
    h.io.onInput = async () => {
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.timers.some((t) => t.live && t.ms === 2_000));
    for (const t of h.timers.filter((x) => x.live && x.ms === 2_000)) t.run();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content).toContain("stopped by the user");
    expect(h.leases.pauseView("s1")).toBeNull();
    expect(h.leases.isRevoked("s1", "t1")).toBe(true);
  });

  test("a Stop answer → the waiting call gets today's stopped error", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      h.personInput(token);
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.leases.pauseView("s1") !== null);
    const view = h.leases.pauseView("s1");
    await h.set.answerPause("s1", view?.pauseId ?? "", "stop", null);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(h.leases.isRevoked("s1", "t1")).toBe(true);
  });
});

// feat/desktop-whole-pc: a text cut short says how much went in, whoever cut it.
describe("a text cut short says how far it got", () => {
  const text = `${"a".repeat(40)}the rest of it`;
  const soFar = 'typed the first 40 of 54 characters; the rest starts with "the rest of it"';
  const cut = (h: ReturnType<typeof harness>, token: string) => {
    h.io.onInput = async () => {
      h.personInput(token);
      throw new DesktopHelperError("stopped", "", undefined, 40);
    };
  };

  // Mutation: drop the count from the resumed pause → red.
  test("a pause, then Resume", async () => {
    const h = harness();
    cut(h, await h.opened());
    const pending = type(h, text);
    await until(() => h.leases.pauseView("s1") !== null);
    await h.resume();
    const result = await pending;
    expect(result.content).toContain(soFar);
    expect(result.content).toContain("NOT retried");
    expect(result.content).not.toContain("may be partial");
  });

  // Mutation: drop the count from the stopped error → red.
  test("a Stop", async () => {
    const h = harness();
    cut(h, await h.opened());
    const pending = type(h, text);
    await until(() => h.leases.pauseView("s1") !== null);
    await h.set.answerPause("s1", h.leases.pauseView("s1")?.pauseId ?? "", "stop", null);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content).toBe(`interrupted: stopped by the user (stopped); ${soFar}`);
  });

  test("a desktop_do step: a pause and a Stop", async () => {
    for (const answer of ["resume", "stop"] as const) {
      const h = harness();
      h.io.onInput = async (args) => {
        h.personInput(String(args.token));
        throw new DesktopHelperError("stopped", "", undefined, 40);
      };
      const pending = h
        .by("desktop_do")
        .execute(
          { window: "w-notes", steps: [{ do: "type", text }], look: "none" } as never,
          h.ctx(),
        );
      await until(() => h.leases.pauseView("s1") !== null);
      const id = h.leases.pauseView("s1")?.pauseId ?? "";
      await h.set.answerPause("s1", id, answer, answer === "stop" ? null : PHONE);
      const { content } = await pending;
      expect(content).toContain(soFar);
      expect(content).toContain(answer === "stop" ? "1 ✗ interrupted: stopped" : "1 ⏸ interrupted");
    }
  });
});

describe("what typing leaves out at the start is said", () => {
  const says = 'typing never presses Return. To press it, use desktop_keys "return"';
  const typed = async (text: string, leftOut: number) => {
    const h = harness();
    h.io.onInput = async () => ({ leftOut });
    return type(h, text);
  };

  // Mutation: answer "typed 7 characters" as before → red.
  test("desktop_type counts what went in, and says the rest", async () => {
    const result = await typed("\n\nhello", 2);
    expect(result.isError).toBeUndefined();
    expect(result.content).toStartWith("typed 5 characters into Notes (window w-notes)");
    expect(result.content).toContain(`the 2 newlines at its start were left out: ${says}`);
    expect(result.content).toContain("do not write the rest again");
    expect(result.content).toContain("at the END of the text before");
  });

  // docs/fix/desktop-hand-test.md, b. Mutation: the plain answer → the model forgets the
  // blank line and writes everything again (14 runs of 20) → red.
  test("a piece of a long text says that the next one goes on the same line; a field does not", async () => {
    const piece = `1. ${"word ".repeat(60).trim()}`;
    const plain = await type(harness(), piece);
    expect(plain.content).toContain("goes on the same line");
    // In a chat Return sends: the words name no key. Mutation: «press return return» → red.
    expect(plain.content).not.toContain('"return');
    expect(plain.content).toContain("Return sends");
    const ended = await type(harness(), `${piece}\n\n`);
    expect(ended.content).toBe(`typed ${piece.length + 2} characters into Notes (window w-notes)`);
  });

  test("a text of nothing else typed nothing: an error, not «typed 0»", async () => {
    const result = await typed("\n", 1);
    expect(result.isError).toBe(true);
    expect(result.content).toBe(
      `typed nothing into Notes (window w-notes): the newline at its start was left out: ${says}`,
    );
  });

  test("a whole text says nothing more", async () => {
    const h = harness();
    expect((await type(h, "hello")).content).toBe("typed 5 characters into Notes (window w-notes)");
  });

  // LOW 3: the name field's last newline IS Return, so the answer must not deny it.
  test("a name field's last newline is Return, and the answer says so", async () => {
    const h = harness();
    h.io.onInput = async () => ({ leftOut: 1, pressedReturn: true });
    const result = await type(h, "\n\n");
    expect(result.content).toContain(
      "the newline at its start was left out; the last newline was pressed as Return",
    );
    expect(result.content).not.toContain("typing never presses Return");
  });

  // LOW 3: a Stop between the name and its Return carries the count.
  test("a Stop before the name's Return says the name went in", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      throw new DesktopHelperError("stopped", "", undefined, 4, true);
    };
    const pending = type(h, "name\n");
    await until(() => h.inputs().length === 2);
    h.personInput(token);
    await until(() => h.leases.pauseView("s1") !== null);
    await h.set.answerPause("s1", h.leases.pauseView("s1")?.pauseId ?? "", "stop", null);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content).toContain("typed the first 4 of 5 characters");
    expect(result.content).toContain("the name went in, Return did not");
  });

  test("the text field's description tells the truth for node and a name field", () => {
    const h = harness();
    const schema = h.by("desktop_type").inputSchema as unknown as {
      shape: { text: { description: string } };
    };
    expect(schema.shape.text.description).toContain("name field");
    expect(schema.shape.text.description).toContain("With `node`");
    expect(schema.shape.text.description).toContain("at the END of each part");
    expect(schema.shape.text.description).not.toContain("typing never presses Return or Tab.");
  });

  // Mutation: go on to the next step after a step that typed nothing → two inputs → red.
  test("desktop_do: said on its step; a step that typed nothing stops the batch", async () => {
    const run = async (text: string, leftOut: number) => {
      const h = harness();
      h.io.onInput = async (args) =>
        (args.input as { text?: string }).text === text ? { leftOut } : {};
      const steps = [
        { do: "type", text },
        { do: "type", text: "after" },
      ];
      const result = await h
        .by("desktop_do")
        .execute({ window: "w-notes", steps, look: "none" } as never, h.ctx());
      return { content: result.content, inputs: h.inputs().length };
    };
    const some = await run("\nhello", 1);
    expect(some.inputs).toBe(2);
    expect(some.content).toContain(
      "1 ✓ type 5 characters (window w-notes); the newline at its start",
    );
    const none = await run("\n", 1);
    expect(none.inputs).toBe(1);
    expect(none.content).toContain("1 ✗ typed nothing: the newline at its start was left out");
  });
});

// feat/desktop-whole-pc P1, pinned at the tool wiring (`armFor`): a hard ask's
// one-shot pauses too, and a Resume never retries the op it interrupted (no
// approval outlives it). Mutation: `stopDisposition` stopping `hard` → red.
describe("a hard ask's one-shot (P1, was decision 10)", () => {
  test("the person's input → a pause; Resume does not act again, the turn is not revoked", async () => {
    const h = harness();
    h.io.onInput = async (args) => {
      h.personInput(String(args.token));
      throw new DesktopHelperError("stopped", "");
    };
    // ⌘V is outside the lease allowlist: a hard ask, approved once.
    const pending = h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx());
    await until(() => h.leases.pauseView("s1") !== null);
    const id = h.leases.pauseView("s1")?.pauseId ?? "";
    await h.leases.answerPause("s1", id, "resume", { kind: "indicator" });
    const result = await pending;
    expect(result.isError).not.toBe(true);
    expect(h.inputs().length).toBe(1);
    expect(h.leases.isRevoked("s1", "t1")).toBe(false);
  });
});

describe("a call started while paused (T3)", () => {
  test("a read tool waits, then runs", async () => {
    const h = harness();
    h.personInput(await h.opened());
    const before = h.calls.filter((c) => c.op === "windows").length;
    const pending = h.by("desktop_windows").execute({} as never, h.ctx());
    await Promise.resolve();
    expect(h.calls.filter((c) => c.op === "windows").length).toBe(before);
    await h.resume();
    const result = await pending;
    expect(result.isError).toBeUndefined();
    expect(h.calls.filter((c) => c.op === "windows").length).toBeGreaterThan(before);
  });

  // Mutation: let an acting tool run after `resumed` → a third `input` op → red.
  test("an acting tool does not act after the resume", async () => {
    const h = harness();
    h.personInput(await h.opened());
    const pending = type(h, "two");
    await h.resume();
    const result = await pending;
    expect(result.content).toContain("This action was not performed");
    expect(h.inputs().length).toBe(1);
    // The NEXT action runs on the re-armed lease, unasked.
    const next = await type(h, "three");
    expect(next.isError).toBeUndefined();
    expect(h.inputs().length).toBe(2);
  });
});

// feat/desktop-whole-pc P1: the helper is told while a question is open, however the
// question ends. Mutation: close it only on an answer → the two ends below go red.
describe("a question is open (`asking`)", () => {
  const rig = (ask: PermissionRequester) => {
    const log: string[] = [];
    const told: DesktopAsking[] = [];
    const set = createDesktopToolset({
      backend: {
        call: async (op: DesktopHelperOp) => {
          log.push(op);
          return op === "windows" ? { windows: [notes], displays: [] } : {};
        },
      },
      neverCapture: [],
      leases: new DesktopLeases({ now: () => 0, arm: async () => {}, disarm: () => {} }),
      actions: true,
      asking: (question) => {
        told.push(question);
        log.push(`asking:${question.open}`);
      },
    });
    const limits = {
      maxEdge: 1568,
      maxImageBytes: 5_000_000,
      ask: (async (...args: Parameters<PermissionRequester>) => {
        log.push("ask");
        return ask(...args);
      }) as PermissionRequester,
    };
    const launch = () =>
      set
        .tools(limits)
        .find((t) => t.name === "desktop_launch")
        ?.execute(
          { app: "Calculator" } as never,
          {
            sessionId: "s1",
            turnId: "t1",
            signal: new AbortController().signal,
            env: {},
          } as unknown as ToolContext,
        );
    return { log, told, launch };
  };
  const ends: Record<string, PermissionRequester> = {
    allowed: async () => ({ allowed: true }) as never,
    refused: async () => ({ allowed: false }) as never,
    "cut by the turn": async () => {
      throw new Error("aborted");
    },
  };
  for (const [name, ask] of Object.entries(ends))
    test(`${name}: open around the question, closed before any step`, async () => {
      const r = rig(ask);
      await r.launch();
      const from = r.log.indexOf("asking:true");
      expect(r.log.slice(from, from + 3)).toEqual(["asking:true", "ask", "asking:false"]);
      expect(r.log.includes("launch")).toBe(name === "allowed");
      if (name === "allowed") expect(r.log.indexOf("launch")).toBeGreaterThan(from + 2);
      expect(r.told[0]?.expiresInMs).toBe(DESKTOP_ASKING_MS);
      expect(r.told[1]?.question).toBe(r.told[0]?.question ?? "");
    });
});

// A Resume gives back what was lent, never more: what no consent opens stays shut.
// Mutation: skip the window's decision after a resume → the input is sent → red.
test("after a pause and a Resume, a password manager is still refused, with no question", async () => {
  const calls: DesktopHelperOp[] = [];
  let asked = 0;
  const leases = new DesktopLeases({
    now: () => 0,
    arm: async () => {},
    disarm: () => {},
    pause: { show: () => {}, clear: () => {} },
  });
  const set = createDesktopToolset({
    backend: {
      call: async (op: DesktopHelperOp) => {
        calls.push(op);
        const vault = { ...notes, id: "w-vault", app: "1Password", title: "Vault" };
        return op === "windows" ? { windows: [notes, vault], displays: [] } : {};
      },
    },
    neverCapture: ["1Password"],
    leases,
    actions: true,
  });
  leases.grantWholePc("s1", 30);
  const token = await leases.armOnce("s1", undefined, 5_000, "t1");
  set.onHelperEvent({ event: "stopped", token, reason: "user-input", input: "key" });
  const pauseId = leases.pauseView("s1")?.pauseId ?? "";
  expect(await set.answerPause("s1", pauseId, "resume", PHONE)).toEqual({ ok: true });
  expect(leases.hasWholePc("s1")).toBe(true);
  const tool = set
    .tools({
      maxEdge: 1568,
      maxImageBytes: 5_000_000,
      ask: async () => {
        asked += 1;
        return { allowed: true } as never;
      },
    })
    .find((t) => t.name === "desktop_type");
  const result = await tool?.execute(
    { window: "w-vault", text: "x" } as never,
    {
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      env: {},
    } as unknown as ToolContext,
  );
  expect(result?.isError).toBe(true);
  expect(asked).toBe(0);
  expect(calls).not.toContain("input");
  leases.endWholePc("s1");
});
