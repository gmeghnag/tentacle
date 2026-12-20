/**
 * feat/desktop-whole-pc, round 10 finding 3: every way a session ENDS tells
 * the desktop port, so its whole-PC consent and timers end with it. A client
 * that only detaches changes nothing.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import type { DesktopPort } from "../src/desktop-port.ts";
import type { Attachment } from "../src/hosted-session.ts";
import { SessionHost, type SessionHostOptions } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.reject(new Error("unused")),
  readFile: () => Promise.reject(new Error("unused")),
  writeFile: () => Promise.reject(new Error("unused")),
};
const model: ModelProvider = {
  id: "noop",
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "done" };
  },
};
const attach = (): Attachment => ({ send: () => {} });

function harness(extra: Partial<SessionHostOptions> = {}) {
  let now = 1_000;
  const ended: string[] = [];
  const desktop = {
    sessionEnded: (sessionId: string) => {
      ended.push(sessionId);
    },
    leaseView: () => ({}),
    watch: () => () => {},
    stop: () => false,
  } as unknown as DesktopPort;
  const host = new SessionHost({
    defaultCwd: "/tmp/desktop-session-end",
    now: () => now,
    persister: new SessionPersister({
      store: new SpyDaemonStore(),
      cwd: "/tmp/desktop-session-end",
      model: "m",
      onError: () => {},
    }),
    desktop,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const agent = new Agent({
        model,
        tools: new ToolRegistry(),
        env: noopEnv,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
    ...extra,
  });
  const detached = () => {
    const attachment = attach();
    const { hosted } = host.open({ create: true }, attachment);
    hosted.detach(attachment);
    return hosted;
  };
  return {
    host,
    ended,
    detached,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("a session's desktop state ends with the session", () => {
  test("session/close and delete", () => {
    const h = harness();
    const closed = h.detached();
    const deleted = h.detached();
    expect(h.host.close(closed.id)).toBe(true);
    expect(h.ended).toEqual([closed.id]);
    expect(h.host.delete(deleted.id)).toBe(true);
    expect(h.ended).toEqual([closed.id, deleted.id]);
  });

  test("the idle reaper", () => {
    const h = harness();
    const idle = h.detached();
    h.advance(60_000);
    expect(h.host.reapExpired({ idleTtlMs: 1_000 }).map((entry) => entry.id)).toEqual([idle.id]);
    expect(h.ended).toEqual([idle.id]);
  });

  test("the detached cap archives the idle victim", () => {
    const h = harness({ maxDetachedSessions: 1 });
    const victim = h.detached();
    h.advance(10);
    const next = h.host.open({ create: true }, attach());
    expect(next.created).toBe(true);
    expect(h.ended).toEqual([victim.id]);
    expect(h.host.list({}).sessions.find((s) => s.sessionId === victim.id)?.archived).toBe(true);
  });

  test("a client that only detaches changes nothing", () => {
    const h = harness();
    const attachment = attach();
    const { hosted } = h.host.open({ create: true }, attachment);
    hosted.detach(attachment);
    expect(h.ended).toEqual([]);
    expect(h.host.get(hosted.id)).toBeDefined();
  });
});
