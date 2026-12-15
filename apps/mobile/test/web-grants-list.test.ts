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
  origin: "https://web.tentacle.so",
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

  // docs/feat/web-grant-auto-accept.md: the state is a WORD, the switch holds the
  // rule (ON→OFF anywhere, OFF→ON only where this phone may grant it), and an
  // older daemon's row carries no switch at all.
  test("auto-accept: hidden when the daemon did not report it", () => {
    const rows = browserRows(computers, new Map(), time).filter((row) => row.kind === "grant");
    for (const row of rows) expect(row.kind === "grant" && row.autoAccept).toBeUndefined();
  });

  test("auto-accept: on→off on any row, off→on only for my chat grant", () => {
    const only = (over: Partial<WebGrantInfo>) =>
      browserRows(
        [{ id: "mac", name: "Mac", grants: { kind: "ok", grants: [grant(over)] } }],
        new Map(),
        time,
      );
    const on = only({ grantId: "a", autoAccept: true, mine: false });
    expect(on[0]?.kind === "grant" && on[0].autoAccept).toEqual({
      on: true,
      enabled: true,
      label: "Auto-accept on",
    });
    const offMine = only({ grantId: "b", autoAccept: false, mine: true, scope: "chat" });
    expect(offMine[0]?.kind === "grant" && offMine[0].autoAccept).toEqual({
      on: false,
      enabled: true,
      label: "Auto-accept off",
    });
    // Not mine, or read-only: the phone cannot switch it ON (OFF is still fine).
    const offOther = only({ grantId: "c", autoAccept: false, mine: false });
    expect(offOther[0]?.kind === "grant" && offOther[0].autoAccept?.enabled).toBe(false);
    const offRead = only({ grantId: "d", autoAccept: false, mine: true, scope: "read" });
    expect(offRead[0]?.kind === "grant" && offRead[0].autoAccept?.enabled).toBe(false);
    // A pending switch is not offered twice.
    const pending = browserRows(
      [{ id: "mac", name: "Mac", grants: { kind: "ok", grants: [grant({ autoAccept: true })] } }],
      new Map(),
      time,
      new Map([["mac:g", "pending"]]),
    );
    expect(pending[0]?.kind === "grant" && pending[0].autoAccept?.enabled).toBe(false);
  });
});
