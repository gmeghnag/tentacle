/**
 * `tentacle ps`'s rows and lines (docs/feat/tentacle-ps.md Design 4), pure: no
 * IO, no clock, no network. `ps-cmd.ts` gathers the facts (daemon listings, the
 * presence records, the kept runs) and this module decides every row and every
 * string, so a listing is understood and tested in one place (AGENTS §7).
 *
 * Trust (AGENTS §7, a pod is not trusted): a title, a cwd, a state word coming
 * from a daemon, a pod or a presence file is `untrustedText`-cleaned before it
 * is a row's cell. `untrustedText` never changes what a row MEANS.
 */
import { shortSessionIds } from "@tentacle/core";
import type { DaemonRecord } from "@tentacle/daemon";
import { MAX_PAIRING_ADDRESSES, type SessionListEntry } from "@tentacle/protocol";
import { formatMount, padColumns } from "./kept.ts";
import type { Presence } from "./tui-presence.ts";
import { untrustedText } from "./untrusted-text.ts";

/** Why a live daemon's sessions could not be listed (one words it, the row shows it). */
export type DaemonFault =
  | { readonly kind: "not_responding" }
  | { readonly kind: "needs_token" }
  | { readonly kind: "tls" }
  /** `theirs` absent: the daemon did not say which version it is. */
  | { readonly kind: "other_version"; readonly theirs?: number }
  | { readonly kind: "too_old" }
  | { readonly kind: "failed"; readonly reason: string };

/** One live daemon: what it listed, or why it did not. */
export type DaemonFact =
  | {
      readonly kind: "listed";
      readonly record: DaemonRecord;
      readonly entries: readonly SessionListEntry[];
      /** The listing stopped at the bound (`PS_DAEMON_TIMEOUT_MS`): rows so far shown. */
      readonly cut?: boolean;
    }
  | { readonly kind: "fault"; readonly record: DaemonRecord; readonly fault: DaemonFault };

/** A kept detached run's laptop-side state (`relayRow`): never an engine call. */
export interface RunFact {
  readonly name: string;
  readonly engine: string;
  /** `run-state.ts`'s `statusOf` text: `attached`, `idle · not saved`… */
  readonly state: string;
  readonly attached: readonly number[];
  readonly sessionId?: string;
}

/** Everything the list is built from: IO's answer, gathered in parallel. */
export interface PsFacts {
  readonly daemons: readonly DaemonFact[];
  /** Live terminals (`readPresence`). */
  readonly presence: readonly Presence[];
  /** Kept runs (laptop files only: `ps` never dials an engine, OD4). */
  readonly runs: readonly RunFact[];
  /** Unreadable / unknown-version files, one line each (OD6). */
  readonly problems: readonly string[];
}

/** One line of the table (and the block of `-v`). */
export interface PsRow {
  /** The full uid, or `null` where no session id is known. */
  readonly id: string | null;
  readonly session: string;
  readonly where: string;
  readonly state: string;
  readonly clients: string;
  /** The full folder, for `-v`. */
  readonly cwd: string;
  readonly title: string;
  /** The terminals on it: the presence pids, and a run's attachers. */
  readonly pids: readonly number[];
  readonly daemon?: { readonly pid: number; readonly port: number; readonly cwd: string };
  readonly engine?: string;
  /** A DAEMON that did not list, not a session: DAEMONS shows it, `-v` still does. */
  readonly fault?: true;
}

/** One line of the DAEMONS table: one per daemon record. */
export interface PsDaemonRow {
  readonly folder: string;
  readonly pid: number;
  readonly port: number;
  /** The non-archived sessions listed; `N+` when the listing was cut; `?` unlisted. */
  readonly sessions: string;
  /** Whether it runs with the relay enabled (`relayWord`), not "connected now". */
  readonly relay: "on" | "off" | "?";
  readonly state: string;
}

export interface PsView {
  /** The session rows, plus the fault rows `-v` shows. */
  readonly rows: readonly PsRow[];
  /** One per daemon record, in record order. */
  readonly daemons: readonly PsDaemonRow[];
  /** Dim lines on STDERR: unreadable files, a cut listing. */
  readonly notes: readonly string[];
}

/** `now`, `Nm`, `Nh`, `Nd`: a future stamp is `?`. */
export function ageOf(now: number, since: number): string {
  const ms = now - since;
  if (!Number.isFinite(ms) || ms < 0) {
    return "?";
  }
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** A count of pids: `1 term`, `2 terms`, and their pids when asked. */
function termCount(n: number): string {
  return `${n} ${n === 1 ? "term" : "terms"}`;
}

function terms(pids: readonly number[], withPids: boolean): string {
  const sorted = [...pids].sort((a, b) => a - b);
  if (!withPids || sorted.length === 0) {
    return termCount(sorted.length);
  }
  return `${termCount(sorted.length)} (pid ${sorted.join(", ")})`;
}

/** The CLIENTS cell of a listed daemon session: its own breakdown, else what it says. */
function clientsCell(entry: SessionListEntry): string {
  const clients = entry.clients;
  if (clients !== undefined) {
    const parts: string[] = [];
    if (clients.app > 0) {
      parts.push(clients.app === 1 ? "phone" : `${clients.app} phones`);
    }
    if (clients.terminal > 0) {
      parts.push(termCount(clients.terminal));
    }
    if (clients.other > 0) {
      parts.push(`${clients.other} other`);
    }
    return parts.length === 0 ? "—" : parts.join(", ");
  }
  // An older daemon: `attached` alone cannot say who — never a guessed breakdown (OD3).
  return entry.attached === 0 ? "—" : `${entry.attached} clients`;
}

/** STATE of a daemon session: running, waiting on the user, else idle for how long. */
function stateCell(entry: SessionListEntry, now: number): string {
  if (entry.running) {
    return "turn running";
  }
  const asks = entry.asks ?? 0;
  if (asks > 0) {
    return `waiting for you (${asks})`;
  }
  return `idle ${ageOf(now, entry.updatedAt)}`;
}

export function faultState(fault: DaemonFault): string {
  switch (fault.kind) {
    case "not_responding":
      return "not responding";
    case "needs_token":
      return "needs a token";
    case "tls":
      return "TLS — not asked";
    case "other_version":
      return `other version${fault.theirs !== undefined ? ` (v${fault.theirs})` : ""}`;
    case "too_old":
      return "too old to list";
    case "failed":
      return `failed: ${untrustedText(fault.reason)}`;
  }
}

const whereOfDaemon = (record: DaemonRecord, home: string): string =>
  `daemon ${untrustedText(formatMount(record.cwd, home))}`;

/**
 * The record carries no relay flag: `serve` appends `<relay>/d/<serveId>/e2e` to
 * `addresses` exactly when the relay is on. That one is LAST and the list is cut
 * at its cap, so a full list without it says nothing.
 */
function relayWord(record: DaemonRecord): PsDaemonRow["relay"] {
  const { serveId, addresses = [] } = record;
  if (serveId === undefined) {
    return "?";
  }
  if (addresses.some((address) => address.endsWith(`/d/${serveId}/e2e`))) {
    return "on";
  }
  return addresses.length >= MAX_PAIRING_ADDRESSES ? "?" : "off";
}

/** SESSIONS of a daemon: never guessed for one that did not list. */
function sessionCount(fact: DaemonFact): string {
  if (fact.kind === "fault") {
    return "?";
  }
  const live = fact.entries.filter((entry) => !entry.archived).length;
  return `${live}${fact.cut === true ? "+" : ""}`;
}

function daemonRowOf(fact: DaemonFact, home: string): PsDaemonRow {
  const { record } = fact;
  return {
    folder: untrustedText(formatMount(record.cwd, home)),
    pid: record.pid,
    port: record.port,
    sessions: sessionCount(fact),
    relay: relayWord(record),
    state: fact.kind === "fault" ? faultState(fact.fault) : "ok",
  };
}

/**
 * The rows, in the documented order: the daemons' sessions (most recently
 * changed first), then the local terminals (newest first), then the pod runs
 * (by name). A uid is ONE row: a daemon listing wins over a terminal's claim
 * (a hand-over in flight), and that terminal then counts on the daemon's row.
 */
export function psRows(facts: PsFacts, now: number, home: string): PsView {
  const notes: string[] = [...facts.problems];
  const daemonRows: PsRow[] = [];
  const shown = new Set<string>();
  /** uid → the local terminals on it (they count on whatever row shows it). */
  const terminalsOf = new Map<string, number[]>();

  for (const fact of facts.daemons) {
    if (fact.kind === "fault") {
      daemonRows.push({
        fault: true,
        id: null,
        session: "—",
        where: whereOfDaemon(fact.record, home),
        state: faultState(fact.fault),
        clients: "?",
        cwd: fact.record.cwd,
        title: "",
        pids: [],
        daemon: { pid: fact.record.pid, port: fact.record.port, cwd: fact.record.cwd },
      });
      continue;
    }
    if (fact.cut === true) {
      notes.push(`listing of daemon pid ${fact.record.pid} cut at the timeout`);
    }
    const live = fact.entries.filter((entry) => !entry.archived);
    for (const entry of [...live].sort(
      (a, b) => b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : 1),
    )) {
      if (shown.has(entry.sessionId)) {
        continue;
      }
      shown.add(entry.sessionId);
      const title = untrustedText(entry.title);
      daemonRows.push({
        id: entry.sessionId,
        session: title,
        where: whereOfDaemon(fact.record, home),
        state: stateCell(entry, now),
        clients: clientsCell(entry),
        cwd: fact.record.cwd,
        title,
        pids: [],
        daemon: { pid: fact.record.pid, port: fact.record.port, cwd: fact.record.cwd },
      });
    }
  }

  for (const live of facts.presence) {
    if (live.sessionId === null) {
      continue;
    }
    const pids = terminalsOf.get(live.sessionId) ?? [];
    pids.push(live.pid);
    terminalsOf.set(live.sessionId, pids);
  }

  const localRows: PsRow[] = [];
  const localSeen = new Set<string>();
  for (const live of [...facts.presence].sort((a, b) => b.since - a.since || a.pid - b.pid)) {
    if (live.place.kind !== "local") {
      continue;
    }
    // A session the daemon already lists keeps ONE row (the daemon's truth).
    const key = live.sessionId !== null && shown.has(live.sessionId) ? live.sessionId : null;
    if (key !== null) {
      continue;
    }
    const groupKey = live.sessionId ?? `pid:${live.pid}`;
    if (localSeen.has(groupKey)) {
      continue;
    }
    localSeen.add(groupKey);
    const pids = live.sessionId !== null ? (terminalsOf.get(live.sessionId) ?? []) : [live.pid];
    const title = untrustedText(live.title ?? "(terminal session)");
    localRows.push({
      id: live.sessionId,
      session: title,
      where: `local ${untrustedText(formatMount(live.cwd, home))}`,
      state: live.turn === "running" ? "turn running" : `idle ${ageOf(now, live.since)}`,
      clients: terms(pids, true),
      cwd: live.cwd,
      title,
      pids,
    });
  }

  // Pods: a kept detached run (laptop files), plus any terminal saying it is on one
  // (`/remote-control` moved it there) — merged by workload name.
  const podRows: PsRow[] = [];
  const runs = new Map(facts.runs.map((run) => [run.name, run]));
  for (const run of [...facts.runs].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const pids = [
      ...run.attached,
      ...facts.presence
        .filter((p) => p.place.kind === "pod" && p.place.name === run.name)
        .map((p) => p.pid),
    ];
    const title = `(pod) ${untrustedText(run.name)}`;
    podRows.push({
      id: run.sessionId ?? null,
      session: title,
      where: untrustedText(run.engine),
      state: untrustedText(run.state),
      clients: pids.length === 0 ? "—" : terms(pids, true),
      cwd: "",
      title,
      pids,
      engine: untrustedText(run.engine),
    });
  }
  for (const live of facts.presence) {
    if (live.place.kind !== "pod" || runs.has(live.place.name)) {
      continue;
    }
    const title = `(pod) ${untrustedText(live.place.name)}`;
    podRows.push({
      id: live.sessionId,
      session: title,
      where: untrustedText(live.place.engine),
      state: live.turn === "running" ? "turn running" : `idle ${ageOf(now, live.since)}`,
      clients: terms([live.pid], true),
      cwd: live.cwd,
      title,
      pids: [live.pid],
      engine: untrustedText(live.place.engine),
    });
  }

  return {
    rows: [...daemonRows, ...localRows, ...podRows],
    daemons: facts.daemons.map((fact) => daemonRowOf(fact, home)),
    notes,
  };
}

/** The short id of every row's uid, lengthened when two share a prefix. */
export function shortIds(rows: readonly PsRow[]): Map<string, string> {
  return shortSessionIds(rows.map((row) => row.id).filter((id): id is string => id !== null));
}

const HEADER = ["ID", "SESSION", "WHERE", "STATE", "CLIENTS"] as const;

function cells(row: PsRow, shorts: Map<string, string>): string[] {
  return [
    row.id !== null ? (shorts.get(row.id) ?? row.id) : "—",
    row.session,
    row.where,
    row.state,
    row.clients,
  ];
}

/** The rows that ARE sessions: a daemon's fault row belongs to DAEMONS. */
const sessionRows = (rows: readonly PsRow[]): PsRow[] => rows.filter((row) => row.fault !== true);

/** The table (header + one line per session); no sessions ⇒ the header only. */
export function renderPsTable(rows: readonly PsRow[]): string[] {
  const shown = sessionRows(rows);
  const shorts = shortIds(shown);
  return padColumns([HEADER, ...shown.map((row) => cells(row, shorts))]);
}

const DAEMON_HEADER = ["FOLDER", "PID", "PORT", "SESSIONS", "RELAY", "STATE"] as const;

/** The DAEMONS table (header + one line per daemon). */
export function renderDaemonTable(daemons: readonly PsDaemonRow[]): string[] {
  return padColumns([
    DAEMON_HEADER,
    ...daemons.map((d) => [d.folder, String(d.pid), String(d.port), d.sessions, d.relay, d.state]),
  ]);
}

/** `ps --daemons -v`: one block per daemon. */
export function renderDaemonVerbose(daemons: readonly PsDaemonRow[]): string[] {
  return daemons.flatMap((d) => [
    `pid ${d.pid} · ${d.folder}`,
    `  port      ${d.port}`,
    `  sessions  ${d.sessions}`,
    `  relay     ${d.relay}`,
    `  state     ${d.state}`,
  ]);
}

/**
 * One note per daemon that did not list, for the views that show neither DAEMONS
 * nor the fault blocks (`--sessions`, `-q`): its sessions are never silently gone.
 */
export function unlistedNotes(daemons: readonly PsDaemonRow[]): string[] {
  return daemons
    .filter((d) => d.state !== "ok")
    .map((d) => `sessions of daemon ${d.folder} (pid ${d.pid}) not listed: ${d.state}`);
}

/** `ps --daemons -q`: the pids, one per line. */
export function renderDaemonQuiet(daemons: readonly PsDaemonRow[]): string[] {
  return daemons.map((d) => String(d.pid));
}

/**
 * Plain `ps`: SESSIONS, DAEMONS and WORKLOADS, each only when it has rows, one
 * blank line between. `workloads` is the finished table (empty: no rows).
 */
export function renderPsOverview(view: {
  readonly sessions: readonly PsRow[];
  readonly daemons: readonly PsDaemonRow[];
  readonly workloads: readonly string[];
}): string[] {
  const sections: (readonly [string, readonly string[]])[] = [
    ["SESSIONS", sessionRows(view.sessions).length > 0 ? renderPsTable(view.sessions) : []],
    ["DAEMONS", view.daemons.length > 0 ? renderDaemonTable(view.daemons) : []],
    ["WORKLOADS", view.workloads],
  ];
  const out: string[] = [];
  for (const [title, table] of sections) {
    if (table.length > 0) {
      out.push(...(out.length > 0 ? [""] : []), title, ...table);
    }
  }
  return out.length > 0 ? out : ["No sessions, daemons or workloads."];
}

/** `ps -v`: one block per row, with the facts the columns have no room for. */
export function renderPsVerbose(rows: readonly PsRow[], home: string): string[] {
  const out: string[] = [];
  for (const row of rows) {
    out.push(
      `${row.id ?? "—"} · ${row.session}`,
      `  where     ${row.where}`,
      `  folder    ${untrustedText(formatMount(row.cwd, home))}`,
      `  state     ${row.state}`,
      `  clients   ${row.clients}`,
    );
    if (row.daemon !== undefined) {
      out.push(`  daemon    pid ${row.daemon.pid} · port ${row.daemon.port}`);
    }
    if (row.engine !== undefined) {
      out.push(`  engine    ${row.engine}`);
    }
    if (row.pids.length > 0) {
      out.push(
        `  terminals ${[...row.pids]
          .sort((a, b) => a - b)
          .map((p) => `pid ${p}`)
          .join(", ")}`,
      );
    }
  }
  return out;
}

/** `ps -q`: the short id of each row, one per line; a row with no uid prints nothing. */
export function renderPsQuiet(rows: readonly PsRow[]): string[] {
  const shorts = shortIds(rows);
  return rows
    .filter((row) => row.id !== null)
    .map((row) => shorts.get(row.id as string) ?? (row.id as string));
}
