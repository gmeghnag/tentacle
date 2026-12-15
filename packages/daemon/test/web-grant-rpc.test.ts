/**
 * `device/web_*` over RPC (docs/feat/web-grant-pairing.md §3, Tests G1–G6):
 * only a `device` principal reaches the grant API — a browser (`web`), a pod /
 * plain route / worker (`token`) and a pairing key are refused BEFORE the
 * issuer is touched, even when one is injected (so the PRINCIPAL check is
 * what is proven, not the capability's absence). The issuer is the
 * principal's id, never a parameter.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
} from "@tentacle/core";
import { PROTOCOL_VERSION, encodeBase64Url } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import type {
  WebGrantIssueOutcome,
  WebGrantIssuer,
  WebGrantListing,
  WebGrantRequest,
} from "../src/device-authority.ts";
import type { PairHandler } from "../src/pairing-handler.ts";
import { SessionHost } from "../src/session-host.ts";

const DEVICE = "d".repeat(64);
const SESSION = "S";

/** The minimal agent factory `SessionHost` requires (no turn is ever run). */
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

class SpyIssuer implements WebGrantIssuer {
  readonly issued: { issuerId: string; input: WebGrantRequest }[] = [];
  readonly listed: string[] = [];
  readonly revoked: string[] = [];
  readonly settled: { callerId: string; grantId: string; on: boolean }[] = [];
  readonly readFlags: string[] = [];
  /** What the spy says the flag is (the session's live read). */
  autoAccept = false;
  /** What the spy answers for a set ("ok" unless a test overrides it). */
  setOutcome: "ok" | "unknown" | "not-issuer" | "scope" = "ok";
  calls(): number {
    return this.issued.length + this.listed.length + this.revoked.length;
  }
  issueWebGrant(issuerId: string, input: WebGrantRequest): WebGrantIssueOutcome {
    this.issued.push({ issuerId, input });
    return { ok: true, grantId: "g1", expiresAt: 42, autoAccept: input.autoAccept === true };
  }
  listWebGrants(callerId: string): WebGrantListing[] {
    this.listed.push(callerId);
    return [
      {
        grantId: "g1",
        label: "Firefox",
        origin: "https://web.tentacle.so",
        sessionId: SESSION,
        scope: "chat",
        issuedAt: 1,
        expiresAt: 42,
        connected: false,
        mine: true,
        autoAccept: true,
      },
    ];
  }
  revokeWebGrant(grantId: string): boolean {
    this.revoked.push(grantId);
    return grantId === "g1";
  }
  setWebGrantAutoAccept(
    callerId: string,
    grantId: string,
    on: boolean,
  ): "ok" | "unknown" | "not-issuer" | "scope" {
    this.settled.push({ callerId, grantId, on });
    return this.setOutcome;
  }
  webGrantAutoAccept(grantId: string): boolean {
    this.readFlags.push(grantId);
    return this.autoAccept;
  }
}

const key = encodeBase64Url(new Uint8Array(32).fill(9));
const grantParams = (over: Record<string, unknown> = {}) => ({
  browserKey: key,
  browserPqId: key,
  label: "Firefox",
  origin: "https://web.tentacle.so",
  sessionId: SESSION,
  scope: "chat",
  ttlMs: 3_600_000,
  ...over,
});

async function setup(
  principal: ConnectionPrincipal,
  issuer: WebGrantIssuer | undefined,
  admin?: WebGrantIssuer,
) {
  const host = new SessionHost({ defaultCwd: "/tmp/web-grant-rpc", createAgent });
  // The live session comes from a separate token connection (a TUI on the computer).
  const [td, tc] = createChannelPair();
  new Connection(td, host);
  const owner = new RpcPeer(tc);
  await owner.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
  await owner.request("session/open", { sessionId: SESSION, create: true });
  const [d, c] = createChannelPair();
  new Connection(d, host, undefined, {
    principal,
    ...(issuer !== undefined ? { webGrants: issuer } : {}),
    ...(admin !== undefined ? { webGrantAdmin: admin } : {}),
  });
  const client = new RpcPeer(c);
  await client.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
  return { client, host };
}

async function codeOf(p: Promise<unknown>): Promise<number | undefined> {
  return p.then(
    () => undefined,
    (e: { code?: number }) => e.code,
  );
}

const UNAUTHORIZED = -32001;

const calls: [string, Record<string, unknown>][] = [
  ["device/web_grant", grantParams()],
  ["device/web_grants", {}],
  ["device/web_revoke", { grantId: "g1" }],
  ["device/web_grant_auto_accept", { grantId: "g1", autoAccept: true }],
];

describe("device/web_* principal gate", () => {
  test("G1: a browser (web) is refused all three; the issuer is never called", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup(
      { kind: "web", grantId: "g0", sessionId: SESSION, scope: "chat" },
      spy,
    );
    for (const [method, params] of calls) {
      expect(await codeOf(client.request(method, params))).toBe(UNAUTHORIZED);
    }
    expect(spy.calls()).toBe(0);
  });

  test("G2: a token principal (pod / plain route / worker) with an issuer present → Unauthorized", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "token" }, spy);
    for (const [method, params] of calls) {
      expect(await codeOf(client.request(method, params))).toBe(UNAUTHORIZED);
    }
    expect(spy.calls()).toBe(0);
  });

  test("G3: a pairing key → Unauthorized", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "pairing", pair: {} as unknown as PairHandler }, spy);
    for (const [method, params] of calls) {
      expect(await codeOf(client.request(method, params))).toBe(UNAUTHORIZED);
    }
    expect(spy.calls()).toBe(0);
  });

  test("G4: a device is granted; the issuer is the PRINCIPAL even with a forged issuer param", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "device", id: DEVICE }, spy);
    const result = await client.request(
      "device/web_grant",
      grantParams({ issuerDeviceId: "e".repeat(64), scope: "read" }),
    );
    expect(result).toEqual({ status: "granted", grantId: "g1", expiresAt: 42 });
    expect(spy.issued.length).toBe(1);
    // Absent, never defaulted: an older daemon's echo is absent too.
    expect("autoAccept" in (spy.issued[0]?.input ?? {})).toBe(false);
    expect(spy.issued[0]?.issuerId).toBe(DEVICE);
    expect(spy.issued[0]?.input.browserKey).toEqual(new Uint8Array(32).fill(9));
    expect(spy.issued[0]?.input.scope).toBe("read");
    expect(spy.issued[0]?.input.origin).toBe("https://web.tentacle.so");

    const listed = (await client.request("device/web_grants", {})) as {
      grants: { grantId: string; sessionTitle?: string }[];
    };
    expect(spy.listed).toEqual([DEVICE]);
    expect(listed.grants.map((g) => g.grantId)).toEqual(["g1"]);

    expect(await client.request("device/web_revoke", { grantId: "g1" })).toEqual({ revoked: true });
    expect(await client.request("device/web_revoke", { grantId: "nope" })).toEqual({
      revoked: false,
    });
  });

  test("G5: a session that is not live → refused session-not-live, nothing issued", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "device", id: DEVICE }, spy);
    const result = await client.request("device/web_grant", grantParams({ sessionId: "gone" }));
    expect(result).toEqual({ status: "refused", reason: "session-not-live" });
    expect(spy.issued.length).toBe(0);
  });

  test("G5b: an issuer refusal is a result, not an error", async () => {
    const spy = new SpyIssuer();
    spy.issueWebGrant = () => ({ ok: false, reason: "issuer-cap" });
    const { client } = await setup({ kind: "device", id: DEVICE }, spy);
    expect(await client.request("device/web_grant", grantParams())).toEqual({
      status: "refused",
      reason: "issuer-cap",
    });
  });

  // docs/feat/devices-web-grants.md D1: the laptop (plain route) lists and
  // revokes through the narrow admin capability, and never mints.
  test("G7: token + webGrantAdmin lists (callerId '') and revokes; mint stays refused", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "token" }, undefined, spy);
    const listed = (await client.request("device/web_grants", {})) as {
      grants: { grantId: string }[];
    };
    expect(spy.listed).toEqual([""]);
    expect(listed.grants.map((g) => g.grantId)).toEqual(["g1"]);
    expect(await client.request("device/web_revoke", { grantId: "g1" })).toEqual({ revoked: true });
    expect(spy.revoked).toEqual(["g1"]);
    expect(await codeOf(client.request("device/web_grant", grantParams()))).toBe(UNAUTHORIZED);
    expect(spy.issued.length).toBe(0);
  });

  test("G8: admin wired opens nothing to a web, pairing or device principal", async () => {
    const principals: ConnectionPrincipal[] = [
      { kind: "web", grantId: "g0", sessionId: SESSION, scope: "chat" },
      { kind: "pairing", pair: {} as unknown as PairHandler },
    ];
    for (const principal of principals) {
      const spy = new SpyIssuer();
      const { client } = await setup(principal, undefined, spy);
      for (const [method, params] of calls) {
        expect(await codeOf(client.request(method, params))).toBe(UNAUTHORIZED);
      }
      expect(spy.calls()).toBe(0);
    }
    // A device never borrows the admin capability: without the issuer it has none.
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "device", id: DEVICE }, undefined, spy);
    for (const [method, params] of calls) {
      expect(await codeOf(client.request(method, params))).toBe(-32601);
    }
    expect(spy.calls()).toBe(0);
  });

  test("G6: no issuer option (plain route, pod, worker) → MethodNotFound for a device", async () => {
    const { client } = await setup({ kind: "device", id: DEVICE }, undefined);
    for (const [method, params] of calls) {
      expect(await codeOf(client.request(method, params))).toBe(-32601);
    }
  });
});

// docs/feat/web-grant-auto-accept.md: the mint flag, the listing field and the
// `device/web_grant_auto_accept` method — all behind the same principal gate.
describe("device/web_grant_auto_accept", () => {
  test("H1: a device sets it; the issuer is the PRINCIPAL and the answer echoes the flag", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "device", id: DEVICE }, spy);
    expect(
      await client.request("device/web_grant_auto_accept", { grantId: "g1", autoAccept: true }),
    ).toEqual({ status: "set", autoAccept: true });
    expect(spy.settled).toEqual([{ callerId: DEVICE, grantId: "g1", on: true }]);
    expect(
      await client.request("device/web_grant_auto_accept", { grantId: "g1", autoAccept: false }),
    ).toEqual({ status: "set", autoAccept: false });
    expect(spy.settled[1]).toEqual({ callerId: DEVICE, grantId: "g1", on: false });
  });

  test("H2: every non-ok outcome is a bounded refusal, not an error", async () => {
    const cases = [
      ["not-issuer", "not-issuer"],
      ["scope", "auto-accept-scope"],
      ["unknown", "unknown-grant"],
    ] as const;
    for (const [outcome, reason] of cases) {
      const spy = new SpyIssuer();
      spy.setOutcome = outcome;
      const { client } = await setup({ kind: "device", id: DEVICE }, spy);
      expect(
        await client.request("device/web_grant_auto_accept", { grantId: "g1", autoAccept: true }),
      ).toEqual({ status: "refused", reason });
    }
  });

  test("H3: the mint passes the flag through and echoes what the issuer STORED", async () => {
    const spy = new SpyIssuer();
    const { client } = await setup({ kind: "device", id: DEVICE }, spy);
    expect(await client.request("device/web_grant", grantParams({ autoAccept: true }))).toEqual({
      status: "granted",
      grantId: "g1",
      expiresAt: 42,
      autoAccept: true,
    });
    expect(spy.issued[0]?.input.autoAccept).toBe(true);
    // No echo without the flag: the granted result keeps its old shape.
    expect(await client.request("device/web_grant", grantParams({ browserKey: key }))).toEqual({
      status: "granted",
      grantId: "g1",
      expiresAt: 42,
    });
    // The listing carries the flag (an older phone hides the switch when absent).
    const listed = (await client.request("device/web_grants", {})) as {
      grants: { autoAccept?: boolean }[];
    };
    expect(listed.grants[0]?.autoAccept).toBe(true);
  });
});
