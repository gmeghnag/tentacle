import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import { type ExecutionEnvironment, type ModelProvider, PermissionBroker } from "@tentacle/core";
import { ToolRegistry, shellTool } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { createLocalRuntime } from "../../cli/src/local-runtime.ts";
import { SessionSaver } from "../../cli/src/session-saver.ts";
import { GatedModel, type Step, done, until } from "../../client/test/support/fakes.ts";
import { Connection, LogSessionStore, SessionHost } from "../../daemon/src/index.ts";
import { type DuplexChannel, createChannelPair } from "../../transport/src/index.ts";
import { App } from "../src/App.tsx";

// docs/fix/silent-turn-end.md — the real App over the real RPC stack
// (`createLocalRuntime` → RemoteClient ↔ Connection → SessionHost). A pod daemon
// dies mid-turn; the new one never heard of the session, so the client recreates
// it from its history. Red on main: the recreate's `history` replaced the
// transcript and wiped the failed turn's row — the TUI went idle saying nothing.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "silent-turn-end-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

const NOTICE = "Connection lost: turn interrupted, type to continue";

const env: ExecutionEnvironment = {
  id: "e",
  exec: async () => ({ stdout: "TOOL-OUTPUT", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

const shell: Step = {
  kind: "event",
  event: {
    type: "tool_call",
    toolCall: { id: "c1", name: "shell", arguments: '{"command":"ls"}' },
  },
};

function makeHost(model: ModelProvider): SessionHost {
  return new SessionHost({
    defaultCwd: dir,
    createAgent: () => {
      const agent = new Agent({
        model,
        tools: new ToolRegistry().register(shellTool),
        env,
        requestPermission: async () => ({ allowed: true, scope: "once" }),
      });
      return { agent, permissions: new PermissionBroker() };
    },
  });
}

test("a daemon lost mid-turn: the restored transcript ends with the owner's 'turn interrupted' line, and the prompt is idle", async () => {
  // Mutation: drop the `pushNotice` in useSessionLink's replace → no line (red).
  // Round 1 runs a shell call; in round 2 the model hangs (the daemon dies there).
  const modelA = new GatedModel([[shell, done], [{ kind: "gate" }]]);
  let host = makeHost(modelA);
  // Assigned in `connect()`: the cast keeps TS from narrowing `last` to `null`.
  let last = null as DuplexChannel | null;
  const connect = (): DuplexChannel => {
    const [daemonCh, clientCh] = createChannelPair();
    new Connection(daemonCh, host);
    last = clientCh;
    return clientCh;
  };
  const broker = new PermissionBroker();
  const runtime = await createLocalRuntime({
    channel: connect(),
    channelFactory: async () => connect(),
    disposeTransport: () => last?.close(),
    permissions: broker,
    saver: new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {}),
    cwd: dir,
    model: "m",
    resume: null,
  });
  const app = render(
    <App createSession={runtime.createSession} model="m" cwd={dir} permissions={broker} />,
  );
  try {
    await until(() => strip(app.lastFrame()).includes("Type a task"));
    // Ink reads keys once its raw-mode effect has subscribed to stdin.
    const stdin = app.stdin as unknown as { listenerCount(event: string): number };
    await until(() => stdin.listenerCount("readable") > 0);
    app.stdin.write("review the code");
    await until(() => strip(app.lastFrame()).includes("review the code"));
    // Input pacing, not a sync point (clear-resume.test.tsx `type`): an Enter in
    // the same burst as the typed text does not submit.
    await new Promise((r) => setTimeout(r, 50));
    app.stdin.write("\r");
    await until(() => modelA.waiting);
    await until(() => strip(app.lastFrame()).includes("Working"));
    // The pod daemon dies; a new one (never heard of the session) answers the reconnect.
    host = makeHost(new GatedModel([]));
    last?.close();
    await until(() => strip(app.lastFrame()).includes(NOTICE));
    await until(() => strip(app.lastFrame()).includes("Type a task"));
    const frame = strip(app.lastFrame());
    expect(frame).not.toContain("RpcError");
    const ran = frame.indexOf("Ran 1 command");
    expect(ran).toBeGreaterThanOrEqual(0);
    expect(frame.indexOf(NOTICE)).toBeGreaterThan(ran);
    // Said once: one event, one line.
    expect(frame.split(NOTICE).length).toBe(2);
  } finally {
    app.unmount();
    await runtime.dispose();
  }
});
