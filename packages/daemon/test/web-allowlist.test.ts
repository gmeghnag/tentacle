import { describe, expect, test } from "bun:test";
import { Method, Notification } from "@tentacle/protocol";
import { DomainErrorCode, RpcError } from "@tentacle/transport";
import {
  WEB_CHAT_METHODS,
  WEB_READ_METHODS,
  type WebPrincipal,
  assertWebAllowed,
  webNotificationAllowed,
} from "../src/web-allowlist.ts";

const chat: WebPrincipal = { kind: "web", grantId: "g1", sessionId: "s1", scope: "chat" };
const read: WebPrincipal = { ...chat, scope: "read" };

function refused(principal: WebPrincipal, method: string, params: unknown): boolean {
  try {
    assertWebAllowed(principal, method, params);
    return false;
  } catch (error) {
    expect(error).toBeInstanceOf(RpcError);
    expect((error as RpcError).code).toBe(DomainErrorCode.Unauthorized);
    return true;
  }
}

describe("assertWebAllowed", () => {
  test("every chat method passes only with the granted session id", () => {
    for (const method of WEB_CHAT_METHODS) {
      if (method === Method.WatchNext || method === Method.Unwatch) continue;
      expect(refused(chat, method, { sessionId: "s1" })).toBe(false);
      expect(refused(chat, method, { sessionId: "s2" })).toBe(true);
      expect(refused(chat, method, {})).toBe(true);
      expect(refused(chat, method, undefined)).toBe(true);
    }
  });

  test("watch_next / unwatch are keyed by the connection's own watch id", () => {
    expect(refused(chat, Method.WatchNext, { watchId: "w1" })).toBe(false);
    expect(refused(read, Method.Unwatch, { watchId: "w1" })).toBe(false);
  });

  test("read scope: read methods pass, prompt/enqueue/unqueue/send_now refused", () => {
    for (const method of WEB_READ_METHODS) {
      if (method === Method.WatchNext || method === Method.Unwatch) continue;
      expect(refused(read, method, { sessionId: "s1" })).toBe(false);
    }
    for (const method of [
      Method.Prompt,
      Method.Enqueue,
      Method.Unqueue,
      Method.SendNow,
      Method.BlobOpen,
    ]) {
      expect(refused(read, method, { sessionId: "s1" })).toBe(true);
    }
  });

  test("blob/open: chat scope on the granted session only (web-attachments OD1)", () => {
    const open = { id: "a".repeat(64), size: 10 };
    expect(refused(chat, Method.BlobOpen, { ...open, sessionId: "s1" })).toBe(false);
    expect(refused(chat, Method.BlobOpen, { ...open, sessionId: "s2" })).toBe(true);
    expect(refused(chat, Method.BlobOpen, open)).toBe(true);
    expect(refused(read, Method.BlobOpen, { ...open, sessionId: "s1" })).toBe(true);
    expect(WEB_READ_METHODS.has(Method.BlobOpen)).toBe(false);
  });

  test("artifact/read: both scopes, the granted session only (web-artifact-read); list stays denied", () => {
    const at = { sha256: "a".repeat(64), offset: 0 };
    for (const principal of [read, chat]) {
      expect(refused(principal, Method.ArtifactRead, { ...at, sessionId: "s1" })).toBe(false);
      expect(refused(principal, Method.ArtifactRead, { ...at, sessionId: "s2" })).toBe(true);
      expect(refused(principal, Method.ArtifactRead, at)).toBe(true);
      expect(refused(principal, Method.ArtifactList, { sessionId: "s1" })).toBe(true);
    }
  });

  test("denied by construction, even naming the granted session", () => {
    const denied = [
      Method.ResolvePermission,
      Method.SetAutoAccept,
      Method.DevicePair,
      Method.SessionList,
      Method.Close,
      Method.SessionDelete,
      // docs/feat/sessions-swipe.md F15: not on the allowlist.
      "session/unarchive",
      Method.Compact,
      Method.Reclaim,
      // Removed by generic-ask-questions (a question is an ordinary ask): unknown.
      "session/answer_question",
      "hooks/trust",
      "something/new",
    ];
    for (const method of denied) {
      expect(refused(chat, method, { sessionId: "s1" })).toBe(true);
    }
  });

  test("session/open: never create, seed, reopen, adopt or omit the id", () => {
    expect(refused(chat, Method.Open, { sessionId: "s1", since: undefined })).toBe(false);
    expect(refused(chat, Method.Open, { sessionId: "s1", reopen: false })).toBe(false);
    expect(refused(chat, Method.Open, { sessionId: "s1", reopen: true })).toBe(true);
    expect(refused(chat, Method.Open, { sessionId: "s1", adopt: true })).toBe(true);
    expect(refused(chat, Method.Open, { sessionId: "s1", create: true })).toBe(true);
    expect(refused(chat, Method.Open, { sessionId: "s1", messages: [] })).toBe(true);
    expect(refused(chat, Method.Open, { create: true })).toBe(true);
    expect(refused(read, Method.Open, {})).toBe(true);
  });
});

describe("webNotificationAllowed", () => {
  test("only session/cancel of the granted session, chat scope", () => {
    expect(webNotificationAllowed(chat, Notification.Cancel, { sessionId: "s1" })).toBe(true);
    expect(webNotificationAllowed(chat, Notification.Cancel, { sessionId: "s2" })).toBe(false);
    expect(webNotificationAllowed(read, Notification.Cancel, { sessionId: "s1" })).toBe(false);
  });

  test("blob/close: chat scope only, keyed by the connection's own stream id", () => {
    expect(webNotificationAllowed(chat, Notification.BlobClose, { stream: 1 })).toBe(true);
    expect(webNotificationAllowed(read, Notification.BlobClose, { stream: 1 })).toBe(false);
  });

  test("every other notification stays dropped", () => {
    for (const method of [Notification.BlobHave, "tunnel/data", "session/steer", "x/new"]) {
      expect(webNotificationAllowed(chat, method, { sessionId: "s1", stream: 1 })).toBe(false);
    }
  });
});
