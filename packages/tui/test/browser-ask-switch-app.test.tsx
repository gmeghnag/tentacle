import { describe, expect, test } from "bun:test";
import {
  BROWSER_ACTION_TOOL,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
} from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type SessionController } from "../src/App.tsx";
import type { CapsView } from "../src/capability-toggles.ts";
import { inertSession } from "./session-stub.ts";

// docs/feat/browser-ask-switch.md D3: a browser ask's third row answers
// allow-once THEN turns the session's browser switch on — in the real App, via
// ink-testing-library (AGENTS §6). Mutation: answer the row without setting the
// switch (or set it without answering) → the assertions below fail.
const DOWN = "\x1b[B";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CAPS: CapsView = {
  disabledMcp: [],
  disabledSkills: [],
  disabledTools: [],
  browser: { enabled: true, secrets: "masked", actions: "ask" },
};

const REQ: PermissionRequest = {
  kind: "browser_action",
  tool: BROWSER_ACTION_TOOL,
  level: "ask",
  title: "Click “Send” on example.test",
  detail: "a form submit",
  input: {},
};

const ROW = "Allow once, and act without asking in this session's browser";

async function mount(
  opts: {
    readonly caps?: CapsView;
    readonly setCapability?: (kind: string, name: string, enabled: boolean) => Promise<unknown>;
  } = {},
) {
  const permissions = new PermissionBroker();
  const sets: [string, string, boolean][] = [];
  const makeSession = (): SessionController => ({
    ...inertSession(),
    async *send() {
      yield { type: "text", delta: "ok" };
      yield { type: "turn_end", reason: "end_turn" };
    },
    capabilities: () => opts.caps,
    onCapabilities: () => () => {},
    ...(opts.setCapability === undefined
      ? {}
      : {
          setCapability: (kind: string, name: string, enabled: boolean) => {
            sets.push([kind, name, enabled]);
            return opts.setCapability?.(kind, name, enabled) ?? Promise.resolve();
          },
        }),
  });
  const app = render(
    <App createSession={makeSession} permissions={permissions} model="m" cwd="/tmp/work" />,
  );
  await delay(40);
  const answers: PermissionResponse[] = [];
  const ask = async (req: PermissionRequest = REQ) => {
    void permissions.request(req, { turnId: "own-1" }).then((r) => answers.push(r));
    // Past the arming window (docs/fix/quit-enter-ask.md): Enter may approve.
    await delay(560);
  };
  const keys = async (...chunks: string[]) => {
    for (const c of chunks) {
      app.stdin.write(c);
      await delay(20);
    }
    await delay(30);
  };
  const frame = () => app.lastFrame() ?? "";
  return { app, answers, ask, keys, frame, sets };
}

describe("the browser switch row in the App", () => {
  test("choosing it answers allow-once, THEN sets the session's browser auto", async () => {
    const t = await mount({ caps: CAPS, setCapability: () => Promise.resolve({}) });
    await t.ask();
    expect(t.frame()).toContain(ROW);
    await t.keys(DOWN, DOWN, DOWN, "\r");
    expect(t.answers).toEqual([{ allowed: true, scope: "once", optionId: "allow_once" }]);
    expect(t.sets).toEqual([["browser", "auto", true]]);
    t.app.unmount();
  });

  test("`y` approves once and never touches the switch", async () => {
    const t = await mount({ caps: CAPS, setCapability: () => Promise.resolve({}) });
    await t.ask();
    await t.keys("y");
    expect(t.answers).toEqual([{ allowed: true, scope: "once", optionId: "allow_once" }]);
    expect(t.sets).toEqual([]);
    t.app.unmount();
  });

  test("a refused set still answers (the explicit Yes went first) and says so", async () => {
    const t = await mount({
      caps: CAPS,
      setCapability: () => Promise.reject(new Error("no browser on this host")),
    });
    await t.ask();
    await t.keys(DOWN, DOWN, DOWN, "\r");
    expect(t.answers).toEqual([{ allowed: true, scope: "once", optionId: "allow_once" }]);
    expect(t.frame()).toContain("Couldn't turn on browser auto");
    t.app.unmount();
  });

  test("a HARD ask: no row, and the caption says the switch cannot answer it", async () => {
    const t = await mount({ caps: CAPS, setCapability: () => Promise.resolve({}) });
    await t.ask({ ...REQ, browserHard: "payment" });
    expect(t.frame()).not.toContain(ROW);
    expect(t.frame()).toContain("always asks: payment — the browser switch never answers it");
    t.app.unmount();
  });

  test("no reported caps (an older daemon): no row", async () => {
    const t = await mount({ caps: undefined, setCapability: () => Promise.resolve({}) });
    await t.ask();
    expect(t.frame()).not.toContain(ROW);
    t.app.unmount();
  });

  test("a controller that cannot set a switch: no row", async () => {
    const t = await mount({ caps: CAPS });
    await t.ask();
    expect(t.frame()).not.toContain(ROW);
    t.app.unmount();
  });
});
