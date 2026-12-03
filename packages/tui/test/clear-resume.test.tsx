import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type SessionRecord } from "@tentacle/agent";
import {
  type ChatMessage,
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { render } from "ink-testing-library";
import { createLocalRuntime } from "../../cli/src/local-runtime.ts";
import { SessionSaver } from "../../cli/src/session-saver.ts";
import { Connection, LogSessionStore, SessionHost } from "../../daemon/src/index.ts";
import { stripped } from "../../daemon/test/support/model-prompt.ts";
import { createChannelPair } from "../../transport/src/index.ts";
import { App } from "../src/App.tsx";
import type { DisplayItem } from "../src/state.ts";
import { inertSession } from "./session-stub.ts";

// docs/fix/clear-silent-noop.md — the regression test at the REAL interface and
// the shape that broke it: the real App over the real RPC stack
// (`createLocalRuntime` → RemoteClient ↔ Connection → SessionHost), a RESUMED
// session (a saved log, seeded like `--resume`), then `/clear` typed before any
// turn has opened it. The daemon had nothing under that id: it answered a hollow
// `{0, 0}`, the transcript stayed, ctx stayed, and no notice ever said why.
// Red on main: the OLD chat is still on screen after `/clear`.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "clear-resume-app-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

class Quiet implements ModelProvider {
  readonly id = "q";
  readonly requests: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push({ ...request, messages: [...request.messages] });
    yield { type: "text", delta: "new reply" };
    yield { type: "done" };
  }
}

const UID = "fc027317-56ee-4f2e-ade4-aa7b1753345b";

/** The owner's shape, shrunk: tool rounds, a sub-agent report, two turns. */
const RESUME = (cwd: string): SessionRecord => ({
  id: UID,
  cwd,
  model: "m",
  createdAt: 1,
  updatedAt: 2,
  title: "resumed",
  messages: [
    { role: "system", content: "sys" },
    { role: "user", content: "map the repo" },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "shell", arguments: "{}" }] },
    { role: "tool", content: "tree", toolCallId: "c1" },
    { role: "user", content: "sub-agent report", note: { kind: "subagent_report" } },
    { role: "assistant", content: "done mapping" },
  ] as ChatMessage[],
});

function makeHost(model: Quiet): SessionHost {
  return new SessionHost({
    defaultCwd: dir,
    createAgent: () => {
      const agent = new Agent({ model, tools: new ToolRegistry(), env, systemPrompt: "sys" });
      return { agent, permissions: new PermissionBroker() };
    },
  });
}

/** One frontend on `host`; `tag` keeps two devices' laptop stores apart. */
async function rig(
  resume: SessionRecord | null,
  model: Quiet,
  host = makeHost(model),
  tag = "sessions",
) {
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, host);
  const store = new LogSessionStore(join(dir, tag));
  const saver = new SessionSaver(store, () => {});
  const runtime = await createLocalRuntime({
    channel: clientCh,
    disposeTransport: () => connection.close(),
    permissions: new PermissionBroker(),
    saver,
    cwd: dir,
    model: "m",
    resume,
  });
  return { host, runtime, store, saver };
}

/** The seeded transcript, as `--resume` builds it (packages/tui/src/run.tsx). */
const SEEDED: readonly DisplayItem[] = [
  { kind: "user", text: "map the repo" },
  { kind: "assistant", text: "done mapping" },
];

async function type(stdin: { write(d: string): void }, text: string) {
  stdin.write(text);
  await delay(20);
  stdin.write("\r");
}

test("REPRO (App): /clear on a resumed session nothing has opened replaces the chat", async () => {
  const model = new Quiet();
  const r = await rig(RESUME(dir), model);
  const app = render(
    <App createSession={r.runtime.createSession} model="m" cwd={dir} initialItems={SEEDED} />,
  );
  await delay(80);
  expect(strip(app.lastFrame())).toContain("map the repo");
  expect(r.host.size).toBe(0); // nothing opened yet: the seed IS the conversation

  await type(app.stdin, "/clear");
  await delay(500);
  const frame = strip(app.lastFrame());
  // The transcript is the cleared one — the bug leaves the old chat on screen.
  expect(frame).not.toContain("map the repo");
  expect(frame).not.toContain("done mapping");
  // It is a success, not a complaint (the fix must not nag on the real path).
  expect(frame).not.toContain("did nothing");
  expect(frame).not.toContain("/clear failed");

  // The context really was reset (the owner's symptom: ctx stayed ~19%): the
  // next prompt goes to the model with the old chat GONE.
  await type(app.stdin, "next");
  await delay(300);
  const sent = model.requests[0]?.messages.map((m) => stripped(m.content)) ?? [];
  expect(sent).not.toContain("map the repo");
  expect(sent.at(-1)).toBe("next");
  app.unmount();
  await r.runtime.dispose();
});

test("REPRO (App): a /clear that resets NOTHING on a chat that is on screen says so", async () => {
  // The loud path, at the same interface: a session whose `clear` answers
  // `{0, 0}` (what a daemon without the conversation under that id returns)
  // must not look like a no-op. Mutation: drop the `clearNoopNotice` branch in
  // `runClear` → no notice, which is exactly the reported bug.
  const calls = { clears: 0 };
  const app = render(
    <App
      createSession={() => ({
        ...inertSession(),
        async *send() {
          yield { type: "turn_end" as const, reason: "end_turn" as const };
        },
        close() {},
        clear: () => {
          calls.clears += 1;
          return Promise.resolve({ before: 0, after: 0 });
        },
      })}
      model="m"
      cwd={dir}
      initialItems={SEEDED}
    />,
  );
  await delay(80);
  expect(strip(app.lastFrame())).toContain("map the repo");
  await type(app.stdin, "/clear");
  await delay(200);
  expect(calls.clears).toBe(1);
  expect(strip(app.lastFrame())).toContain(
    "❯ map the repo\n\n● done mapping\n\n❯ /clear\n\n○ Nothing to clear\n  ⎿ the messages on screen are unchanged\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n…m6rbqp00000gn/T/clear-resume-app-7Cxgh4 · ctx –/128k                ⏵⏵ auto-accept off (shift+tab)",
  );
  app.unmount();
});

test("an empty transcript: a `{0, 0}` /clear says nothing (nothing was lost)", async () => {
  const app = render(
    <App
      createSession={() => ({
        ...inertSession(),
        async *send() {
          yield { type: "turn_end" as const, reason: "end_turn" as const };
        },
        close() {},
        clear: () => Promise.resolve({ before: 0, after: 0 }),
      })}
      model="m"
      cwd={dir}
    />,
  );
  await delay(80);
  await type(app.stdin, "/clear");
  await delay(200);
  expect(strip(app.lastFrame())).not.toContain("did nothing");
  app.unmount();
});

// Review M1 (docs/fix/clear-silent-noop.md): the open `/clear` needs delivers
// the ATTACH snapshot into the clear's bookkeeping. Arming the latch and the
// own-clear count before it made this TUI's own clear look like another
// device's. Live session on a second client of the SAME daemon, then a
// `--resume`d TUI runs `/clear` here.
test("M1 (App): an own /clear of a session another device keeps live is not announced as theirs", async () => {
  const model = new Quiet();
  const host = makeHost(model);
  // The other device keeps the uid live: its turn opens it daemon-side.
  const other = await rig(RESUME(dir), model, host, "other-sessions");
  const otherSession = other.runtime.createSession();
  const otherHistory: string[] = [];
  otherSession.watch((a) => {
    if (a.kind === "history") {
      otherHistory.push(String(a.reason));
    }
  });
  for await (const _ of otherSession.send("other device prompt")) {
    // drained
  }
  expect(host.size).toBe(1);

  const me = await rig(RESUME(dir), model, host, "me-sessions");
  const app = render(
    <App createSession={me.runtime.createSession} model="m" cwd={dir} initialItems={SEEDED} />,
  );
  await delay(80);
  await type(app.stdin, "/clear");
  await delay(700);
  const frame = strip(app.lastFrame());
  // MY clear, not theirs: the chat went, and nothing blames another device.
  expect(frame).not.toContain("map the repo");
  expect(frame).not.toContain("cleared on another device");
  // The other client IS told (it really was cleared by someone else there).
  expect(otherHistory).toContain("clear");

  app.unmount();
  await me.runtime.dispose();
  await other.runtime.dispose();
});

// Review M2: `/compact` on a resumed session nothing has opened returned a
// hollow `{0, 0}`, so the TUI claimed "Context compacted — 0 → 0 messages"
// with the context untouched and left the own-compaction count armed (the next
// foreign compaction's notice then swallowed).
test("M2 (App): /compact on a resumed session nothing has opened really compacts", async () => {
  const model = new Quiet();
  const host = makeHost(model);
  const r = await rig(RESUME(dir), model, host);
  const app = render(
    <App createSession={r.runtime.createSession} model="m" cwd={dir} initialItems={SEEDED} />,
  );
  await delay(80);
  expect(r.host.size).toBe(0); // nothing opened yet: the seed IS the conversation

  await type(app.stdin, "/compact");
  await delay(800);
  const frame = strip(app.lastFrame());
  // S3: the success line became a separator rule carrying the daemon's sizes,
  // so the hollow `{0, 0}` shows up as a rule with no figures (`compacted`
  // alone) — this one has them, and they are not zero.
  expect(frame).toMatch(/^── compacted · ctx /m);
  expect(frame).not.toContain("ctx 0 →");
  expect(frame).not.toContain("Context compacted");
  expect(frame).toContain("Compacted ✓");
  const separators = (f: string) => f.split("\n── compacted").length - 1;
  expect(separators(frame)).toBe(1);

  // The model's next request carries the compacted history, not the old chat.
  await type(app.stdin, "next");
  await delay(300);
  const sent = model.requests.at(-1)?.messages.map((m) => stripped(m.content)) ?? [];
  expect(sent).not.toContain("map the repo");
  expect(sent.at(-1)).toBe("next");

  // The own-compaction count is balanced: another client's compaction here
  // still shows its notice (a leaked +1 would swallow it).
  const other = await rig(RESUME(dir), model, host, "other-sessions");
  const otherSession = other.runtime.createSession();
  for await (const _ of otherSession.send("hello")) {
    // drained: the session is live on the other client too
  }
  await otherSession.compact?.();
  await delay(400);
  // Its compaction appends its OWN separator rule (S3, one wording whatever
  // device compacted): ours is still there, so the count goes 1 → 2.
  expect(separators(strip(app.lastFrame()))).toBe(2);

  app.unmount();
  await r.runtime.dispose();
  await other.runtime.dispose();
});
