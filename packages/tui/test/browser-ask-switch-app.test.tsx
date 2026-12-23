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

// docs/feat/browser-asks-simplify.md S4: the browser ask's «act without asking»
// row (browser-ask-switch D3) is gone — the session's auto-accept covers the
// browser — and a hard ask's caption names the auto-accept. In the real App, via
// ink-testing-library (AGENTS §6). Mutation: bring the row back → red.
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CAPS: CapsView = {
  disabledMcp: [],
  disabledSkills: [],
  disabledTools: [],
  browser: { enabled: true, secrets: "masked" },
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

describe("a browser ask in the App", () => {
  test("no «act without asking» row, even where a switch could be set; no set is sent", async () => {
    const t = await mount({ caps: CAPS, setCapability: () => Promise.resolve({}) });
    await t.ask();
    expect(t.frame()).toContain("Click “Send” on example.test");
    expect(t.frame()).not.toContain(ROW);
    await t.keys("y");
    expect(t.answers).toEqual([{ allowed: true, scope: "once", optionId: "allow_once" }]);
    expect(t.sets).toEqual([]);
    t.app.unmount();
  });

  test("a HARD ask: the caption says the auto-accept cannot answer it", async () => {
    const t = await mount({ caps: CAPS, setCapability: () => Promise.resolve({}) });
    await t.ask({ ...REQ, browserHard: "payment" });
    expect(t.frame()).not.toContain(ROW);
    expect(t.frame()).toContain("always asks: payment — auto-accept never answers it");
    t.app.unmount();
  });
});
