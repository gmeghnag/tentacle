import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type TitleState } from "@tentacle/agent";
import {
  type ChatMessage,
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  noticePlainText,
} from "@tentacle/core";
import {
  Connection,
  type LogMeta,
  LogSessionStore,
  type LogWrite,
  SessionHost,
  SessionPersister,
} from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import { type LocalRuntime, createLocalRuntime } from "../src/local-runtime.ts";
import { type SaveTarget, SessionSaver } from "../src/session-saver.ts";

// docs/feat/remote-access-ra3.md T2: a runtime with `persist: false` (the
// client of a `serve` daemon that OWNS the files, `/remote-control`) SAVES
// NOTHING — the §7 one-writer-class rule. ONE flag, every write path: the log
// write, the aside, the kept fork, and a `session/delete`'s remove.
//
// Each row is proven non-vacuous by dropping ITS gate (design 2's four) and
// watching it go red — a gate nobody crosses proves nothing.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "local-runtime-persist-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

class Reply implements ModelProvider {
  readonly id = "reply";
  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    yield { type: "text", delta: "reply" };
    yield { type: "done" };
  }
}

const drain = async (gen: AsyncIterable<unknown>): Promise<void> => {
  for await (const _ of gen) {
    // consume
  }
};

/**
 * Every WRITE path the laptop could take, counted — reads pass through to the
 * real store (they must keep working: a daemon session's blobs are in the same
 * per-project dir).
 */
class SpyTarget implements SaveTarget {
  readonly writes: string[] = [];
  readonly forks: string[] = [];
  readonly asides: string[] = [];
  readonly removes: string[] = [];
  constructor(private readonly reads: LogSessionStore) {}
  write(update: LogWrite): Promise<void> {
    this.writes.push(update.id);
    return this.reads.write(update);
  }
  remove(id: string): Promise<void> {
    this.removes.push(id);
    return this.reads.remove(id);
  }
  fork(sourceId: string, _update: LogWrite): Promise<void> {
    this.forks.push(sourceId);
    return Promise.resolve();
  }
  saveAside(
    id: string,
    _meta: LogMeta,
    _messages: readonly ChatMessage[],
    _title: TitleState,
  ): Promise<string> {
    this.asides.push(id);
    return Promise.resolve("");
  }
  readBlob(id: string, blobId: string): Promise<Uint8Array | null> {
    return this.reads.readBlob(id, blobId);
  }
  blobIndex(id: string): Map<string, number> {
    return this.reads.blobIndex(id);
  }
  /** Every write path, as one assertion. */
  get saves(): readonly string[] {
    return [...this.writes, ...this.forks, ...this.asides, ...this.removes];
  }
}

/** A `serve` daemon that OWNS the files (it has the persister). */
function serve(): {
  readonly host: SessionHost;
  readonly dial: () => Promise<ReturnType<typeof createChannelPair>[1]>;
} {
  const host = new SessionHost({
    defaultCwd: dir,
    persister: new SessionPersister({
      store: new LogSessionStore(join(dir, "daemon-sessions")),
      cwd: dir,
      model: "m",
      onError: () => {},
    }),
    createAgent: () => ({
      agent: new Agent({ model: new Reply(), tools: new ToolRegistry(), env, systemPrompt: "sys" }),
      permissions: new PermissionBroker(),
    }),
  } as ConstructorParameters<typeof SessionHost>[0]);
  return {
    host,
    dial: async () => {
      const [daemonCh, clientCh] = createChannelPair();
      new Connection(daemonCh, host);
      return clientCh;
    },
  };
}

/** The laptop's side of a `serve` daemon: `persist: false`, a spy for every write. */
async function rig(
  daemon: ReturnType<typeof serve>,
): Promise<{ runtime: LocalRuntime; spy: SpyTarget; saver: SessionSaver; notices: string[] }> {
  const spy = new SpyTarget(new LogSessionStore(join(dir, "laptop")));
  const notices: string[] = [];
  const saver = new SessionSaver(spy, (text) => notices.push(noticePlainText(text)));
  const runtime = await createLocalRuntime({
    channel: await daemon.dial(),
    disposeTransport: () => {},
    permissions: new PermissionBroker(),
    saver,
    persist: false,
    cwd: dir,
    model: "m",
    resume: null,
  });
  return { runtime, spy, saver, notices };
}

const flushed = async (ctl: { flushed?: () => Promise<void> }): Promise<void> => {
  await ctl.flushed?.();
};

describe("T2 `persist: false`: a daemon-owned uid is never written from here", () => {
  test("a turn writes NOTHING (the log gate) and the daemon's own copy is the only one", async () => {
    // Mutation: `let saving = true` (ignore `persist: false`) → the turn's save
    // reaches the spy and this row goes red.
    const daemon = serve();
    const { runtime, spy, saver } = await rig(daemon);
    const ctl = runtime.createSession();
    await drain(ctl.send("hello"));
    await flushed(ctl);
    await saver.drain();
    expect(spy.writes).toEqual([]);
    expect(spy.saves).toEqual([]);
    await runtime.dispose();
  });

  test("a `/clear` keeps NO fork (the kept-fork gate)", async () => {
    // Mutation: drop `if (!saving) return;` from the `keepFork` closure → the
    // clear's copy becomes a laptop file and this row goes red.
    const daemon = serve();
    const { runtime, spy, saver } = await rig(daemon);
    const ctl = runtime.createSession();
    await drain(ctl.send("first"));
    await flushed(ctl); // a read, so `/clear` has a copy to keep
    await ctl.clear();
    await flushed(ctl);
    await saver.drain();
    expect(spy.forks).toEqual([]);
    expect(spy.saves).toEqual([]);
    await runtime.dispose();
  });

  test("a `session/delete` from another device removes NOTHING here (the remove gate)", async () => {
    // Mutation: drop the `if (saving)` around `saver.remove` → this laptop
    // removes a file the daemon is deleting underneath it and the row goes red.
    const daemon = serve();
    // Another device had S on this daemon and deleted it: tombstoned.
    daemon.host.open({ sessionId: "S", create: true }, { send: () => {} });
    expect(daemon.host.delete("S")).toBe(true);
    const spy = new SpyTarget(new LogSessionStore(join(dir, "laptop")));
    const notices: string[] = [];
    const saver = new SessionSaver(spy, (text) => notices.push(noticePlainText(text)));
    const record = {
      id: "S",
      cwd: dir,
      model: "m",
      createdAt: 1,
      updatedAt: 1,
      title: "mine",
      messages: [{ role: "user" as const, content: "mine" }],
    };
    const runtime = await createLocalRuntime({
      channel: await daemon.dial(),
      disposeTransport: () => {},
      permissions: new PermissionBroker(),
      saver,
      persist: false,
      notify: (text) => notices.push(noticePlainText(text)),
      cwd: dir,
      model: "m",
      resume: record,
    });
    const failed = await drain(runtime.createSession().send("again")).then(
      () => null,
      (error: Error) => error,
    );
    // The open was refused (`SessionDeleted`): the client TOLD the runtime.
    expect(failed).not.toBeNull();
    await runtime.dispose();
    await saver.drain();
    expect(spy.removes).toEqual([]);
    expect(spy.saves).toEqual([]);
    // The notice says what is true here: the copy was NOT removed by us.
    expect(notices).toEqual([
      "Warning · This session was deleted from another device: it was not restored.",
    ]);
  });

  // The FOURTH gate (`saveAside`) has NO reachable row here, and that is a
  // fact about this rig, not a hole: `back.aside` needs a read that FORKS the
  // copy this client held (`session-log-reader`'s `fork` — a lineage diverging
  // from ours), and a `serve` daemon reseeds from ITS OWN projection, so its
  // own client's read comes back `reseed`/`rebased`, never `fork`. PROVEN, not
  // assumed: dropping the `saveAside` gate keeps every row green (the closure
  // is never called), while dropping the FLAG (`saving = true`) turns all
  // three red — so the flag is what stops every write path, and the aside gate
  // stays defence-in-depth for a log nobody expected.
});

// docs/fix/detach-open-items.md slice A (item 7): `dispose` seals its
// controllers after its last flush, like `release` and `quit`. A turn the
// close ends would otherwise read back on the closed peer and raise a false
// "Session not saved" — while the rows on disk are the same either way.
class HangSecond implements ModelProvider {
  readonly id = "hang-second";
  calls = 0;
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.calls++;
    if (this.calls === 1) {
      yield { type: "text", delta: "first" };
      yield { type: "done" };
      return;
    }
    yield { type: "text", delta: "partial" };
    await new Promise<void>((resolve) => {
      request.signal?.addEventListener("abort", () => resolve());
    });
    throw new Error("aborted");
  }
}

const logTypes = async (root: string): Promise<string[]> => {
  const out: string[] = [];
  for (const entry of await readdir(root, { recursive: true })) {
    if (!String(entry).endsWith(".jsonl")) {
      continue;
    }
    for (const line of (await readFile(join(root, String(entry)), "utf8")).split("\n")) {
      if (line.trim() === "") {
        continue;
      }
      const row = JSON.parse(line) as { type?: string; message?: { role?: string } };
      out.push(row.message?.role ?? row.type ?? "?");
    }
  }
  return out;
};

describe("dispose mid-turn (detach-open-items item 7)", () => {
  test("no 'not saved' notice, and turn one is still on disk", async () => {
    // Mutation: drop the seal in `dispose` → the closed peer's read-back
    // reaches `onFlushError` and the notice row goes red.
    const host = new SessionHost({
      defaultCwd: dir,
      createAgent: () => ({
        agent: new Agent({
          model: new HangSecond(),
          tools: new ToolRegistry(),
          env,
          systemPrompt: "s",
        }),
        permissions: new PermissionBroker(),
      }),
    } as ConstructorParameters<typeof SessionHost>[0]);
    const [daemonCh, clientCh] = createChannelPair();
    new Connection(daemonCh, host);
    const notices: string[] = [];
    const saver = new SessionSaver(new LogSessionStore(join(dir, "laptop")), (text) =>
      notices.push(noticePlainText(text)),
    );
    const runtime = await createLocalRuntime({
      channel: clientCh,
      disposeTransport: () => {},
      permissions: new PermissionBroker(),
      saver,
      cwd: dir,
      model: "m",
      resume: null,
    });
    const ctl = runtime.createSession();
    await drain(ctl.send("one"));
    await flushed(ctl);
    const it = ctl.send("two")[Symbol.asyncIterator]();
    await it.next(); // the second turn is live
    const turn = (async () => {
      try {
        for (;;) {
          if ((await it.next()).done) {
            break;
          }
        }
      } catch {}
    })();
    await runtime.dispose();
    const lines = await saver.drain();
    await turn;
    // Any flush the close's turn end triggered has settled before we look.
    await saver.drain();
    expect(lines).toEqual([]);
    expect(notices.filter((n) => n.includes("not saved"))).toEqual([]);
    const types = await logTypes(join(dir, "laptop"));
    expect(types).toContain("turn_end");
    expect(types).toContain("user");
    expect(types).toContain("assistant");
  });
});
