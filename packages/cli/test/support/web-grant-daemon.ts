/**
 * A project daemon for the browser-grant tests (docs/feat/devices-web-grants.md
 * T5/T6): a REAL `Connection` with `webGrantAdmin` over an in-memory channel,
 * a spy behind it, and a record that names it. No socket, no process.
 */
import { Connection, type DaemonRecord, SessionHost, type WebGrantListing } from "@tentacle/daemon";
import { createChannelPair } from "@tentacle/transport";
import type { ProjectDaemonDeps } from "../../src/web-grants-admin.ts";

export const CWD = "/u/web-grants-project";
export const CONFIG = { configDir: "/nonexistent/web-grants", cwd: CWD };
export const NOW = 1_000_000;

export const GRANT_A = `ab12${"0".repeat(28)}`;
export const GRANT_B = `ab12${"1".repeat(28)}`;
export const GRANT_C = `cd34${"0".repeat(28)}`;

export function listing(grantId: string, label = "Firefox", autoAccept = false): WebGrantListing {
  return {
    grantId,
    label,
    origin: "https://web.tentacle.so",
    sessionId: "sess-0123456789",
    scope: "chat",
    issuedAt: 1,
    expiresAt: NOW + 3_600_000,
    connected: true,
    mine: false,
    autoAccept,
  };
}

export const RECORD = {
  pid: 4242,
  host: "127.0.0.1",
  port: 1,
  tls: false,
  cwd: CWD,
  startedAt: 1,
} as unknown as DaemonRecord;

export function fakeDaemon(grants: WebGrantListing[] = [listing(GRANT_C)]) {
  /** Every call the daemon saw, in order. */
  const calls: string[] = [];
  const state = { closed: 0, dials: 0, revokeResult: true, listError: false };
  const admin = {
    listWebGrants: () => {
      calls.push("list");
      if (state.listError) throw new Error("boom");
      return grants;
    },
    revokeWebGrant: (grantId: string) => {
      calls.push(`revoke ${grantId}`);
      return state.revokeResult;
    },
  };
  const host = new SessionHost({
    defaultCwd: CWD,
    createAgent: () => {
      throw new Error("unused");
    },
  });
  const deps: ProjectDaemonDeps = {
    records: () => [RECORD],
    alive: () => true,
    dial: () => async () => {
      state.dials += 1;
      const [daemon, client] = createChannelPair();
      new Connection(daemon, host, undefined, { webGrantAdmin: admin });
      const close = client.close.bind(client);
      client.close = () => {
        state.closed += 1;
        return close();
      };
      return client;
    },
  };
  return { deps, calls, state };
}
