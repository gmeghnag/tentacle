/** The browser-grant view (docs/feat/devices-web-grants.md T4): pure, no daemon. */
import { describe, expect, test } from "bun:test";
import { DomainErrorCode, JsonRpcErrorCode, type WebGrantInfo } from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import {
  expiresIn,
  parseDevicesArgs,
  resolveGrant,
  revokeOutcomeLine,
  webGrantErrorLine,
  webGrantLine,
  webGrantRows,
} from "../src/web-grants-view.ts";

const NOW = 1_000_000;

function grant(grantId: string, over: Partial<WebGrantInfo> = {}): WebGrantInfo {
  return {
    grantId,
    label: "Firefox",
    origin: "https://web.tentacle.so",
    sessionId: "sess-0123456789",
    scope: "chat",
    issuedAt: 1,
    expiresAt: NOW + 3_600_000,
    connected: false,
    mine: false,
    ...over,
  };
}

const A = `ab12${"0".repeat(28)}`;
const B = `ab12${"1".repeat(28)}`;
const C = `cd34${"0".repeat(28)}`;

describe("expiresIn", () => {
  test("boundaries", () => {
    expect(expiresIn(NOW, NOW)).toBe("expired");
    expect(expiresIn(NOW, NOW - 1)).toBe("expired");
    expect(expiresIn(NOW, NOW + 500)).toBe("in 1s");
    expect(expiresIn(NOW, NOW + 59_000)).toBe("in 59s");
    expect(expiresIn(NOW, NOW + 60_000)).toBe("in 1m");
    expect(expiresIn(NOW, NOW + 3_600_000)).toBe("in 1h 0m");
    expect(expiresIn(NOW, NOW + 3 * 3_600_000 + 12 * 60_000)).toBe("in 3h 12m");
  });
});

describe("webGrantRows", () => {
  test("sorted by expiry, ids cut to 8, title falls back to the session id", () => {
    const rows = webGrantRows(
      [
        grant(C, { expiresAt: NOW + 7_200_000, sessionTitle: "fix\nthe\u001b[31m bug" }),
        grant(A, { connected: true }),
      ],
      NOW,
    );
    expect(rows.map((r) => r.id8)).toEqual(["ab120000", "cd340000"]);
    expect(rows[0]?.session).toBe("sess-012");
    expect(rows[1]?.session).toBe("fix the [31m bug");
    expect(rows[0] && webGrantLine(rows[0])).toBe(
      "ab120000  Firefox · https://web.tentacle.so · chat · sess-012 · expires in 1h 0m · connected",
    );
    expect(rows[1] && webGrantLine(rows[1])).not.toContain("connected");
  });

  test("an expired grant says so, without 'expires expired'", () => {
    const [row] = webGrantRows([grant(A, { expiresAt: NOW })], NOW);
    expect(row && webGrantLine(row)).toContain("· expired");
    expect(row && webGrantLine(row)).not.toContain("expires");
  });

  test("a flagged grant carries the word auto-accept, an unflagged one does not", () => {
    const [on] = webGrantRows([grant(A, { autoAccept: true })], NOW);
    const [off] = webGrantRows([grant(B)], NOW);
    const [older] = webGrantRows([grant(C, { autoAccept: undefined })], NOW);
    expect(on && webGrantLine(on)).toContain("· auto-accept");
    expect(off && webGrantLine(off)).not.toContain("auto-accept");
    expect(older && webGrantLine(older)).not.toContain("auto-accept");
  });
});

describe("resolveGrant", () => {
  const grants = [grant(A), grant(B), grant(C)];
  test("one / none / many", () => {
    expect(resolveGrant(grants, "cd34")).toEqual({ kind: "one", grant: grant(C) });
    expect(resolveGrant(grants, "CD34")).toEqual({ kind: "one", grant: grant(C) });
    expect(resolveGrant(grants, "ffff")).toEqual({ kind: "none" });
    expect(resolveGrant(grants, "ab12")).toEqual({ kind: "many", ids: [A, B] });
  });
  test("short or not hex names nothing", () => {
    expect(resolveGrant(grants, "cd3")).toEqual({ kind: "short" });
    expect(resolveGrant(grants, "")).toEqual({ kind: "short" });
    expect(resolveGrant(grants, "Firefox")).toEqual({ kind: "short" });
  });
});

describe("lines", () => {
  test("webGrantErrorLine per code", () => {
    expect(webGrantErrorLine(new RpcError(DomainErrorCode.Unauthorized, "x"))).toContain(
      "tentacle daemon stop && tentacle daemon",
    );
    expect(webGrantErrorLine(new RpcError(DomainErrorCode.Unauthorized, "x"))).toContain(
      "browser access is off",
    );
    expect(webGrantErrorLine(new RpcError(JsonRpcErrorCode.MethodNotFound, "x"))).toBe(
      "browser access is off on this daemon",
    );
    expect(webGrantErrorLine(new Error("socket\nclosed"))).toBe(
      "the daemon could not be read: socket closed",
    );
  });

  test("revokeOutcomeLine", () => {
    const [row] = webGrantRows([grant(C)], NOW);
    if (!row) throw new Error("no row");
    expect(revokeOutcomeLine(row, true)).toBe("disconnected Firefox (cd340000)");
    expect(revokeOutcomeLine(row, false)).toBe("cd340000 was already gone");
  });

  test("parseDevicesArgs", () => {
    expect(parseDevicesArgs("/devices")).toEqual({ kind: "list" });
    expect(parseDevicesArgs("/devices  disconnect  ab12 ")).toEqual({
      kind: "disconnect",
      word: "ab12",
    });
    expect(parseDevicesArgs("/devices disconnect")).toEqual({ kind: "usage" });
    expect(parseDevicesArgs("/devices disconnect a b")).toEqual({ kind: "usage" });
    expect(parseDevicesArgs("/devices revoke ab12")).toEqual({ kind: "usage" });
  });
});
