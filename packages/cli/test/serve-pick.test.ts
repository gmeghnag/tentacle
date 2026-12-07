import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonRecord } from "@tentacle/daemon";
import {
  DAEMON_TLS_REFUSAL,
  DAEMON_TOKEN_REFUSAL,
  type DaemonPick,
  pickDaemon,
} from "../src/serve-pick.ts";

// docs/feat/remote-access.md RA1: which daemon a `/remote-control` hop dials, as
// a PURE pick over the records another process wrote. No daemon runs here: the
// records and the alive predicate are injected, so `0.0.0.0`, TLS and a dead pid
// are three rows of a table, not three machines.

let dir: string;
let other: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serve-pick-"));
  other = await mkdtemp(join(tmpdir(), "serve-pick-other-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
});

const record = (over: Partial<DaemonRecord> = {}): DaemonRecord => ({
  pid: 4242,
  host: "127.0.0.1",
  port: 7331,
  tls: false,
  cwd: dir,
  startedAt: 1000,
  ...over,
});

/** A pick over exactly these records, with every pid alive unless listed. */
const pickOf = (records: readonly DaemonRecord[], dead: readonly number[] = []): DaemonPick =>
  pickDaemon({ records, cwd: dir, alive: (pid) => !dead.includes(pid) });

/** The URL a hop would dial for exactly this one record (throws if not found). */
const urlOf = (over: Partial<DaemonRecord> = {}): string => {
  const picked = pickOf([record(over)]);
  if (picked.kind !== "found") {
    throw new Error(`expected a found pick, got ${picked.kind}: ${JSON.stringify(picked)}`);
  }
  return picked.url;
};

describe("pickDaemon: the daemon of THIS project, on loopback", () => {
  test("one live loopback record is found, with the ws URL to dial", () => {
    const picked = pickOf([record()]);
    expect(picked.kind === "found" ? picked.url : picked.kind).toBe("ws://127.0.0.1:7331");
    // The record itself rides along: RA3′ dials its port and reads its `serveId`.
    expect(picked.kind === "found" ? picked.record.pid : 0).toBe(4242);
  });

  test("localhost is the daemon's own loopback set, and `::1` is bracketed", () => {
    // D9: the daemon's strict set (ws-server.ts), never the CLI's `127.` prefix.
    expect(urlOf({ host: "localhost" })).toBe("ws://localhost:7331");
    expect(urlOf({ host: "::1", port: 8080 })).toBe("ws://[::1]:8080");
  });

  test("a trailing slash or a symlinked cwd still matches the same project", async () => {
    // `projectKey` is the SAME key the serve's store and authority use.
    expect(pickOf([record()]).kind).toBe("found");
    expect(pickOf([{ ...record(), cwd: `${dir}/` }]).kind).toBe("found");
    // A record written by a serve started through a symlink names the same project.
    const link = join(dir, "..", `serve-pick-link-${process.pid}`);
    await symlink(dir, link);
    try {
      expect(pickOf([{ ...record(), cwd: link }]).kind).toBe("found");
    } finally {
      await rm(link, { force: true });
    }
  });
});

describe("pickDaemon: `none` — nothing to dial (RA4 may then start one)", () => {
  test("no records at all", () => {
    expect(pickOf([])).toEqual({ kind: "none" });
  });

  test("dead pids are skipped, even though the record file is there", () => {
    // Mutation: drop the `alive` filter → this row returns a `found` for a
    // daemon that is gone, and the dial fails mid-hop.
    expect(pickOf([record()], [4242])).toEqual({ kind: "none" });
  });

  test("another project's daemon is never picked", () => {
    expect(pickOf([record({ cwd: other })])).toEqual({ kind: "none" });
  });
});

describe("pickDaemon: refusals — a live daemon the hop cannot dial (D7/D8)", () => {
  test("a non-loopback bind needs the token: refused, with the one line", () => {
    // D7: the record carries no token FACT, so a non-loopback bind is refused
    // here rather than dialled and rejected.
    for (const host of ["0.0.0.0", "::", "203.0.113.10", "box.tailnet.ts.net", "127.0.0.2"]) {
      expect(pickOf([record({ host })])).toEqual({
        kind: "refused",
        reason: "token",
        text: DAEMON_TOKEN_REFUSAL,
      });
    }
  });

  test("loopback + TLS is refused: the laptop does not know its CA (D8)", () => {
    // Mutation: dial `wss` → the hop trusts an unknown certificate.
    expect(pickOf([record({ tls: true })])).toEqual({
      kind: "refused",
      reason: "tls",
      text: DAEMON_TLS_REFUSAL,
    });
    // The token refusal is decided FIRST: a `wss` on 0.0.0.0 needs both.
    expect(pickOf([record({ tls: true, host: "0.0.0.0" })])).toMatchObject({ reason: "token" });
  });

  test("loopback started WITH --token is indistinguishable, so it is `found`", () => {
    // D7: RA3′ maps the dial's 401 to the same exported text; the record cannot
    // tell the two apart, and guessing would refuse a daemon that works.
    expect(pickOf([record()]).kind).toBe("found");
  });
});

describe("pickDaemon: two live records of one project (a stale twin)", () => {
  test("the newest start wins", () => {
    const picked = pickOf([
      record({ pid: 1, startedAt: 1000, port: 7001 }),
      record({ pid: 2, startedAt: 2000, port: 7002 }),
    ]);
    expect(picked.kind === "found" ? picked.record.pid : 0).toBe(2);
  });

  test("if the newest is refused, an older one is NOT used instead", () => {
    // One daemon per project is the store lock's rule; an older twin is stale,
    // and dialling it would land in a session nobody is hosting any more.
    // Mutation: fall back to the older record → this row returns `found`.
    expect(
      pickOf([
        record({ pid: 1, startedAt: 1000 }),
        record({ pid: 2, startedAt: 2000, host: "0.0.0.0" }),
      ]),
    ).toMatchObject({ kind: "refused", reason: "token" });
  });
});
