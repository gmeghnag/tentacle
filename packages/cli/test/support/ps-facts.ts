/** Plain `ps` fact objects (no IO), shared by the pure `ps` tests. */
import type { DaemonRecord } from "@tentacle/daemon";
import type { SessionListEntry } from "@tentacle/protocol";
import type { DaemonFact, DaemonFault, PsFacts } from "../../src/ps-view.ts";
import type { Presence } from "../../src/tui-presence.ts";

export const HOME = "/Users/me";
export const NOW = 1_700_000_000_000;
export const MIN = 60_000;

export const record = (over: Partial<DaemonRecord> = {}): DaemonRecord => ({
  pid: 4242,
  host: "127.0.0.1",
  port: 7300,
  tls: false,
  cwd: "/Users/me/tentacle",
  startedAt: NOW - 3 * MIN,
  ...over,
});

export const entry = (over: Partial<SessionListEntry> = {}): SessionListEntry => ({
  sessionId: "a3f9c2aa-1111-4a45-9051-8a957fa31811",
  title: "fix login bug",
  cwd: "/Users/me/tentacle",
  createdAt: NOW - 60 * MIN,
  updatedAt: NOW - 1000,
  running: false,
  attached: 0,
  archived: false,
  ...over,
});

export const listed = (
  entries: SessionListEntry[],
  over: Partial<DaemonRecord> = {},
): DaemonFact => ({ kind: "listed", record: record(over), entries });

export const failed = (fault: DaemonFault, over: Partial<DaemonRecord> = {}): DaemonFact => ({
  kind: "fault",
  record: record(over),
  fault,
});

export const presence = (over: Partial<Presence> = {}): Presence => ({
  pid: 9120,
  sessionId: null,
  cwd: "/Users/me/tentacle",
  place: { kind: "local" },
  turn: "idle",
  since: NOW - 3 * MIN,
  ...over,
});

export const facts = (over: Partial<PsFacts> = {}): PsFacts => ({
  daemons: [],
  presence: [],
  runs: [],
  problems: [],
  ...over,
});

export const assistant: Partial<DaemonRecord> = {
  pid: 41210,
  port: 4001,
  cwd: "/Users/me/assistant",
  serveId: "abc",
  addresses: ["ws://host:4001/s/abc/e2e", "wss://relay.example/d/abc/e2e"],
};

/** Three live sessions and an archived one. */
export const three = [
  entry({ sessionId: "11111111-1111-4a45-9051-8a957fa31811" }),
  entry({ sessionId: "22222222-1111-4a45-9051-8a957fa31811" }),
  entry({ sessionId: "33333333-1111-4a45-9051-8a957fa31811" }),
  entry({ sessionId: "44444444-1111-4a45-9051-8a957fa31811", archived: true }),
];

/** A rendered line, as its cells: two or more spaces separate columns. */
export const cells = (line: string): string[] => line.trim().split(/ {2,}/);
