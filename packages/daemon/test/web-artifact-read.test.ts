/**
 * A browser reads the artifacts of its granted session (docs/fix/web-artifact-read.md),
 * through a real `Connection` with the `web` principal a real `DeviceAuthority`
 * issues, its close handle registered under `web:<grantId>` exactly as
 * `device-accept.ts` does.
 *
 * The properties (owner 2026-12-10): READ only, of the ONE granted session, only
 * for the grant's lifetime — a revoke or an expiry ends it, and a chunk that
 * finished loading after the grant ended never leaves the daemon.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  ATTACHMENT_CHUNK_BYTES,
  type ArtifactMeta,
  type ArtifactReadResult,
  DomainErrorCode,
  Method,
  PROTOCOL_VERSION,
} from "@tentacle/protocol";
import { ToolRegistry, presentTool } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { until, untilAsync } from "../../client/test/support/fakes.ts";
import { DeviceAuthority, type DeviceClose, WEB_LIVE_PREFIX } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { ArtifactStore, Connection, SessionHost } from "../src/index.ts";
import type { WebPrincipal } from "../src/web-allowlist.ts";
import { type WebGrantScope, WebGrantStore } from "../src/web-grants.ts";

const CHUNK = ATTACHMENT_CHUNK_BYTES;
const SIZE = 2 * CHUNK + 1000;
const HOUR = 60 * 60 * 1000;
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

function blob(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x & 0xff;
  }
  return out;
}

/** Turn 1 presents the workspace's one file, then ends; every later turn just ends. */
class Presenter implements ModelProvider {
  readonly id = "presenter";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    if (this.turn++ === 0) {
      yield {
        type: "tool_call",
        toolCall: {
          id: "call-1",
          name: "present",
          arguments: JSON.stringify({ title: "Photo", path: "out/photo.bin", id: "photo" }),
        },
      };
    }
    yield { type: "done" };
  }
}

/** Every session gets its own workspace, with its own distinct bytes. */
function host(): SessionHost {
  let seed = 1;
  return new SessionHost({
    defaultCwd: "/tmp/web-artifact-read",
    createAgent: (_cwd, ctx) => {
      const bytes = blob(SIZE, seed++);
      const env = {
        id: "e",
        exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        readFile: async () => "",
        writeFile: async () => {},
        readConfinedBytes: async () => ({ bytes, realPath: "/ws/out/photo.bin" }),
      } as unknown as ExecutionEnvironment;
      return {
        agent: new Agent({
          model: new Presenter(),
          tools: new ToolRegistry().register(presentTool),
          env,
          ...(ctx.artifacts ? { artifacts: ctx.artifacts } : {}),
        }),
        permissions: ctx.reuse?.permissions ?? new PermissionBroker(),
        ...(ctx.reuse?.grants ? { grants: ctx.reuse.grants } : {}),
        settingsReport: { carried: {}, overridden: {} },
      };
    },
  });
}

async function initialize(peer: RpcPeer): Promise<void> {
  await peer.request(Method.Initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
  });
}

/** A trusted client creates `sessionId`, which presents its file once; returns the meta. */
async function presented(h: SessionHost, sessionId: string): Promise<ArtifactMeta> {
  const [d, c] = createChannelPair();
  new Connection(d, h);
  const peer = new RpcPeer(c, { onRequest: async () => ({ trusted: false }) });
  await initialize(peer);
  await peer.request(Method.Open, { sessionId, create: true });
  await peer.request(Method.Prompt, {
    sessionId,
    turnId: "t1",
    content: [{ type: "text", text: "show me" }],
  });
  let listed: ArtifactMeta[] = [];
  await untilAsync(async () => {
    const r = (await peer.request(Method.ArtifactList, { sessionId })) as {
      artifacts: ArtifactMeta[];
    };
    listed = r.artifacts;
    return listed.length === 1;
  });
  const meta = listed[0];
  if (!meta) throw new Error("no artifact listed");
  return meta;
}

const key = (fill: number) => new Uint8Array(32).fill(fill);
const pq = (fill: number) => new Uint8Array(32).fill(fill ^ 0x80);
const dirs: string[] = [];
process.on("exit", () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A real authority + grant store (one paired phone), injected clock and poll. */
function authority() {
  const project = { key: "proj-0123456789ab", cwd: "/u/proj" };
  const configDir = mkdtempSync(join(tmpdir(), "web-artifact-read-"));
  dirs.push(configDir);
  const created = loadOrCreateIdentity(configDir, {
    name: "mac",
    now: 1_000,
    random: () => key(1),
  });
  if (!created.ok) throw new Error(created.reason);
  const added = addDevice(configDir, {
    project,
    publicKey: key(2),
    pqId: pq(2),
    name: "iPhone",
    now: 5_000,
  });
  if (!added.ok) throw new Error(added.reason);
  let at = 10_000;
  const polls: Array<() => void> = [];
  const grants = new WebGrantStore({ now: () => at });
  const auth = new DeviceAuthority({
    project,
    configDir,
    now: () => at,
    timers: {
      setInterval(fn: () => void) {
        polls.push(fn);
        return polls.length;
      },
      clearInterval() {},
    },
    webGrants: grants,
  });
  const issue = (scope: WebGrantScope, ttlMs?: number) => {
    const r = grants.issue({
      issuerDeviceId: added.device.id,
      browserKey: key(9),
      browserPqId: pq(9),
      sessionId: "S",
      scope,
      label: "browser",
      ...(ttlMs !== undefined ? { ttlMs } : {}),
    });
    if (!r.ok) throw new Error(r.reason);
    return r.grant;
  };
  return {
    auth,
    issue,
    advance: (ms: number) => {
      at += ms;
    },
    tick: () => {
      for (const fn of polls) fn();
    },
  };
}

interface Frame {
  id?: unknown;
  method?: string;
  result?: { data?: unknown };
  error?: { code?: number };
}

/**
 * A browser on a live `scope` grant for S: the principal is the authority's own
 * verdict, the close handle is registered as `device-accept.ts` registers it,
 * and the daemon end is spied (frames it sends, ids of the reads it receives).
 */
async function browser(
  h: SessionHost,
  a: ReturnType<typeof authority>,
  scope: WebGrantScope,
  ttlMs?: number,
) {
  const grant = a.issue(scope, ttlMs);
  const verdict = a.auth.authorize(key(9), pq(9));
  if (verdict === false || verdict.kind !== "web") throw new Error("the grant did not authorize");
  const principal: WebPrincipal = {
    kind: "web",
    grantId: verdict.grantId,
    sessionId: verdict.sessionId,
    scope: verdict.scope,
  };
  const [d, c] = createChannelPair();
  const sent: Frame[] = [];
  const readIds: unknown[] = [];
  const spied: DuplexChannel = {
    send: (text) => {
      sent.push(JSON.parse(text) as Frame);
      d.send(text);
    },
    close: () => d.close(),
    sendBytes: (b) => d.sendBytes(b),
    setOnBytes: (fn) => d.setOnBytes(fn),
    setOnMessage: (fn) =>
      d.setOnMessage((text) => {
        const frame = JSON.parse(text) as Frame;
        if (frame.method === Method.ArtifactRead) readIds.push(frame.id);
        fn(text);
      }),
    setOnClose: (fn) => d.setOnClose(fn),
  };
  const connection = new Connection(spied, h, () => {}, { principal });
  const handle: DeviceClose = {
    close: () => {
      connection.close();
      spied.close();
    },
  };
  a.auth.register(`${WEB_LIVE_PREFIX}${grant.id}`, handle);
  const peer = new RpcPeer(c, { onRequest: async () => ({ trusted: false }) });
  await initialize(peer);
  await peer.request(Method.Open, { sessionId: "S" });
  const read = (sessionId: string, sha256: string, offset: number) =>
    peer.request(Method.ArtifactRead, { sessionId, sha256, offset }) as Promise<ArtifactReadResult>;
  return { grant, peer, sent, readIds, read };
}

async function readAll(
  read: (sessionId: string, sha256: string, offset: number) => Promise<ArtifactReadResult>,
  meta: ArtifactMeta,
): Promise<Uint8Array> {
  const out = new Uint8Array(meta.size);
  for (let offset = 0; offset < meta.size; offset += CHUNK) {
    const r = await read("S", meta.sha256, offset);
    out.set(Buffer.from(r.data, "base64"), offset);
  }
  return out;
}

async function errorOf(run: () => Promise<unknown>): Promise<{ code?: number; data?: unknown }> {
  try {
    await run();
  } catch (error) {
    return error as { code?: number; data?: unknown };
  }
  throw new Error("expected a rejection");
}

/** S and S2, each presenting its own distinct file. */
async function twoSessions() {
  const h = host();
  const s = await presented(h, "S");
  const s2 = await presented(h, "S2");
  expect(s.sha256).not.toBe(s2.sha256);
  return { h, s, s2 };
}

describe("web artifact/read: the granted session's artifacts, for the grant's lifetime", () => {
  for (const scope of ["read", "chat"] as const) {
    test(`${scope} grant: the granted session's artifact, chunk by chunk, verifies against its meta`, async () => {
      const { h, s } = await twoSessions();
      const a = authority();
      try {
        const w = await browser(h, a, scope);
        const bytes = await readAll(w.read, s);
        expect(bytes.length).toBe(s.size);
        expect(sha(bytes)).toBe(s.sha256);
      } finally {
        a.auth.stop();
      }
    });
  }

  test("another session → Unauthorized at the gate, its store never consulted", async () => {
    const { h, s2 } = await twoSessions();
    const a = authority();
    try {
      const w = await browser(h, a, "chat");
      const e = await errorOf(() => w.read("S2", s2.sha256, 0));
      expect(e.code).toBe(DomainErrorCode.Unauthorized);
    } finally {
      a.auth.stop();
    }
  });

  test("another session's sha256 named under S → ArtifactUnavailable{unknown}", async () => {
    const { h, s2 } = await twoSessions();
    const a = authority();
    try {
      const w = await browser(h, a, "chat");
      const e = await errorOf(() => w.read("S", s2.sha256, 0));
      expect(e.code).toBe(DomainErrorCode.ArtifactUnavailable);
      expect(e.data).toEqual({ reason: "unknown" });
    } finally {
      a.auth.stop();
    }
  });

  test("an unknown sha256 → ArtifactUnavailable{unknown}", async () => {
    const { h } = await twoSessions();
    const a = authority();
    try {
      const w = await browser(h, a, "read");
      const e = await errorOf(() => w.read("S", "f".repeat(64), 0));
      expect(e.code).toBe(DomainErrorCode.ArtifactUnavailable);
      expect(e.data).toEqual({ reason: "unknown" });
    } finally {
      a.auth.stop();
    }
  });

  test("after a revoke: the next read rejects, no frame leaves the daemon, a redial is refused", async () => {
    const { h, s } = await twoSessions();
    const a = authority();
    try {
      const w = await browser(h, a, "chat");
      expect(sha(await readAll(w.read, s))).toBe(s.sha256);
      expect(a.auth.revokeWebGrant(w.grant.id)).toBe(true);
      const before = w.sent.length;
      await errorOf(() => w.read("S", s.sha256, 0));
      expect(w.sent.length).toBe(before);
      expect(a.auth.authorize(key(9), pq(9))).toBe(false);
    } finally {
      a.auth.stop();
    }
  });

  test("after expiry (the tick): the next read rejects, no frame leaves the daemon", async () => {
    const { h, s } = await twoSessions();
    const a = authority();
    try {
      const w = await browser(h, a, "read", HOUR);
      expect(sha(await readAll(w.read, s))).toBe(s.sha256);
      a.advance(HOUR);
      a.tick();
      const before = w.sent.length;
      await errorOf(() => w.read("S", s.sha256, 0));
      expect(w.sent.length).toBe(before);
      expect(a.auth.authorize(key(9), pq(9))).toBe(false);
    } finally {
      a.auth.stop();
    }
  });

  test("a read IN FLIGHT when the grant is revoked: the chunk never leaves the daemon", async () => {
    const { h, s } = await twoSessions();
    const a = authority();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    const realRead = ArtifactStore.prototype.read;
    ArtifactStore.prototype.read = async function (this: ArtifactStore, sha256, offset) {
      entered = true;
      await gate;
      return realRead.call(this, sha256, offset);
    };
    try {
      const w = await browser(h, a, "chat");
      const outcome = w.read("S", s.sha256, 0).then(
        () => "data",
        () => "rejected",
      );
      await until(() => entered && w.readIds.length === 1);
      const id = w.readIds[0];
      expect(a.auth.revokeWebGrant(w.grant.id)).toBe(true);
      release();
      // The daemon answers the read once the store resolves: poll for THAT frame.
      await until(() => w.sent.some((f) => f.id === id));
      const answers = w.sent.filter((f) => f.id === id);
      expect(answers.map((f) => f.result?.data === undefined)).toEqual([true]);
      expect(answers[0]?.error?.code).toBe(DomainErrorCode.UnknownSession);
      expect(await outcome).toBe("rejected");
    } finally {
      ArtifactStore.prototype.read = realRead;
      release();
      a.auth.stop();
    }
  });
});
