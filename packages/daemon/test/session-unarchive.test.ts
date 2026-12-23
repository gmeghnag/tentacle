import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { DomainErrorCode, RpcError } from "@tentacle/transport";
import type { DaemonSessionRecord } from "../src/persisted-session.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

// `session/unarchive` (docs/feat/sessions-swipe.md D3): an ARCHIVED session
// comes back LIVE and DETACHED, its idle clock from NOW, written without the
// archive stamp. Each starred test names the mutation that turns it red.

const CWD = "/tmp/unarchive";
const H = 3_600_000;
const TTL = 24 * H;

class Quiet implements ModelProvider {
  readonly id = "quiet";
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text", delta: "go" };
    yield { type: "done" };
  }
}

/** A turn that never ends: its session stays busy. */
class Hang implements ModelProvider {
  readonly id = "hang";
  async *stream(): AsyncIterable<StreamEvent> {
    await new Promise<never>(() => {});
  }
}

const factory = (model: ModelProvider) => {
  const permissions = new PermissionBroker();
  const agent = new Agent({
    model,
    tools: new ToolRegistry(),
    env: {} as ExecutionEnvironment,
    requestPermission: (req, options) => permissions.request(req, options),
  });
  return { agent, permissions };
};

function rig(
  opts: {
    maxSessions?: number;
    maxDetachedSessions?: number;
    persist?: boolean;
    hang?: boolean;
  } = {},
) {
  const clock = { t: 1_000 };
  const store = new SpyDaemonStore();
  const persister =
    opts.persist === false
      ? undefined
      : new SessionPersister({ store, cwd: CWD, model: "m", onError: () => {} });
  const host = new SessionHost({
    defaultCwd: CWD,
    now: () => clock.t,
    ...(persister ? { persister } : {}),
    ...(opts.maxSessions !== undefined ? { maxSessions: opts.maxSessions } : {}),
    ...(opts.maxDetachedSessions !== undefined
      ? { maxDetachedSessions: opts.maxDetachedSessions }
      : {}),
    createAgent: () => factory(opts.hang ? new Hang() : new Quiet()),
  });
  return { host, store, clock };
}

const durable = (store: SpyDaemonStore, id: string): DaemonSessionRecord => {
  const record = store.durable.get(id);
  if (!record) throw new Error(`${id}: nothing durable`);
  return record;
};

/** A session created, detached and archived; its archive write landed. */
async function archivedSession(r: ReturnType<typeof rig>): Promise<string> {
  const { hosted } = r.host.open({ create: true }, { send: () => {} });
  hosted.setAutoAccept("on", "laptop");
  await hosted.persisted();
  r.host.close(hosted.id);
  for (let i = 0; i < 50 && durable(r.store, hosted.id).archivedAt === undefined; i++) {
    await Promise.resolve();
  }
  expect(durable(r.store, hosted.id).archivedAt).toBeDefined();
  return hosted.id;
}

const row = (r: ReturnType<typeof rig>, id: string) =>
  r.host.list({}).sessions.find((s) => s.sessionId === id);

async function code(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(RpcError);
    return (error as RpcError).code;
  }
}

describe("SessionHost.unarchive", () => {
  test("★ archived → live, DETACHED, not attached; auto-accept OFF", async () => {
    const r = rig();
    const id = await archivedSession(r);
    expect(row(r, id)?.archived).toBe(true);
    expect(await r.host.unarchive(id)).toBe(true);
    const listed = row(r, id);
    expect(listed?.archived).toBeFalsy();
    expect(listed?.attached).toBeDefined();
    expect(listed?.attached).toBe(0);
    expect(r.host.get(id)?.attachedCount).toBe(0);
    // The reopen rule (owner Q3): an archived session comes back OFF.
    expect(r.host.get(id)?.autoAccept).toBe("off");
  });

  test("★ the idle TTL counts from the unarchive: the next sweep keeps it, TTL later reaps it", async () => {
    // Mutation: drop the activity stamp in `unarchive` → reaped at the first sweep
    // (its restored clock is the archive's, long past the TTL).
    const r = rig();
    const id = await archivedSession(r);
    r.clock.t += 2 * TTL;
    expect(await r.host.unarchive(id)).toBe(true);
    const at = r.clock.t;
    r.clock.t = at + 61_000;
    expect(r.host.reapExpired({ idleTtlMs: TTL })).toEqual([]);
    expect(row(r, id)?.archived).toBeFalsy();
    expect(row(r, id)).toBeDefined();
    r.clock.t = at + TTL;
    expect(r.host.reapExpired({ idleTtlMs: TTL })).toEqual([
      { id, reason: "idle_ttl", archived: true },
    ]);
  });

  test("★ written without the archive stamp at once: a restart reloads it live", async () => {
    // Mutation: drop the `persist()` of the stamp → the durable record keeps `archivedAt`.
    const r = rig();
    const id = await archivedSession(r);
    r.clock.t += 5_000;
    await r.host.unarchive(id);
    await r.host.get(id)?.persisted();
    const record = durable(r.store, id);
    // `serve`'s start reads `archivedAt` to decide archived vs live (serve.ts).
    expect(record.archivedAt).toBeUndefined();
    expect(record.lastActiveAt).toBe(r.clock.t);
  });

  test("a live id is a no-op: unarchived false", async () => {
    const r = rig();
    const { hosted } = r.host.open({ create: true }, { send: () => {} });
    expect(await r.host.unarchive(hosted.id)).toBe(false);
    expect(r.host.get(hosted.id)?.attachedCount).toBe(1);
  });

  test("a deleted id is SessionDeleted; an unknown one UnknownSession", async () => {
    const r = rig();
    const id = await archivedSession(r);
    r.host.delete(id);
    expect(await code(r.host.unarchive(id))).toBe(DomainErrorCode.SessionDeleted);
    expect(await code(r.host.unarchive("nope"))).toBe(DomainErrorCode.UnknownSession);
  });

  test("past the live cap: TooManySessions, and it stays archived", async () => {
    const r = rig({ maxSessions: 1 });
    const id = await archivedSession(r);
    r.host.open({ create: true }, { send: () => {} });
    expect(await code(r.host.unarchive(id))).toBe(DomainErrorCode.TooManySessions);
    expect(row(r, id)?.archived).toBe(true);
  });

  test("★ at the detached cap: the idle detached session idle longest is archived to make room", async () => {
    // Mutation: `unarchive` skips the detached-cap admission → 2 detached live sessions.
    const r = rig({ maxDetachedSessions: 1 });
    const id = await archivedSession(r);
    const attachment = { send: () => {} };
    const { hosted: other } = r.host.open({ create: true }, attachment);
    other.detach(attachment);
    r.clock.t += 1_000;
    expect(await r.host.unarchive(id)).toBe(true);
    const detached = r.host.list({}).sessions.filter((s) => !s.archived && s.attached === 0);
    expect(detached.map((s) => s.sessionId)).toEqual([id]);
    expect(row(r, other.id)?.archived).toBe(true);
  });

  test("★ at the detached cap, every detached session busy: TooManySessions, still archived", async () => {
    // Mutation: `unarchive` skips the detached-cap admission → it revives past the cap.
    const r = rig({ maxDetachedSessions: 1, hang: true });
    const id = await archivedSession(r);
    const attachment = { send: () => {} };
    const { hosted: busy } = r.host.open({ create: true }, attachment);
    busy.prompt("t1", [{ type: "text", text: "go" }]);
    for (let i = 0; i < 50 && !busy.liveness().busy; i++) {
      await Promise.resolve();
    }
    expect(busy.liveness().busy).toBe(true);
    busy.detach(attachment);
    expect(await code(r.host.unarchive(id))).toBe(DomainErrorCode.TooManySessions);
    expect(row(r, id)?.archived).toBe(true);
    expect(r.host.get(busy.id)).toBeDefined();
  });

  test("a host that keeps no archive (pod daemon, worker): UnknownSession", async () => {
    const r = rig({ persist: false });
    const { hosted } = r.host.open({ create: true }, { send: () => {} });
    r.host.close(hosted.id);
    expect(await code(r.host.unarchive(hosted.id))).toBe(DomainErrorCode.UnknownSession);
  });
});
