/**
 * Journey (docs/fix/detach-open-items.md slice B, item 2): a TUI attaches to a
 * turn that has run 90 s → its timer starts at 90 s, not at the attach.
 *
 * Real `SessionHost` (injected clock) + real `Connection`; two `RemoteClient`s
 * with their real `initialize`. Client A starts a turn that commits one tool
 * round (the snapshot's cut then names the turn) and hangs; the daemon's clock
 * moves 90 s; client B attaches (no `since`, as `attach-run`) and its watched
 * `turn` activity carries `startedAt` = B's clock at receipt − 90 s. B's clock
 * is an hour off the daemon's: the age is a DURATION, never a timestamp of the
 * other peer.
 *
 * Mutations that must turn this red: the daemon omits `elapsedMs`; the client
 * drops `turnElapsedMs` / `turnStartedAt` anywhere on the way to the activity.
 *
 * The second row pins the limit found in Execution: a turn still in its FIRST
 * model round is not at the cut (its `turn_start` is replayed), so no age is
 * known → `startedAt` absent → the TUI counts from the attach (today's
 * behaviour, never a guess).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { type Clock, RemoteClient } from "../src/remote-client.ts";
import type { SessionActivity } from "../src/remote-session.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

const echo: Tool<{ text: string }> = {
  name: "echo",
  description: "Echo text back.",
  inputSchema: z.object({ text: z.string() }),
  permission: "none",
  async execute(input) {
    return { content: input.text };
  },
};

/** `toolRound`: one committed tool round first; then streams a chunk and hangs until cancelled. */
class Hang implements ModelProvider {
  readonly id = "hang";
  calls = 0;
  hanging = false;
  constructor(private readonly toolRound: boolean) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.calls++;
    if (this.toolRound && this.calls === 1) {
      yield {
        type: "tool_call",
        toolCall: { id: "c1", name: "echo", arguments: JSON.stringify({ text: "hi" }) },
      };
      yield { type: "done" };
      return;
    }
    yield { type: "text", delta: "working" };
    this.hanging = true;
    await new Promise<void>((resolve) => {
      request.signal?.addEventListener("abort", () => resolve());
    });
    throw new Error("aborted");
  }
}

const until = async (ready: () => boolean, ms = 2000): Promise<void> => {
  const at = Date.now();
  while (!ready()) {
    if (Date.now() - at > ms) {
      throw new Error("timed out");
    }
    await new Promise((r) => setTimeout(r, 2));
  }
};

const fixedClock = (now: number): Clock => ({
  now: () => now,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

const T0 = 1_000_000_000;
const CLIENT_NOW = T0 - 3_600_000; // an hour behind the daemon

/** A runs a turn; the daemon's clock moves 90 s; B attaches. B's `turn` activity. */
async function attachMidTurn(toolRound: boolean): Promise<SessionActivity | undefined> {
  const daemonClock = { now: T0 };
  const model = new Hang(toolRound);
  const host = new SessionHost({
    defaultCwd: "/tmp/turn-age",
    now: () => daemonClock.now,
    createAgent: () => ({
      agent: new Agent({ model, tools: new ToolRegistry().register(echo), env }),
      permissions: new PermissionBroker(),
    }),
  });
  const dial = (clock?: Clock): RemoteClient => {
    const [d, c] = createChannelPair();
    new Connection(d, host);
    return new RemoteClient(c, new PermissionBroker(), undefined, clock ? { clock } : {});
  };
  const a = dial();
  await a.initialize();
  const sid = crypto.randomUUID();
  const mine = a.newSession(undefined, sid);
  const it = mine.send("go")[Symbol.asyncIterator]();
  await it.next();
  await until(() => model.hanging);

  daemonClock.now = T0 + 90_000;
  const b = dial(fixedClock(CLIENT_NOW));
  await b.initialize();
  const attached = b.newSession(undefined, sid, undefined, { attach: {} });
  const activities: SessionActivity[] = [];
  attached.watch((activity) => activities.push(activity));
  await attached.open();
  await until(() => activities.some((x) => x.kind === "turn"));
  const turn = activities.find((x) => x.kind === "turn");
  if (turn?.kind === "turn") {
    turn.cancel();
  }
  a.close();
  b.close();
  return turn;
}

describe("a TUI attaching mid-turn sees the turn's real age (journey)", () => {
  test("a turn at the cut: the `turn` activity starts 90 s before the client's own clock", async () => {
    const turn = await attachMidTurn(true);
    expect(turn?.kind === "turn" ? turn.startedAt : "no turn").toBe(CLIENT_NOW - 90_000);
    // Joined mid-way: a rate over the events seen is partial (tui-tokens-per-second).
    expect(turn?.kind === "turn" ? turn.joined : "no turn").toBe(true);
  });

  test("a turn still in its first round (not at the cut): no age → absent, never guessed", async () => {
    const turn = await attachMidTurn(false);
    expect(turn?.kind).toBe("turn");
    expect(turn?.kind === "turn" && "startedAt" in turn).toBe(false);
    // Announced by its own `turn_start`: seen whole, not joined.
    expect(turn?.kind === "turn" && "joined" in turn).toBe(false);
  });
});
