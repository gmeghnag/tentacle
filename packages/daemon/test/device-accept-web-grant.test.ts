/**
 * The phone mints, the browser enters, the phone revokes — over REAL Noise
 * (docs/feat/web-grant-pairing.md §3, Tests "device-accept-web"): a paired
 * phone calls `device/web_grant` on its own device connection for the fake
 * browser card's key; that key then completes a handshake as a `web`
 * principal; the phone's `device/web_revoke` closes the browser at once and
 * the next `authorize` is `false`. Memory only: the config dir is byte-for-byte
 * the same file list before and after, and a fresh authority + store over the
 * same dir lists nothing and denies the browser (a daemon restart).
 *
 * A separate file from `device-accept-web.test.ts` (S2's harness grants
 * directly in the store; this one never does).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
} from "@tentacle/core";
import {
  PROTOCOL_VERSION,
  encodeBase64Url,
  formatWebPayload,
  parseWebPayload,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createByteCarrierPair, createChannelPair } from "@tentacle/transport";
import { noiseInitiator, publicKeyOf, systemRandom } from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import { acceptDevice } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity, readIdentity } from "../src/device-store.ts";
import { SessionHost } from "../src/session-host.ts";
import { WebGrantStore } from "../src/web-grants.ts";
import { TEST_PQ_ID, devicePq } from "./support/pq.ts";

const TEST_PROJECT = { key: "proj-0123456789ab", cwd: "/u/proj" };
const dirs: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const key = (fill: number) => new Uint8Array(32).fill(fill);
const PHONE = key(2);
const BROWSER = key(7);

function createAgent() {
  const permissions = new PermissionBroker();
  const env = {
    id: "rec",
    async exec() {
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    async readFile() {
      return "";
    },
    async writeFile() {},
  } as unknown as ExecutionEnvironment;
  const agent = new Agent({
    model: { id: "idle", async *stream() {} },
    tools: new ToolRegistry(),
    env,
    requestPermission: (request: PermissionRequest, opts): Promise<PermissionResponse> =>
      permissions.request(request, opts),
  });
  return { agent, permissions };
}

function filesOf(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).sort();
}

async function world() {
  const configDir = mkdtempSync(join(tmpdir(), "device-accept-web-grant-"));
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
    publicKey: publicKeyOf(PHONE),
    name: "iPhone",
    now: 2_000,
  });
  if (!phone.ok) throw new Error(phone.reason);
  const host = new SessionHost({ defaultCwd: "/tmp/device-accept-web-grant", createAgent });
  // The live session, opened by a TUI on the computer (a token connection).
  const [td, tc] = createChannelPair();
  new Connection(td, host);
  const tui = new RpcPeer(tc);
  await tui.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
  await tui.request("session/open", { sessionId: "S", create: true });
  const audit: string[] = [];
  const grants = new WebGrantStore();
  const authority = new DeviceAuthority({
    project: TEST_PROJECT,
    configDir,
    pollIntervalMs: 10,
    onAudit: (line) => audit.push(line),
    webGrants: grants,
  });
  cleanups.push(() => authority.stop());
  const identity = readIdentity(configDir);
  if (!identity.ok) throw new Error(identity.reason);

  /** Dial `acceptDevice` as `staticKey` (signing with the test ML-DSA identity). */
  async function dial(staticKey: Uint8Array) {
    const [daemon, client] = createByteCarrierPair();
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
      { authority, sessionHost: host, isClosed: () => closed, onAudit: (l) => audit.push(l) },
    );
    if (!identity.ok) throw new Error(identity.reason);
    const secure = await noiseInitiator(client, {
      ...(await devicePq(identity.identity)),
      kem: bunPq,
      staticKey,
      remoteStatic: identity.identity.publicKey,
      random: systemRandom,
    });
    const peer = new RpcPeer(secure, {
      onRequest: async () => {
        throw new Error("never asked");
      },
      onNotification: () => {},
    });
    cleanups.push(() => {
      peer.close();
      accepted.release();
    });
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: "t", version: "0" },
    });
    return { peer, isClosed: () => closed };
  }
  return { configDir, authority, grants, audit, dial, host };
}

describe("phone grants → browser enters → phone revokes (real Noise)", () => {
  test("end to end with the fake browser card; memory only", async () => {
    const w = await world();
    // The fake browser card, exactly as S4/S5 will print it.
    const card = parseWebPayload(
      formatWebPayload({
        key: publicKeyOf(BROWSER),
        pqId: TEST_PQ_ID,
        rendezvous: new Uint8Array(16).fill(5),
        secret: new Uint8Array(32).fill(6),
        origin: "https://web.tentacle.so",
        label: "Firefox",
      }),
    );
    if (!card.ok) throw new Error(card.reason);
    expect(w.authority.authorize(card.payload.key, card.payload.pqId)).toBe(false);

    const phone = await w.dial(PHONE);
    const before = filesOf(w.configDir);
    const granted = (await phone.peer.request("device/web_grant", {
      browserKey: encodeBase64Url(card.payload.key),
      browserPqId: encodeBase64Url(card.payload.pqId),
      label: card.payload.label,
      origin: card.payload.origin,
      sessionId: "S",
      scope: "chat",
      ttlMs: 3_600_000,
    })) as { status: string; grantId: string };
    expect(granted.status).toBe("granted");
    expect(filesOf(w.configDir)).toEqual(before);

    const browser = await w.dial(BROWSER);
    expect(w.audit).toContain(`web-open ${granted.grantId.slice(0, 8)}`);
    const listed = (await phone.peer.request("device/web_grants", {})) as {
      grants: { grantId: string; connected: boolean; mine: boolean }[];
    };
    expect(listed.grants).toEqual([
      expect.objectContaining({ grantId: granted.grantId, connected: true, mine: true }),
    ]);

    expect(await phone.peer.request("device/web_revoke", { grantId: granted.grantId })).toEqual({
      revoked: true,
    });
    await until(() => browser.isClosed());
    expect(w.authority.authorize(card.payload.key, card.payload.pqId)).toBe(false);
    expect(phone.isClosed()).toBe(false);
    expect(filesOf(w.configDir)).toEqual(before);
  });

  // docs/feat/devices-web-grants.md T3: the revoke closes the browser whoever calls it.
  test("the laptop (token + webGrantAdmin) lists the browser and cuts it off", async () => {
    const w = await world();
    const phone = await w.dial(PHONE);
    const granted = (await phone.peer.request("device/web_grant", {
      browserKey: encodeBase64Url(publicKeyOf(BROWSER)),
      browserPqId: encodeBase64Url(TEST_PQ_ID),
      label: "Firefox",
      origin: "https://web.tentacle.so",
      sessionId: "S",
      scope: "chat",
      ttlMs: 3_600_000,
    })) as { status: string; grantId: string };
    expect(granted.status).toBe("granted");
    const browser = await w.dial(BROWSER);

    const [d, c] = createChannelPair();
    new Connection(d, w.host, undefined, { webGrantAdmin: w.authority });
    const laptop = new RpcPeer(c);
    await laptop.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    });
    const listed = (await laptop.request("device/web_grants", {})) as {
      grants: { grantId: string; connected: boolean; mine: boolean }[];
    };
    expect(listed.grants).toEqual([
      expect.objectContaining({ grantId: granted.grantId, connected: true, mine: false }),
    ]);
    expect(await laptop.request("device/web_revoke", { grantId: granted.grantId })).toEqual({
      revoked: true,
    });
    await until(() => browser.isClosed());
    expect(w.authority.authorize(publicKeyOf(BROWSER), TEST_PQ_ID)).toBe(false);
    expect(phone.isClosed()).toBe(false);
  });

  test("a restart forgets every grant: a fresh authority + store lists nothing, denies the browser", async () => {
    const w = await world();
    const phone = await w.dial(PHONE);
    const granted = (await phone.peer.request("device/web_grant", {
      browserKey: encodeBase64Url(publicKeyOf(BROWSER)),
      browserPqId: encodeBase64Url(TEST_PQ_ID),
      label: "Firefox",
      origin: "https://web.tentacle.so",
      sessionId: "S",
      scope: "read",
      ttlMs: 3_600_000,
    })) as { status: string };
    expect(granted.status).toBe("granted");
    const fresh = new DeviceAuthority({
      project: TEST_PROJECT,
      configDir: w.configDir,
      timers: { setInterval: () => 0, clearInterval() {} },
      webGrants: new WebGrantStore(),
    });
    cleanups.push(() => fresh.stop());
    expect(fresh.listWebGrants("anyone")).toEqual([]);
    expect(fresh.authorize(publicKeyOf(BROWSER), TEST_PQ_ID)).toBe(false);
  });
});
