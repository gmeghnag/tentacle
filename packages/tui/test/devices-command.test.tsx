/**
 * `/devices` at the App seam (docs/feat/devices-web-grants.md T7), with a fake
 * `webGrants`: no daemon is dialled, the words are the command's and the view's.
 */
import { describe, expect, test } from "bun:test";
import type { WebGrantRow } from "@tentacle/client";
import { render } from "ink-testing-library";
import { App, type SessionController, type WebGrantsAccess } from "../src/App.tsx";
import { inertSession } from "./session-stub.ts";

const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(read: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!read()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const ROW: WebGrantRow = {
  grantId: `ab12${"0".repeat(28)}`,
  id8: "ab120000",
  label: "Firefox",
  origin: "https://x.dev",
  scope: "chat",
  session: "fix",
  expires: "in 3h 12m",
  connected: true,
  autoAccept: false,
};

function rig(opts: { access?: boolean; busy?: boolean; fail?: boolean } = {}) {
  const disconnected: string[] = [];
  let turns = 0;
  const access: WebGrantsAccess = {
    list: async () => {
      if (opts.fail) throw new Error("boom");
      return { kind: "ok", rows: [ROW] };
    },
    disconnect: async (word) => {
      disconnected.push(word);
      return "disconnected Firefox (ab120000)";
    },
  };
  const session: SessionController = {
    ...inertSession(),
    sessionId: "s0",
    async *send() {
      turns += 1;
      // A turn that never ends: `/devices` must not wait for it.
      await new Promise(() => {});
      yield { type: "turn_end", reason: "end_turn" };
    },
  };
  const app = render(
    <App
      createSession={() => session}
      model="m"
      cwd="/tmp/work"
      columns={100}
      {...(opts.access === false ? {} : { webGrants: access })}
    />,
  );
  const frame = () => strip(app.lastFrame());
  const type = async (text: string) => {
    // `pair-app.test.tsx`'s typing: the pauses let Ink read each write on its
    // own; every assertion after it polls the frame.
    await delay(20);
    app.stdin.write(text);
    await delay(20);
    app.stdin.write("\r");
  };
  return { app, frame, type, disconnected, turns: () => turns };
}

describe("/devices", () => {
  test("lists the browsers", async () => {
    const r = rig();
    await r.type("/devices");
    await until(() => r.frame().includes("ab120000  Firefox"));
    r.app.unmount();
  });

  test("`disconnect ab12` passes the word and prints the outcome", async () => {
    const r = rig();
    await r.type("/devices disconnect ab12");
    await until(() => r.frame().includes("disconnected Firefox (ab120000)"));
    expect(r.disconnected).toEqual(["ab12"]);
    r.app.unmount();
  });

  test("a bad verb prints the usage and disconnects nothing", async () => {
    const r = rig();
    await r.type("/devices revoke ab12");
    await until(() => r.frame().includes("usage: /devices"));
    expect(r.disconnected).toEqual([]);
    r.app.unmount();
  });

  test("without the capability (connect) it says where to run it", async () => {
    const r = rig({ access: false });
    await r.type("/devices");
    await until(() => r.frame().includes("tentacle devices` on that computer"));
    r.app.unmount();
  });

  test("a rejected read is one line, never an unhandled rejection", async () => {
    const r = rig({ fail: true });
    await r.type("/devices");
    await until(() => r.frame().includes("the daemon could not be read: boom"));
    r.app.unmount();
  });

  test("it works mid-turn", async () => {
    const r = rig();
    await r.type("go");
    await until(() => r.turns() === 1);
    await r.type("/devices");
    await until(() => r.frame().includes("ab120000  Firefox"));
    r.app.unmount();
  });
});
