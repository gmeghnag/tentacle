/**
 * The connect-a-browser reducer (docs/feat/web-grant-pairing.md §5): a pairing
 * QR is refused with its sentence; a failed authentication returns to the
 * sheet and never reaches `granting` (no RPC); every refusal and error maps
 * to a sentence, an unknown reason to a generic one.
 */
import { describe, expect, test } from "bun:test";
import { JsonRpcErrorCode, type WebPayload, formatWebPayload } from "@tentacle/protocol";
import {
  AUTH_FAILED_TEXT,
  AUTO_ACCEPT_UNSUPPORTED_TEXT,
  GENERIC_REFUSAL_TEXT,
  INITIAL_WEB_GRANT_FLOW,
  NOT_A_BROWSER_CODE_TEXT,
  PAIRING_QR_TEXT,
  REVOKE_FAILED_TEXT,
  SESSION_ENDED_TEXT,
  UNDELIVERED_TEXT,
  type WebGrantFlow,
  refusalText,
  shouldDeliver,
  shouldGrant,
  webGrantFlowReduce,
} from "../src/web-grant-flow.ts";

const card = formatWebPayload({
  key: new Uint8Array(32).fill(1),
  pqId: new Uint8Array(32).fill(2),
  rendezvous: new Uint8Array(16).fill(3),
  secret: new Uint8Array(32).fill(4),
  origin: "https://web.tentacle.so",
  label: "Firefox",
});
const params = {
  browserKey: "k".repeat(43),
  browserPqId: "q".repeat(43),
  label: "Firefox",
  origin: "https://web.tentacle.so",
  sessionId: "s1",
  scope: "chat" as const,
  ttlMs: 3_600_000,
};

function toGranting(): WebGrantFlow {
  let s = webGrantFlowReduce(INITIAL_WEB_GRANT_FLOW, { type: "scanned", text: card });
  s = webGrantFlowReduce(s, { type: "connect", params, computerName: "Mac" });
  return webGrantFlowReduce(s, { type: "auth", ok: true });
}

describe("webGrantFlowReduce", () => {
  test("a browser card → confirm; a pairing QR / anything else → its sentence", () => {
    const ok = webGrantFlowReduce(INITIAL_WEB_GRANT_FLOW, { type: "scanned", text: card });
    expect(ok.name).toBe("confirm");
    if (ok.name === "confirm") expect((ok.payload as WebPayload).label).toBe("Firefox");
    expect(
      webGrantFlowReduce(INITIAL_WEB_GRANT_FLOW, {
        type: "scanned",
        text: "tentacle://pair?v=3&k=x",
      }),
    ).toEqual({ name: "scanning", error: PAIRING_QR_TEXT });
    expect(
      webGrantFlowReduce(INITIAL_WEB_GRANT_FLOW, { type: "scanned", text: "https://x.example" }),
    ).toEqual({ name: "scanning", error: NOT_A_BROWSER_CODE_TEXT });
  });

  test("auth failure → back to confirm with its notice; never granting (no RPC)", () => {
    let s = webGrantFlowReduce(INITIAL_WEB_GRANT_FLOW, { type: "scanned", text: card });
    s = webGrantFlowReduce(s, { type: "connect", params, computerName: "Mac" });
    expect(s.name).toBe("authenticating");
    expect(shouldGrant(s)).toBe(false);
    s = webGrantFlowReduce(s, { type: "auth", ok: false });
    expect(s.name).toBe("confirm");
    expect(s.name === "confirm" && s.notice).toBe(AUTH_FAILED_TEXT);
    expect(shouldGrant(s)).toBe(false);
    // A late result for a cancelled attempt changes nothing.
    expect(
      webGrantFlowReduce(s, {
        type: "result",
        result: { status: "granted", grantId: "g", expiresAt: 1 },
      }),
    ).toBe(s);
  });

  test("granted → delivering → granted once the browser has the answer", () => {
    const s = toGranting();
    expect(shouldGrant(s)).toBe(true);
    const delivering = webGrantFlowReduce(s, {
      type: "result",
      result: { status: "granted", grantId: "g", expiresAt: 99 },
    });
    expect(delivering.name).toBe("delivering");
    expect(shouldDeliver(delivering)).toBe(true);
    expect(shouldGrant(delivering)).toBe(false);
    expect(webGrantFlowReduce(delivering, { type: "outcome", delivered: true })).toEqual({
      name: "granted",
      label: "Firefox",
      computerName: "Mac",
      expiresAt: 99,
    });
  });

  test("granted but undelivered → failed with the revoke effect; the revoke's result settles it", () => {
    const delivering = webGrantFlowReduce(toGranting(), {
      type: "result",
      result: { status: "granted", grantId: "g-7", expiresAt: 99 },
    });
    const failed = webGrantFlowReduce(delivering, { type: "outcome", delivered: false });
    expect(failed).toEqual({ name: "failed", message: UNDELIVERED_TEXT, revoke: "g-7" });
    expect(webGrantFlowReduce(failed, { type: "revoked", ok: true })).toEqual({
      name: "failed",
      message: UNDELIVERED_TEXT,
    });
    expect(webGrantFlowReduce(failed, { type: "revoked", ok: false })).toEqual({
      name: "failed",
      message: REVOKE_FAILED_TEXT,
    });
    // An outcome outside `delivering` changes nothing.
    expect(webGrantFlowReduce(toGranting(), { type: "outcome", delivered: false }).name).toBe(
      "granting",
    );
  });

  test("each known reason → its sentence; unknown → generic; session-not-live → back to the sheet", () => {
    for (const reason of ["ttl", "issuer-cap", "duplicate-key", "registry-key", "unavailable"]) {
      const s = webGrantFlowReduce(toGranting(), {
        type: "result",
        result: { status: "refused", reason },
      });
      expect(s.name).toBe("failed");
      expect(s.name === "failed" && s.message).toBe(refusalText(reason, "Mac"));
      expect(refusalText(reason, "Mac")).not.toBe(GENERIC_REFUSAL_TEXT);
    }
    const unknown = webGrantFlowReduce(toGranting(), {
      type: "result",
      result: { status: "refused", reason: "a-future-reason" },
    });
    expect(unknown.name === "failed" && unknown.message).toBe(GENERIC_REFUSAL_TEXT);
    const ended = webGrantFlowReduce(toGranting(), {
      type: "result",
      result: { status: "refused", reason: "session-not-live" },
    });
    expect(ended.name === "confirm" && ended.notice).toBe(SESSION_ENDED_TEXT);
  });

  test("a grant asked WITH auto-accept but echoed without it says so (older daemon)", () => {
    // docs/feat/web-grant-auto-accept.md decision 5: the echo is what the daemon
    // STORED; its absence is never a silent drop.
    const asked = { ...params, autoAccept: true };
    let s = webGrantFlowReduce(INITIAL_WEB_GRANT_FLOW, { type: "scanned", text: card });
    s = webGrantFlowReduce(s, { type: "connect", params: asked, computerName: "Mac" });
    s = webGrantFlowReduce(s, { type: "auth", ok: true });
    const plain = webGrantFlowReduce(s, {
      type: "result",
      result: { status: "granted", grantId: "g", expiresAt: 99 },
    });
    expect(plain.name).toBe("delivering");
    expect(plain.name === "delivering" && plain.notice).toBe(AUTO_ACCEPT_UNSUPPORTED_TEXT);
    // Echoed: no notice (the daemon applied it).
    const echoed = webGrantFlowReduce(s, {
      type: "result",
      result: { status: "granted", grantId: "g", expiresAt: 99, autoAccept: true },
    });
    expect(echoed.name === "delivering" && echoed.notice).toBeUndefined();
    // Not asked: never a notice.
    const notAsked = webGrantFlowReduce(toGranting(), {
      type: "result",
      result: { status: "granted", grantId: "g", expiresAt: 99 },
    });
    expect(notAsked.name === "delivering" && notAsked.notice).toBeUndefined();
  });

  test("MethodNotFound → update line; any other rejection → offline", () => {
    const old = webGrantFlowReduce(toGranting(), {
      type: "error",
      error: Object.assign(new Error("x"), { code: JsonRpcErrorCode.MethodNotFound }),
    });
    expect(old.name === "failed" && old.message).toBe(
      "Update tentacle on Mac to connect browsers.",
    );
    const down = webGrantFlowReduce(toGranting(), {
      type: "error",
      error: new Error("not connected to the daemon"),
    });
    expect(down.name === "failed" && down.message).toBe("Mac is offline.");
  });
});
