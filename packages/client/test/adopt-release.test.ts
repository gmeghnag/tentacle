/**
 * `RemoteClient.adoptSession` / `releaseSession` (docs/feat/remote-access-u0c.md
 * design 6, T7) against a real `SessionHost` + persister on a temp store: the
 * adopt sends ONLY `{sessionId, adopt: true}` (no history crosses the wire), a
 * reconnect re-opens it as a plain attach, and a release rejects with the
 * daemon's `ReleaseRefused` data on refusal and forgets the entry on success.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { Connection, SessionHost } from "@tentacle/daemon";
import { DomainErrorCode } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcError, createChannelPair } from "@tentacle/transport";
import { parseStateFile } from "../../daemon/src/daemon-state-file.ts";
import type { Attachment } from "../../daemon/src/hosted-session.ts";
import { LogSessionStore } from "../../daemon/src/session-log-store.ts";
import { SessionPersister } from "../../daemon/src/session-persister.ts";
import { FakeLog, FakeReader, META, asst, user } from "../../daemon/test/support/log-fixture.ts";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

const ID = "s1";
const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

class Reply implements ModelProvider {
  readonly id = "reply";
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

type Frame = { method?: string; params?: Record<string, unknown> };

let dir: string;
let n = 0;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-adopt-client-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A laptop log handed to the daemon, a daemon over the same dir, a reconnecting client. */
async function rig() {
  const where = join(dir, `d${++n}`);
  const laptop = new LogSessionStore(where, { laptop: true });
  await laptop.write(
    new FakeReader(ID).read(new FakeLog("L1").base([user("hi"), asst("ok")]), "cold"),
  );
  await laptop.handToDaemon(ID);
  const persister = new SessionPersister({
    store: new LogSessionStore(where),
    cwd: META.cwd,
    model: META.model,
    onError: () => {},
  });
  const host = new SessionHost({
    defaultCwd: META.cwd,
    persister,
    createAgent: () => ({
      agent: new Agent({ model: new Reply(), tools: new ToolRegistry(), env }),
      permissions: new PermissionBroker(),
    }),
  } as ConstructorParameters<typeof SessionHost>[0]);
  const generations: Frame[][] = [];
  let last: DuplexChannel | null = null;
  const connect = (): DuplexChannel => {
    const [d, c] = createChannelPair();
    new Connection(d, host);
    const log: Frame[] = [];
    generations.push(log);
    last = {
      send: (data) => {
        log.push(JSON.parse(data) as Frame);
        c.send(data);
      },
      close: () => c.close(),
      setOnMessage: (h) => c.setOnMessage(h),
      setOnClose: (h) => c.setOnClose(h),
    };
    return last;
  };
  const client = new RemoteClient(connect(), new PermissionBroker(), undefined, {
    channelFactory: async () => connect(),
    random: () => 0,
  });
  await client.initialize();
  const opens = (gen: number): Frame[] =>
    (generations[gen] ?? []).filter((f) => f.method === "session/open");
  const drop = (): void => last?.close();
  const state = async (): Promise<string> =>
    await readFile(join(where, `${ID}.state.json`), "utf8");
  return { host, client, generations, opens, drop, state };
}

describe("T7 client adopt / release", () => {
  test("adoptSession sends exactly {sessionId, adopt: true}; a reconnect re-opens WITHOUT adopt", async () => {
    const r = await rig();
    expect(await r.client.adoptSession(ID)).toBe(ID);
    expect(r.opens(0).map((f) => f.params)).toEqual([{ sessionId: ID, adopt: true }]);
    expect(r.host.list({}).sessions.map((s) => s.sessionId)).toContain(ID);
    r.drop();
    await until(() => r.opens(1).length > 0);
    const reopen = r.opens(1)[0]?.params ?? {};
    expect(reopen.sessionId).toBe(ID);
    expect("adopt" in reopen).toBe(false);
    r.client.close();
  });

  test("adoptSession of an id the laptop never handed over rejects (and keeps no entry)", async () => {
    const r = await rig();
    const error = await r.client.adoptSession("never-handed").then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    // No entry left: a reconnect re-opens nothing.
    r.drop();
    await until(() => (r.generations[1] ?? []).some((f) => f.method === "initialize"));
    expect(r.opens(1)).toEqual([]);
    r.client.close();
  });

  test("releaseSession rejects with ReleaseRefused{attached} while another client is attached, then lands and forgets the entry", async () => {
    const r = await rig();
    await r.client.adoptSession(ID);
    // Another device on the session (D7c): the release must refuse.
    const other: Attachment = { send: () => {} };
    const { hosted } = r.host.open({ sessionId: ID }, other);
    const refused = await r.client.releaseSession(ID).then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(RpcError);
    expect((refused as RpcError).code).toBe(DomainErrorCode.ReleaseRefused);
    expect((refused as RpcError).data).toEqual({ reason: "attached" });
    expect(r.host.list({}).sessions.map((s) => s.sessionId)).toContain(ID);
    hosted.detach(other);
    await r.client.releaseSession(ID);
    const after = parseStateFile(await r.state(), ID);
    expect(after.ok && after.value.kind === "marker" && after.value.marker.host).toBe("laptop");
    expect(r.host.list({}).sessions.map((s) => s.sessionId)).not.toContain(ID);
    // Forgotten: a reconnect re-opens nothing.
    r.drop();
    await until(() => (r.generations[1] ?? []).some((f) => f.method === "initialize"));
    expect(r.opens(1)).toEqual([]);
    r.client.close();
  });
});
