/**
 * docs/feat/decision-guard.md D8, review full-branch F4 + round 2 F1: an ask the
 * HOST's guard held reaches the person on every host, but its reason line is
 * the host's own words. A `RemoteClient` hands that reason on only with the
 * `sharedAutoAccept` trust bit (the worker, `serve`); a pod's client never
 * carries it, so a pod's text never wears «Guardrail». This pins the WIRING in
 * `RemoteClient` (the router's rule is in `permission-router.test.ts`).
 * Mutation: pass `trustedHostGuard: true` to the router always → the untrusted
 * case is red.
 */
import { describe, expect, test } from "bun:test";
import { type AskView, PermissionBroker } from "@tentacle/core";
import { JsonRpcErrorCode, Method, Notification, PROTOCOL_VERSION } from "@tentacle/protocol";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

async function heldAsk(sharedAutoAccept: boolean): Promise<AskView["guard"]> {
  const [daemonCh, clientCh] = createChannelPair();
  const peer = new RpcPeer(daemonCh, {
    onRequest: async (method: string) => {
      if (method === Method.Initialize) {
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { tools: true, permissions: true },
        };
      }
      if (method === Method.Open)
        return { sessionId: "s1", epoch: "e", created: true, resync: false };
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, method);
    },
  });
  const seen: (AskView | undefined)[] = [];
  const broker = new PermissionBroker();
  broker.setRequester(async (_req, options) => {
    seen.push(options?.ask);
    return new Promise(() => {});
  });
  const client = new RemoteClient(clientCh, broker, undefined, {
    channelFactory: async () => {
      throw new Error("unused");
    },
    random: () => 0,
    ...(sharedAutoAccept ? { sharedAutoAccept: true } : {}),
  });
  await client.initialize();
  const session = client.newSession(undefined, "s1", undefined, { attach: {} });
  await session.open();
  peer.notify(Notification.SessionUpdate, {
    sessionId: "s1",
    seq: 1,
    update: {
      type: "permission_request",
      requestId: "r1",
      toolCallId: "c1",
      tool: "shell",
      title: "Run curl",
      options: [
        { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
        { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
      ],
      guard: { blocked: true, reason: "not what you asked for" },
    },
  });
  await until(() => seen.length === 1);
  client.close();
  return seen[0]?.guard;
}

describe("a host-held ask's reason through the RemoteClient (decision-guard D8)", () => {
  test("with the trust bit (worker, `serve`): held, with its reason", async () => {
    expect(await heldAsk(true)).toEqual({ reason: "not what you asked for" });
  });

  test("without it (a pod): still held — the person's — and no reason", async () => {
    expect(await heldAsk(false)).toEqual({});
  });
});
