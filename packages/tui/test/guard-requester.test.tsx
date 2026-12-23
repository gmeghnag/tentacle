/**
 * docs/feat/decision-guard.md S3 (D9, D2, R5.1, R5.3): the TUI requester in
 * `guarded`. An ask of a turn THIS client sent goes to the guard first: allow →
 * the quick allow; block → the ordinary dialog with «Guardrail: <reason>»; the
 * switch is re-read after the await; every verdict is handed to the session's
 * worker. An ask of any other turn is the person's, unguarded.
 */
import { describe, expect, test } from "bun:test";
import type {
  AutoAcceptMode,
  Guard,
  GuardResult,
  GuardEntryBody as GuardVerdictBody,
} from "@tentacle/core";
import { PermissionBroker, type PermissionResponse } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import { inertSession } from "./session-stub.ts";

const SHIFT_TAB = "\x1b[Z";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function feed(initial: AutoAcceptMode) {
  let value = initial;
  const listeners = new Set<(m: AutoAcceptMode) => void>();
  return {
    current: () => value,
    set(m: AutoAcceptMode) {
      if (value === m) return;
      value = m;
      for (const l of [...listeners]) l(m);
    },
    onChange(l: (m: AutoAcceptMode) => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    lastBy: () => undefined,
    remote: () => false,
  };
}

function stubGuard(verdict: "allow" | "block", hold = false) {
  const asked: unknown[] = [];
  let release: () => void = () => {};
  const gate = hold
    ? new Promise<void>((r) => {
        release = r;
      })
    : Promise.resolve();
  const guard: Guard = {
    endpoint: "0123456789ab",
    check: async (q) => {
      asked.push(q);
      await gate;
      const result: GuardResult = {
        verdict,
        cause: verdict === "allow" ? "model" : "timeout",
        reason: verdict === "allow" ? "" : "the guard did not answer in time",
        latencyMs: 3,
        endpoint: "0123456789ab",
      };
      return result;
    },
  };
  return { guard, asked, release: () => release() };
}

/** A session whose turn `own-1` this client sent ("summarise the page"). */
function controller(recorded: GuardVerdictBody[]): SessionController {
  return {
    ...inertSession(),
    async *send() {
      yield { type: "turn_end", reason: "end_turn" };
    },
    enqueue: () => Promise.resolve(),
    watch: () => () => {},
    ownsTurn: () => true,
    guardRequests: (turnId) =>
      turnId === "own-1" ? [{ author: "person", text: "summarise the page" }] : undefined,
    recordGuard: (entry) => recorded.push(entry),
  };
}

async function mount(
  f: ReturnType<typeof feed>,
  permissions: PermissionBroker,
  guard: Guard | undefined,
  recorded: GuardVerdictBody[],
) {
  const app = render(
    <App
      createSession={() => controller(recorded)}
      model="m"
      cwd="/tmp/work"
      permissions={permissions}
      autoAccept={f}
      {...(guard !== undefined ? { guard: () => guard } : {})}
      guardState={guard !== undefined ? "ok" : "unavailable"}
    />,
  );
  await delay(30);
  return app;
}

const req = { tool: "shell", level: "ask", title: "Run curl", input: { cmd: "curl x" } } as const;

describe("S3: the TUI requester in `guarded`", () => {
  test("allow → answered once with no dialog; the verdict goes to the worker, tied to its call", async () => {
    // Mutation: drop the guard path (`"guard"` → person) → the dialog shows (red).
    const g = stubGuard("allow");
    const recorded: GuardVerdictBody[] = [];
    const permissions = new PermissionBroker();
    const app = await mount(feed("guarded"), permissions, g.guard, recorded);
    const answer = await permissions.request(req, { turnId: "own-1", toolCallId: "c-7" });
    expect(answer).toEqual({ allowed: true, scope: "once" });
    expect(JSON.stringify(g.asked)).toContain("summarise the page");
    expect(recorded).toEqual([
      {
        turnId: "own-1",
        callId: "c-7",
        kind: "tool",
        tool: "shell",
        verdict: "allow",
        cause: "model",
        latencyMs: 3,
        endpoint: "0123456789ab",
      },
    ]);
    expect(app.lastFrame() ?? "").not.toContain("Run curl");
    app.unmount();
  });

  test("block → the ordinary dialog with «Guardrail: <reason>»; the person answers", async () => {
    const g = stubGuard("block");
    const recorded: GuardVerdictBody[] = [];
    const permissions = new PermissionBroker();
    const app = await mount(feed("guarded"), permissions, g.guard, recorded);
    const held: PermissionResponse[] = [];
    void permissions.request(req, { turnId: "own-1" }).then((r) => held.push(r));
    await delay(60);
    const frame = app.lastFrame() ?? "";
    expect(frame).toContain("Run curl");
    expect(frame).toContain("Guardrail: the guard did not answer in time");
    expect(frame).toContain("auto-accept guarded");
    expect(recorded.map((e) => e.verdict)).toEqual(["block"]);
    app.stdin.write("n");
    await delay(30);
    expect(held).toEqual([{ allowed: false, optionId: "reject_once" }]);
    app.unmount();
  });

  test("D2: the switch goes off during the await → an allow is never used, the person is asked", async () => {
    // Mutation: `live: () => "guarded"` in the requester → answered (red).
    const g = stubGuard("allow", true);
    const f = feed("guarded");
    const permissions = new PermissionBroker();
    const app = await mount(f, permissions, g.guard, []);
    const held: PermissionResponse[] = [];
    void permissions.request(req, { turnId: "own-1" }).then((r) => held.push(r));
    await delay(30);
    expect(g.asked).toHaveLength(1);
    f.set("off");
    await delay(20);
    g.release();
    await delay(60);
    expect(held).toEqual([]);
    expect(app.lastFrame() ?? "").toContain("Run curl");
    app.unmount();
  });

  test("an aborted ask during the await is dismissed, never answered or shown", async () => {
    const g = stubGuard("allow", true);
    const permissions = new PermissionBroker();
    const app = await mount(feed("guarded"), permissions, g.guard, []);
    const controller = new AbortController();
    const answer = permissions.request(req, { turnId: "own-1", signal: controller.signal });
    await delay(20);
    controller.abort();
    g.release();
    const response = await answer;
    expect(response.allowed).toBe(false);
    await delay(30);
    expect(app.lastFrame() ?? "").not.toContain("Run curl");
    app.unmount();
  });

  test("R5.3: an ask of a turn this client did not send is never guarded — the person's", async () => {
    // Mutation: guard every own turn (ignore `guardRequests`' undefined) → the
    // guard is asked and the ask answered (red).
    const g = stubGuard("allow");
    const permissions = new PermissionBroker();
    const app = await mount(feed("guarded"), permissions, g.guard, []);
    const held: PermissionResponse[] = [];
    void permissions.request(req, { turnId: "relay-turn" }).then((r) => held.push(r));
    await delay(60);
    expect(g.asked).toEqual([]);
    expect(held).toEqual([]);
    expect(app.lastFrame() ?? "").toContain("Run curl");
    app.unmount();
  });

  test("D9 `:505`: a flip to `guarded` with the dialog shown, then off during the await → nothing answered", async () => {
    // Mutation: drop `present()`/the live read in `applyAuto`'s guard → the
    // shown ask is answered after the switch went off (red).
    const g = stubGuard("allow", true);
    const f = feed("off");
    const permissions = new PermissionBroker();
    const app = await mount(f, permissions, g.guard, []);
    const held: PermissionResponse[] = [];
    void permissions.request(req, { turnId: "own-1" }).then((r) => held.push(r));
    await delay(50);
    f.set("guarded");
    await delay(20);
    expect(g.asked).toHaveLength(1);
    f.set("off");
    g.release();
    await delay(60);
    expect(held).toEqual([]);
    expect(app.lastFrame() ?? "").toContain("Run curl");
    app.unmount();
  });

  test("a flip to `guarded` with the dialog shown and an allow → answered", async () => {
    const g = stubGuard("allow");
    const f = feed("off");
    const permissions = new PermissionBroker();
    const app = await mount(f, permissions, g.guard, []);
    const answer = permissions.request(req, { turnId: "own-1" });
    await delay(50);
    f.set("guarded");
    expect(await answer).toEqual({ allowed: true, scope: "once" });
    app.unmount();
  });

  test("Shift+Tab cycles off → on → guarded → off with a guard; off ↔ on without", async () => {
    const withGuard = await mount(
      feed("off"),
      new PermissionBroker(),
      stubGuard("allow").guard,
      [],
    );
    const seen: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      withGuard.stdin.write(SHIFT_TAB);
      await delay(40);
      const frame = withGuard.lastFrame() ?? "";
      seen.push(
        frame.includes("auto-accept guarded")
          ? "guarded"
          : frame.includes("auto-accept on")
            ? "on"
            : "off",
      );
    }
    expect(seen).toEqual(["on", "guarded", "off"]);
    withGuard.unmount();
    const without = await mount(feed("off"), new PermissionBroker(), undefined, []);
    const plain: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      without.stdin.write(SHIFT_TAB);
      await delay(40);
      plain.push((without.lastFrame() ?? "").includes("auto-accept on") ? "on" : "off");
    }
    expect(plain).toEqual(["on", "off"]);
    without.unmount();
  });

  test("`guarded` with no guard: the status bar says the guardrail is unavailable", async () => {
    const app = await mount(feed("guarded"), new PermissionBroker(), undefined, []);
    expect(app.lastFrame() ?? "").toContain("auto-accept guarded · guardrail unavailable");
    app.unmount();
  });

  test("an ask the HOST's guard held (a `serve`, D3): the reason line, and never re-guarded here", async () => {
    // Mutation: drop `held === undefined` from the requester's guard condition →
    // this TUI's own always-allow guard answers it (red).
    const g = stubGuard("allow");
    const recorded: GuardVerdictBody[] = [];
    const permissions = new PermissionBroker();
    const f = feed("guarded");
    const app = await mount(f, permissions, g.guard, recorded);
    const held: PermissionResponse[] = [];
    const ask = {
      options: [],
      undrawn: 0,
      guard: { reason: "the guard did not answer in time" },
    };
    void permissions.request(req, { turnId: "own-1", ask }).then((r) => held.push(r));
    await delay(60);
    expect(held).toEqual([]);
    expect(g.asked).toEqual([]);
    const frame = app.lastFrame() ?? "";
    expect(frame).toContain("Run curl");
    expect(frame).toContain("Guardrail: the guard did not answer in time");
    // A flip with it on screen does not guard it either.
    f.set("off");
    await delay(20);
    f.set("guarded");
    await delay(60);
    expect(g.asked).toEqual([]);
    expect(held).toEqual([]);
    expect(recorded).toEqual([]);
    app.unmount();
  });
});
