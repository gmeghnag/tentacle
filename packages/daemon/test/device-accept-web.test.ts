/**
 * `acceptDevice` × web grants (docs/feat/web-grant-core.md §3/§4): a key a live
 * grant holds completes a REAL Noise handshake as a `web` principal, registered
 * under `web:<grantId>`, and its connection is gated by the allowlist. Harness
 * as `device-accept.test.ts` (in-memory byte carriers, real responder).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import { DomainErrorCode, RpcError, RpcPeer, createByteCarrierPair } from "@tentacle/transport";
import { createChannelPair } from "@tentacle/transport";
import { noiseInitiator, publicKeyOf, systemRandom } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { Connection } from "../src/connection.ts";
import { acceptDevice } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity, readIdentity } from "../src/device-store.ts";
import { SessionHost } from "../src/session-host.ts";
import { WebGrantStore } from "../src/web-grants.ts";
import { TEST_PQ_ID, devicePq } from "./support/pq.ts";

const TEST_PROJECT = { key: "proj-0123456789ab", cwd: "/u/proj" };
const dirs: string[] = [];
const authorities: DeviceAuthority[] = [];
afterEach(() => {
  for (const a of authorities.splice(0)) a.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const key = (fill: number) => new Uint8Array(32).fill(fill);
const dummyHost = new SessionHost({
  defaultCwd: "/tmp",
  createAgent: () => {
    throw new Error("unused");
  },
});

/** A store with one paired phone, a grant for the browser key `key(7)`, and `acceptDevice` listening. */
async function grantedBrowser(options: { pairingOnly?: boolean } = {}) {
  const configDir = mkdtempSync(join(tmpdir(), "device-accept-web-"));
  dirs.push(configDir);
  const created = loadOrCreateIdentity(configDir, {
    name: "mac",
    now: 1_000,
    random: () => key(1),
  });
  if (!created.ok) throw new Error(created.reason);
  const phone = addDevice(configDir, {
    pqId: TEST_PQ_ID,
    project: TEST_PROJECT,
    publicKey: publicKeyOf(key(2)),
    name: "iPhone",
    now: 2_000,
  });
  if (!phone.ok) throw new Error(phone.reason);
  const grants = new WebGrantStore();
  const issued = grants.issue({
    issuerDeviceId: phone.device.id,
    browserKey: publicKeyOf(key(7)),
    browserPqId: TEST_PQ_ID,
    sessionId: "S",
    scope: "chat",
    label: "browser",
  });
  if (!issued.ok) throw new Error(issued.reason);
  const audit: string[] = [];
  const authority = new DeviceAuthority({
    project: TEST_PROJECT,
    configDir,
    pollIntervalMs: 10,
    onAudit: (line) => audit.push(line),
    webGrants: grants,
  });
  authorities.push(authority);
  const [daemon, browser] = createByteCarrierPair();
  let closed = false;
  const accepted = acceptDevice(
    {
      send: (d) => daemon.send(d),
      close: () => {
        closed = true;
        daemon.close();
      },
      setOnMessage: (h) => daemon.setOnMessage(h),
      setOnClose: (h) =>
        daemon.setOnClose(() => {
          closed = true;
          h();
        }),
    },
    {
      authority,
      sessionHost: dummyHost,
      isClosed: () => closed,
      onAudit: (line) => audit.push(line),
      ...(options.pairingOnly ? { pairingOnly: true } : {}),
    },
  );
  const identity = readIdentity(configDir);
  if (!identity.ok) throw new Error(identity.reason);
  const secure = await noiseInitiator(browser, {
    ...(await devicePq(identity.identity)),
    kem: bunPq,
    staticKey: key(7),
    remoteStatic: identity.identity.publicKey,
    random: systemRandom,
  });
  const asked: string[] = [];
  const peer = new RpcPeer(secure, {
    onRequest: async (method) => {
      asked.push(method);
      throw new Error("a browser is never asked");
    },
    onNotification: () => {},
  });
  return { grant: issued.grant, authority, grants, audit, peer, asked, release: accepted.release };
}

async function code(p: Promise<unknown>): Promise<number | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return error instanceof RpcError ? error.code : -1;
  }
}

describe("a grant key is a `web` principal", () => {
  test("handshake → web principal under web:<id>, audited; privileged calls are Unauthorized", async () => {
    // Mutation: build a `device` principal for the web verdict → `session/list`
    // is served instead of Unauthorized.
    const t = await grantedBrowser();
    try {
      await t.peer.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "web", version: "0" },
      });
      expect(t.audit).toContain(`web-open ${t.grant.id.slice(0, 8)}`);
      expect(t.authority.liveCount()).toBe(1);
      for (const [method, params] of [
        ["session/list", {}],
        ["session/resolve_permission", { sessionId: "S", requestId: "r", optionId: "allow_once" }],
        ["session/set_auto_accept", { sessionId: "S", on: true }],
        ["device/pair", { code: "K7M2QX9AB3", name: "x", perProject: true }],
        [
          "session/prompt",
          { sessionId: "OTHER", turnId: "t", content: [{ type: "text", text: "x" }] },
        ],
      ] as const) {
        expect([method, await code(t.peer.request(method, params))]).toEqual([
          method,
          DomainErrorCode.Unauthorized,
        ]);
      }
      // A revoke closes it at once.
      expect(t.authority.revokeWebGrant(t.grant.id)).toBe(true);
      expect(t.authority.liveCount()).toBe(0);
    } finally {
      t.peer.close();
      t.release();
    }
  });

  test("a pairing-only responder refuses a browser before any Connection", async () => {
    const t = await grantedBrowser({ pairingOnly: true });
    try {
      // The responder's resolve continuation runs after the initiator's.
      const deadline = Date.now() + 2000;
      while (!t.audit.some((l) => l.startsWith("web-refused")) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2));
      }
      expect(t.audit).toContain(`web-refused-pairing-only ${t.grant.id.slice(0, 8)}`);
      expect(t.authority.liveCount()).toBe(0);
    } finally {
      t.peer.close();
      t.release();
    }
  });
});

describe("Connection with a web principal", () => {
  const web = { kind: "web" as const, grantId: "g1", sessionId: "S", scope: "chat" as const };

  test("hooks trust is never asked of a browser: precheck only, else declined", async () => {
    // Mutation: drop the web branch in `askHooksTrust` → the browser is sent `hooks/trust`.
    const [d, ch] = createChannelPair();
    const conn = new Connection(d, dummyHost, undefined, { principal: web });
    const asked: string[] = [];
    new RpcPeer(ch, {
      onRequest: async (method) => {
        asked.push(method);
        return { trusted: true };
      },
      onNotification: () => {},
    });
    const ask = (
      conn as unknown as {
        askHooksTrust: (r: { folder: string; hash: string }) => Promise<boolean>;
      }
    ).askHooksTrust;
    expect(await ask({ folder: "/x", hash: "h" })).toBe(false);
    expect(asked).toEqual([]);
    const trusting = new Connection(createChannelPair()[0], dummyHost, undefined, {
      principal: web,
      hooksTrustPrecheck: () => "trusted",
    });
    const ask2 = (
      trusting as unknown as {
        askHooksTrust: (r: { folder: string; hash: string }) => Promise<boolean>;
      }
    ).askHooksTrust;
    expect(await ask2({ folder: "/x", hash: "h" })).toBe(true);
  });

  test("a declared permission_request is dropped (a browser never counts as an answering client)", async () => {
    // Mutation: drop the strip in `initialize` → the declared list keeps it.
    for (const updates of [["permission_request", "agent_message_chunk"], undefined]) {
      const [d, ch] = createChannelPair();
      const conn = new Connection(d, dummyHost, undefined, { principal: web });
      const peer = new RpcPeer(ch, { onRequest: async () => ({}), onNotification: () => {} });
      await peer.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: updates ? { updates } : {},
        clientInfo: { name: "web", version: "0" },
      });
      const declared = (conn as unknown as { updateTypes: readonly string[] | undefined })
        .updateTypes;
      expect(declared).toBeDefined();
      expect(declared?.includes("permission_request")).toBe(false);
      expect(declared?.includes("question_request")).toBe(false);
      expect(declared?.includes("agent_message_chunk")).toBe(true);
    }
  });
});
