/**
 * docs/feat/tui-tokens-per-second.md — a turn started ELSEWHERE (another device,
 * a daemon wake) reaches the TUI as a `turn` activity. Whether its rate may be
 * shown as measured depends on what this TUI SAW: a turn announced by its own
 * `turn_start` was seen whole; one joined mid-way (`joined: true`: an attach, a
 * reset that names it) has a `usage` that counts tokens from before. Red with
 * `joined` hard-coded true (the seen-whole case turns `~`) AND with it hard-coded
 * false (the joined case claims a measured figure and a first-token time).
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { until } from "../../client/test/support/fakes.ts";
import { App, type SessionController } from "../src/App.tsx";
import type { SessionEvent } from "../src/state.ts";
import type { SessionActivity } from "../src/turn-feed.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

async function externalTurn(joined: boolean): Promise<string> {
  const queue: SessionEvent[] = [];
  let wake: () => void = () => {};
  let done = false;
  const events: AsyncIterable<SessionEvent> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length > 0) {
          const next = queue.shift();
          if (next) {
            yield next;
          }
        }
        if (done) {
          return;
        }
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    },
  };
  const push = (e: SessionEvent) => {
    queue.push(e);
    wake();
  };
  const box: { listener: ((a: SessionActivity) => void) | null } = { listener: null };
  const ctrl = {
    ...inertSession(),
    watch(l: (a: SessionActivity) => void) {
      box.listener = l;
      return () => {};
    },
    open: () => Promise.resolve(),
    ownsTurn: () => false,
  };
  const app = render(
    <App
      createSession={() => ctrl as unknown as SessionController}
      model="m"
      cwd="/tmp/work"
      permissions={new PermissionBroker()}
      tokenRate="summary"
    />,
  );
  await delay(60);
  box.listener?.({
    kind: "turn",
    turnId: "other",
    events,
    cancel: () => {},
    ...(joined ? { joined: true as const } : {}),
  });
  await until(() => strip(app.lastFrame()).includes("Working…"));
  push({ type: "text", delta: "hello " });
  await delay(700);
  push({ type: "text", delta: "world" });
  push({
    type: "usage",
    usage: { promptTokens: 5, completionTokens: 2_000 },
  });
  push({ type: "turn_end", reason: "end_turn" });
  done = true;
  wake();
  await until(() => / tok in /.test(strip(app.lastFrame())));
  const frame = strip(app.lastFrame());
  app.unmount();
  return frame;
}

describe("an external turn's summary", () => {
  test("seen from its turn_start: measured (no `~`), with a first-token time", async () => {
    const frame = await externalTurn(false);
    expect(frame).toMatch(/2\.0k tok in 0\.\d s · \d+ tok\/s · first token/);
    expect(frame).not.toMatch(/~2\.0k/);
  });

  test("joined mid-way: an estimate (`~`) from what was seen, and no first-token time", async () => {
    const frame = await externalTurn(true);
    expect(frame).toMatch(/~\d+ tok in 0\.\d s · ~\d+ tok\/s/);
    expect(frame).not.toContain("2.0k tok");
    expect(frame).not.toContain("first token");
  });
});
