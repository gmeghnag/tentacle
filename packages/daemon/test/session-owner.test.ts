/**
 * Session ownership on disk (docs/feat/remote-access-u0a.md, slice U0a): the
 * version-6 ownership marker and the three pure decisions the daemon store and
 * the laptop store will share. Nothing calls them yet — U0b wires them.
 *
 * One table, each row asserting the reload and the laptop-write decision
 * TOGETHER: they go through one classifier, so a row that made them disagree is
 * a bug, and the invariant "for no read may both sides write" is checked over
 * every row at once.
 */
import { describe, expect, test } from "bun:test";
import {
  DAEMON_STATE_FORMAT,
  DAEMON_STATE_VERSION,
  DAEMON_STATE_VERSION_APPS,
  DAEMON_STATE_VERSION_NO_MEDIA,
  DAEMON_STATE_VERSION_OWNER,
  DAEMON_STATE_VERSION_SCHEDULES,
  DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES,
  type DaemonSidecar,
  encodeOwnerMarker,
  encodeSidecar,
  parseSidecar,
  parseStateFile,
  sidecarOf,
} from "../src/daemon-state-file.ts";
import type { DaemonSessionRecord } from "../src/persisted-session.ts";
import {
  type SidecarRead,
  laptopWriteRefusal,
  ownerOf,
  reloadDecision,
} from "../src/session-owner.ts";

const ID = "S";
const HEAD = { seq: 1, id: "log/1" };

/** A full v1–v5 daemon unit; `over` breaks it (or moves it). */
const unit = (schemaVersion: number, over: Record<string, unknown> = {}): unknown => ({
  format: DAEMON_STATE_FORMAT,
  schemaVersion,
  id: ID,
  logHead: HEAD,
  k: 0,
  tail: [],
  lastActiveAt: 1,
  updatedAt: 1,
  title: "t",
  turns: [],
  enqueueIds: [],
  returned: [],
  ...over,
});

/** A v6 ownership marker; `over` breaks it. */
const marker = (host: unknown, over: Record<string, unknown> = {}): unknown => ({
  format: DAEMON_STATE_FORMAT,
  schemaVersion: DAEMON_STATE_VERSION_OWNER,
  id: ID,
  host,
  logHead: HEAD,
  ...over,
});

const text = (value: unknown): SidecarRead => ({ status: "text", text: JSON.stringify(value) });
const raw = (body: string): SidecarRead => ({ status: "text", text: body });
const absent: SidecarRead = { status: "absent" };
const unreadable: SidecarRead = { status: "unreadable", reason: "EACCES: permission denied" };

interface Row {
  readonly name: string;
  readonly read: SidecarRead;
  readonly action: "ignore" | "load" | "refuse";
  readonly write: "allowed" | "daemon-owned" | "unreadable";
  /** The reason BOTH decisions give (`refuse`/`unreadable`), when asserted. */
  readonly reason?: RegExp;
  /** For a `load`: what the file is. */
  readonly file?: { readonly kind: "unit" | "marker"; readonly host?: "daemon" | "laptop" };
}

// 9 is the hand-over carry marker (docs/feat/hop-carry-schedules.md D2), 10 the
// guarded switch (docs/feat/decision-guard.md R4.1), so the unknown version is
// 11 — the NEXT one, whatever it becomes.
const UNKNOWN_VERSION =
  /state file schemaVersion 11 is not 1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9 or 10/;

/**
 * Every version's content lives in its own suite (attachments-store,
 * schedules, apps-session): here the version is what matters, and a unit of any
 * v1–v5 is accepted by the parser (a v2 tail without refs is equally valid as
 * either, a v3+ file need not carry its tables).
 */
const ROWS: readonly Row[] = [
  { name: "no state file", read: absent, action: "ignore", write: "allowed" },
  ...(
    [
      DAEMON_STATE_VERSION_NO_MEDIA,
      DAEMON_STATE_VERSION,
      DAEMON_STATE_VERSION_SCHEDULES,
      DAEMON_STATE_VERSION_WORKFLOW_SCHEDULES,
      DAEMON_STATE_VERSION_APPS,
    ] as const
  ).map((version) => ({
    name: `a v${version} daemon unit`,
    read: text(unit(version)),
    action: "load" as const,
    write: "daemon-owned" as const,
    file: { kind: "unit" as const },
  })),
  {
    name: "a marker owned by the daemon",
    read: text(marker("daemon")),
    action: "load",
    write: "daemon-owned",
    file: { kind: "marker", host: "daemon" },
  },
  {
    name: "a marker owned by the laptop",
    read: text(marker("laptop")),
    action: "ignore",
    write: "allowed",
  },
  {
    name: "a future version",
    read: text(unit(11)),
    action: "refuse",
    write: "unreadable",
    reason: UNKNOWN_VERSION,
  },
  {
    name: "an empty file",
    read: raw(""),
    action: "refuse",
    write: "unreadable",
    reason: /is not JSON/,
  },
  {
    name: "truncated JSON",
    read: raw('{"format":"tentacle-daemon-state"'),
    action: "refuse",
    write: "unreadable",
    reason: /is not JSON/,
  },
  {
    name: "another format",
    read: text(unit(1, { format: "tentacle.daemon-session" })),
    action: "refuse",
    write: "unreadable",
    reason: /not a tentacle daemon state file/,
  },
  {
    name: "another session's id",
    read: text(unit(1, { id: "other" })),
    action: "refuse",
    write: "unreadable",
    reason: /id "other" does not match the file name/,
  },
  {
    name: "a v1 file carrying a host",
    read: text(unit(1, { host: "laptop" })),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 1 state file carries "host" \(it must be 6\)/,
  },
  {
    name: "a v5 file carrying a host",
    read: text(unit(DAEMON_STATE_VERSION_APPS, { host: "daemon" })),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 5 state file carries "host" \(it must be 6\)/,
  },
  {
    name: "a marker with no host",
    read: text(marker(undefined)),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 6 state file has no "host"/,
  },
  {
    name: "a marker with an unknown host",
    read: text(marker("server")),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 6 state file has "host" "server", not "daemon" or "laptop"/,
  },
  {
    name: "a marker carrying a turn",
    read: text(marker("daemon", { turn: { turnId: "T", steering: [], steeringIds: [] } })),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 6 state file carries unknown key "turn"/,
  },
  {
    name: "a marker carrying schedules",
    read: text(marker("daemon", { schedules: [] })),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 6 state file carries unknown key "schedules"/,
  },
  {
    name: "a marker carrying an archive stamp",
    read: text(marker("laptop", { archivedAt: 2 })),
    action: "refuse",
    write: "unreadable",
    reason: /a schemaVersion 6 state file carries unknown key "archivedAt"/,
  },
  {
    name: "a marker with a bad logHead",
    read: text(marker("laptop", { logHead: { seq: 0, id: "x" } })),
    action: "refuse",
    write: "unreadable",
    reason: /"logHead" is malformed/,
  },
  {
    name: "a marker with a bad title",
    read: text(marker("laptop", { title: { text: "x", source: "nope" } })),
    action: "refuse",
    write: "unreadable",
    reason: /"title" has an invalid source/,
  },
  {
    name: "an unreadable state file",
    read: unreadable,
    action: "refuse",
    write: "unreadable",
    reason: /EACCES/,
  },
];

describe("reloadDecision and laptopWriteRefusal agree on every read", () => {
  for (const row of ROWS) {
    test(`${row.name}: reload ${row.action}, laptop write ${row.write}`, () => {
      const reload = reloadDecision(row.read, ID);
      expect(reload.action).toBe(row.action);
      if (reload.action === "refuse" && row.reason !== undefined) {
        expect(reload.reason).toMatch(row.reason);
      }
      if (reload.action === "load") {
        // Reversed on purpose: `expect`'s argument takes the RECEIVED type, and
        // the row's `file` is optional.
        expect(row.file?.kind).toBe(reload.file.kind);
        if (reload.file.kind === "marker") {
          expect(row.file?.host).toBe(reload.file.marker.host);
        }
      }
      const write = laptopWriteRefusal(row.read, ID);
      expect(write === null ? "allowed" : write.cause).toBe(row.write);
      if (write !== null && write.cause === "unreadable" && row.reason !== undefined) {
        expect(write.reason).toMatch(row.reason);
      }
    });
  }

  test("for no read may both sides write (the invariant, over every row)", () => {
    for (const row of ROWS) {
      const reload = reloadDecision(row.read, ID);
      const write = laptopWriteRefusal(row.read, ID);
      // allowed ⇔ ignore; load ⇒ daemon-owned; refuse ⇔ unreadable.
      expect(write === null).toBe(reload.action === "ignore");
      if (reload.action === "load") {
        expect(write === null ? "allowed" : write.cause).toBe("daemon-owned");
      }
      expect(reload.action === "refuse").toBe(write !== null && write.cause === "unreadable");
    }
  });

  test("an unreadable file is never 'absent' (both sides refuse it)", () => {
    // Mutation: treat `unreadable` as `absent` → the laptop writes over a file
    // it could not read, and the reload loads a session whose state is unknown.
    expect(laptopWriteRefusal(unreadable, ID)).toEqual({
      cause: "unreadable",
      reason: "EACCES: permission denied",
    });
    expect(reloadDecision(unreadable, ID)).toEqual({
      action: "refuse",
      reason: "EACCES: permission denied",
    });
  });
});

describe("ownerOf", () => {
  const sidecar: DaemonSidecar = {
    format: DAEMON_STATE_FORMAT,
    schemaVersion: DAEMON_STATE_VERSION_NO_MEDIA,
    id: ID,
    logHead: HEAD,
    k: 0,
    tail: [],
    lastActiveAt: 1,
    updatedAt: 1,
    title: "t",
    turns: [],
    enqueueIds: [],
    returned: [],
  };

  test("no file is the laptop's, a unit the daemon's, a marker its host's", () => {
    expect(ownerOf(null)).toBe("laptop");
    expect(ownerOf({ kind: "unit", sidecar })).toBe("daemon");
    expect(
      ownerOf({
        kind: "marker",
        marker: {
          format: DAEMON_STATE_FORMAT,
          schemaVersion: 6,
          id: ID,
          host: "daemon",
          logHead: HEAD,
        },
      }),
    ).toBe("daemon");
    expect(
      ownerOf({
        kind: "marker",
        marker: {
          format: DAEMON_STATE_FORMAT,
          schemaVersion: 6,
          id: ID,
          host: "laptop",
          logHead: HEAD,
        },
      }),
    ).toBe("laptop");
  });
});

describe("the v6 marker on disk", () => {
  test("it is version 6 and parses for both hosts, with and without a title", () => {
    expect(DAEMON_STATE_VERSION_OWNER).toBe(6);
    for (const host of ["daemon", "laptop"] as const) {
      for (const title of [
        undefined,
        "a plain title",
        { text: "Chosen", source: "user" as const },
      ]) {
        const encoded = encodeOwnerMarker({
          id: ID,
          host,
          logHead: HEAD,
          ...(title !== undefined ? { title } : {}),
        });
        expect(encoded.endsWith("\n")).toBe(true);
        expect(encoded.includes('"title"')).toBe(title !== undefined);
        const parsed = parseStateFile(encoded, ID);
        if (!parsed.ok) throw new Error(parsed.reason);
        expect(parsed.value).toEqual({
          kind: "marker",
          marker: {
            format: DAEMON_STATE_FORMAT,
            schemaVersion: DAEMON_STATE_VERSION_OWNER,
            id: ID,
            host,
            logHead: HEAD,
            ...(title !== undefined ? { title } : {}),
          },
        });
        expect(ownerOf(parsed.value)).toBe(host);
      }
    }
  });

  test("parseSidecar refuses a marker by its host (the persister needs no edit)", () => {
    for (const host of ["daemon", "laptop"] as const) {
      const parsed = parseSidecar(encodeOwnerMarker({ id: ID, host, logHead: HEAD }), ID);
      expect(parsed.ok ? "loaded" : parsed.reason).toBe(
        `the state file is an ownership marker (host "${host}"), not a daemon session state`,
      );
    }
  });

  test("a daemon unit still carries no host, and parses as its own kind", () => {
    const record: DaemonSessionRecord = {
      id: ID,
      cwd: "/w",
      model: "m",
      createdAt: 1,
      updatedAt: 2,
      title: "t",
      messages: [{ role: "user", content: "hi" }],
      lastActiveAt: 3,
      turns: [],
      enqueueIds: [],
      returned: [],
      logged: [],
      logHead: HEAD,
      paired: true,
      loadNotes: [],
    };
    const encoded = encodeSidecar(sidecarOf(record));
    expect(encoded.includes('"host"')).toBe(false);
    const parsed = parseStateFile(encoded, ID);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.value.kind).toBe("unit");
    expect(ownerOf(parsed.value)).toBe("daemon");
    // And a unit of every version is still a unit (no host check fires).
    for (const version of [1, 2, 3, 4, 5]) {
      const v = parseStateFile(JSON.stringify(unit(version)), ID);
      expect(v.ok ? v.value.kind : v.reason).toBe("unit");
    }
  });
});
