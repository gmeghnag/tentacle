/**
 * «Connected browsers» (docs/feat/web-grant-pairing.md §5): status WORDS, the
 * expiry text, Disconnect pending/failed, an older daemon's row, sorted by
 * expiry across computers.
 */
import { describe, expect, test } from "bun:test";
import type { WebGrantInfo } from "@tentacle/protocol";
import { type ListComputer, browserRows } from "../src/web-grants-list.ts";

const grant = (over: Partial<WebGrantInfo>): WebGrantInfo => ({
  grantId: "g",
  label: "Firefox",
  origin: "https://app.tentacle.so",
  sessionId: "s",
  scope: "chat",
  issuedAt: 0,
  expiresAt: 100,
  connected: false,
  mine: true,
  ...over,
});
const time = (ms: number) => `t${ms}`;

const computers: ListComputer[] = [
  {
    id: "mac",
    name: "Mac",
    projectLabel: "tentacle",
    grants: {
      kind: "ok",
      grants: [
        grant({ grantId: "a", expiresAt: 300, connected: true }),
        grant({ grantId: "b", expiresAt: 100, scope: "read", label: "Safari" }),
      ],
    },
  },
  { id: "pc", name: "the second Mac", grants: { kind: "old" } },
  { id: "off", name: "Off", grants: { kind: "offline" } },
  {
    id: "mini",
    name: "Mini",
    grants: { kind: "ok", grants: [grant({ grantId: "c", expiresAt: 200 })] },
  },
];

describe("browserRows", () => {
  test("rows sorted by expiry, words for status, detail text; older daemon notice last", () => {
    const rows = browserRows(computers, new Map(), time);
    expect(rows.map((r) => r.key)).toEqual(["mac:b", "mini:c", "mac:a", "old:pc"]);
    const [b, , a, old] = rows;
    expect(b?.kind === "grant" && b.detail).toBe("Safari · tentacle · Read-only · expires t100");
    expect(b?.kind === "grant" && b.status).toBe("Not connected");
    expect(a?.kind === "grant" && a.status).toBe("Connected");
    expect(a?.kind === "grant" && a.action).toEqual({ label: "Disconnect", enabled: true });
    expect(old).toEqual({
      kind: "notice",
      key: "old:pc",
      text: "Update tentacle on the second Mac to connect browsers.",
    });
  });

  test("Disconnect pending is disabled; failed offers a retry with its reason", () => {
    const rows = browserRows(
      computers,
      new Map([
        ["mac:a", "pending"],
        ["mac:b", "failed"],
      ]),
      time,
    );
    const a = rows.find((r) => r.key === "mac:a");
    const b = rows.find((r) => r.key === "mac:b");
    expect(a?.kind === "grant" && a.action).toEqual({ label: "Disconnecting…", enabled: false });
    expect(b?.kind === "grant" && b.action).toEqual({ label: "Try again", enabled: true });
    expect(b?.kind === "grant" && typeof b.failed).toBe("string");
  });

  test("nothing anywhere → no rows", () => {
    expect(browserRows([{ id: "x", name: "X", grants: { kind: "offline" } }], new Map())).toEqual(
      [],
    );
  });
});
